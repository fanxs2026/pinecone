/**
 * 企业版模块加载门控（Open Core 边界）。
 *
 * 设计原则：
 * - 社区版（默认，PINE_EDITION !== 'enterprise'）：返回空数组，主仓库编译产物
 *   不含任何企业模块，企业功能实现完全不在公开仓库。
 * - 企业版：通过 `@ee/*` 别名（tsconfig paths 指向本地 overlay 目录）动态加载
 *   企业模块实现。社区构建不引用 `@ee/*`，故编译零依赖、零泄露。
 *
 * 使用动态 `import(variable)`（而非字面量 `import('@ee/...')`）以绕开 TypeScript
 * 对模块存在性的静态检查——社区版构建时 overlay 目录不存在，字面量路径会触发
 * TS2307；变量路径下 TS 仅校验类型，运行时由 enterprise 构建链解析真实 overlay 文件。
 *
 * NestJS 的 `@Module({ imports: [...] })` 支持数组元素为 `Promise<Type | DynamicModule>`，
 * 因此这里返回的动态 import Promise 数组可直接展开进 AppModule.imports。
 */

import { getEffectiveEdition } from './common/config/edition';

/** 企业版模块路径列表（仅在 enterprise 构建下求值，社区版不引用） */
const EE_MODULE_PATHS: string[] = [
  '@ee/license/license.module',
  '@ee/sso/sso.module',
  '@ee/scim/scim.module',
  // 2026-12-05：审计日志（哈希链 + admin/audit/logs|verify|archive）已随三级等保加固
  // 落入社区版（src/modules/audit）。overlay 里的旧实现只有 admin/audit-logs，
  // 且整目录覆盖会删掉 audit.service.ts（CE 有 10 处引用），故不再加载。
  // 同日：代码仓库集成（src/modules/integrations/vcs）已下沉社区版，也不再列出。
  '@ee/webhooks/webhooks.module',
  '@ee/webhook-inbound/webhook-inbound.module',
  '@ee/ci/ci.module',
  // 2026-12-05：API Token 管理已下沉社区版（src/modules/api-tokens），
  // MCP Server 依赖它；此处不再加载，避免重复路由。
  '@ee/teams/teams.module',
  '@ee/trash/trash.module',
  // AI 模块已于 2026-12-01 移入主仓库（社区版开放），此处不再列出。
  // 注意：本文件会被 scripts/pack-portable.js 用正则扫描抽取模块清单，
  // 所以这里**不要**写出完整的 @ee 路径字样，否则会被当成仍在使用。
  // 若加回会与主仓库 AiController 重复注册同一路由。
  '@ee/okr/okr.module',
];

/**
 * 从动态 import 的命名空间里取出 Nest 模块类。
 *
 * 2026-11-24 修复：overlay 里的 14 个 *.module.ts 全是具名导出
 * （`export class LicenseModule {}`），没有一个 `export default`。原实现
 * `m.default ?? m` 会退化成命名空间对象 → Nest 抛
 * `TypeError: metatype is not a constructor`，企业版因此从未启动成功
 * （Docker 构建同样受影响）。这里同时兼容 default / 具名 / 直接函数三种形态。
 */
function resolveModuleClass(ns: any): any {
  if (typeof ns === 'function') return ns;
  if (ns && typeof ns.default === 'function') return ns.default;
  const values = Object.values(ns || {}).filter((v) => typeof v === 'function');
  return values.find((v: any) => /Module$/.test(v.name)) ?? values[0] ?? ns;
}

/** 返回 AppModule 应导入的企业模块列表（未授权时为空数组，企业代码根本不加载） */
export function getEnterpriseModules(): Array<Promise<any>> {
  if (getEffectiveEdition() !== 'enterprise') return [];
  return EE_MODULE_PATHS.map((p) => import(/* @vite-ignore */ p).then(resolveModuleClass));
}
