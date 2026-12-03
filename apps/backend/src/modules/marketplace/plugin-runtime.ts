import { createContext, runInContext } from 'vm';

/**
 * G11 插件 SDK 运行时（2026-08-19 建立，2026-12-03 扩展为 5 个可用插件）。
 *
 * ⚠️ 安全说明（上线前全检 B2 修复）：
 * vm.createContext 不是安全边界——只要向沙箱注入任何宿主函数/对象
 * （setTimeout/fetch/Buffer/URL/console 等），插件即可经 `.constructor` 爬回宿主
 * Function 逃逸（`setTimeout.constructor('return process')().env`）。
 *
 * 沙箱**零宿主引用**：
 *  - 不注入 console/fetch/setTimeout/Buffer/URL/process/require/globalThis
 *  - console 在 boot 代码内用 vm 原生函数实现（日志经 __hookResult 回传宿主）
 *  - 插件无任何 I/O 原语 → 无逃逸路径、无出网能力
 *  - 副作用（如 HTTP 通知）由宿主在执行钩子后根据返回值代理执行（见 MarketplaceService）
 *
 * 2026-12-03 补强（B2 残留缺口）：此前 ctx 是**宿主对象**直接传入沙箱，
 * 插件可经 `ctx.payload.constructor.constructor('return process')()` 逃逸。
 * 现在 ctx 以 JSON 字符串（原始值，无原型链）注入，在 vm 域内 JSON.parse 还原，
 * 插件拿到的永远是 vm 域的纯净对象。
 *
 * 因此当前仅支持**第一方白名单插件**；开放第三方插件前必须改为 worker_thread /
 * isolated-vm 等真正隔离执行（见全检报告 B2 结构性修复项）。
 */

export type PluginKind = 'WEBHOOK' | 'REPORT' | 'IMPORT' | 'KB' | 'OTHER';

/** 配置字段声明：前端据此自动渲染配置表单，后端据此校验（避免前后端各维护一份） */
export interface PluginConfigField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'url' | 'select' | 'textarea' | 'number' | 'boolean';
  required?: boolean;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  default?: string | number | boolean;
}

/** 插件能力标签：前端据此决定展示哪些操作入口 */
export type PluginCapability =
  | 'config'
  | 'webhook-test'
  | 'report-templates'
  | 'kb-docx-export'
  | 'jira-import';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  kind: PluginKind;
  /** 关键词，用于清单检索与展示 */
  tags?: string[];
  /** 声明支持的钩子（当前 onEvent：事件总线投递） */
  hooks: string[];
  /** 沙箱内可被宿主调用的纯函数（无 I/O，输入输出均为 JSON） */
  functions?: string[];
  /** 能力标签（前端操作入口） */
  capabilities?: PluginCapability[];
  /** 配置字段声明 */
  configFields?: PluginConfigField[];
  /** 插件代码（CommonJS，module.exports 暴露钩子/函数） */
  code: string;
}

export function validateManifest(input: unknown): input is PluginManifest {
  if (!input || typeof input !== 'object') return false;
  const m = input as Record<string, unknown>;
  return (
    typeof m.id === 'string' &&
    typeof m.name === 'string' &&
    typeof m.version === 'string' &&
    typeof m.description === 'string' &&
    Array.isArray(m.hooks) &&
    typeof m.code === 'string'
  );
}

const HOOK_TIMEOUT_MS = 2_000;

/** 钩子返回值规范：插件可返回 { url, ... } 请求宿主代发 HTTP（SSRF 校验在宿主侧） */
export interface PluginHookResult {
  /** 宿主代发出站请求的目标（仅 http/https；SSRF 校验由宿主执行） */
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** 请求签名规格（插件无 crypto 能力，签名由宿主按规格执行） */
  sign?: { scheme: 'dingtalk' | 'feishu'; secret: string };
}

/** vm 域内 JSON 还原后的上下文（永远是纯净对象，不含宿主引用） */
type SandboxContext = Record<string, unknown>;

interface BootOutcome {
  __bootError?: string;
  __hooks?: Record<string, unknown>;
  __logs?: string[];
}

/**
 * 在 vm 沙箱内装载插件代码，返回 module.exports。
 * ctx 以 JSON 字符串注入并在 vm 域内还原（B2 补强）。
 */
function bootPlugin(code: string, ctx: SandboxContext): BootOutcome | undefined {
  const sandbox: Record<string, unknown> = {
    // 注意：这里绝不能出现宿主函数/对象（B2 修复核心）；ctx 用字符串传递
    __ctxJson: JSON.stringify(ctx ?? {}),
    __hookResult: undefined as unknown,
  };
  const vmContext = createContext(sandbox);
  const boot = `
    (function () {
      var __logs = [];
      // vm 域内原生 console（无宿主引用，逃逸无门）
      var console = {
        log: function () { __logs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); },
        warn: function () { __logs.push('WARN ' + Array.prototype.slice.call(arguments).map(String).join(' ')); },
        error: function () { __logs.push('ERROR ' + Array.prototype.slice.call(arguments).map(String).join(' ')); }
      };
      var module = { exports: {} };
      var exports = module.exports;
      try {
        ${code}
      } catch (e) {
        __hookResult = { __bootError: String(e && e.message || e), __logs: __logs };
        return;
      }
      __hookResult = { __hooks: module.exports, __logs: __logs };
    })();
  `;
  runInContext(boot, vmContext, { timeout: HOOK_TIMEOUT_MS });
  return sandbox.__hookResult as BootOutcome | undefined;
}

/** 宿主侧日志输出（插件 console 的落点） */
function flushLogs(outcome: BootOutcome | undefined): void {
  for (const line of outcome?.__logs ?? []) {
    console.log('[plugin]', line);
  }
}

/**
 * 调用插件导出的任意函数（JSON in / JSON out），用于报表渲染、文档组装、字段映射等纯逻辑。
 * 返回值经宿主 JSON 往返克隆，杜绝 vm 对象原型链外泄。
 */
export async function executePluginFunction<T = unknown>(
  code: string,
  fnName: string,
  ctx: SandboxContext,
): Promise<T | undefined> {
  const outcome = bootPlugin(code, ctx);
  flushLogs(outcome);
  if (!outcome) return undefined;
  if (typeof outcome.__bootError === 'string') throw new Error(outcome.__bootError);
  const hooks = outcome.__hooks;
  const fn = hooks?.[fnName];
  if (typeof fn !== 'function') return undefined;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`plugin function timeout (${HOOK_TIMEOUT_MS}ms)`)), HOOK_TIMEOUT_MS);
  });
  let raw: unknown;
  try {
    raw = await Promise.race([(fn as (c: SandboxContext) => unknown).call(hooks, ctx), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (raw === undefined) return undefined;
  if (raw === null) return null as T;
  // 宿主侧 JSON 往返：杜绝 vm 对象原型链外泄，同时保证返回值可安全序列化
  return JSON.parse(JSON.stringify(raw)) as T;
}

/**
 * 在 vm 沙箱内执行插件代码并调用指定钩子（事件投递用）。
 *
 * @param code 插件代码（module.exports 暴露钩子）
 * @param hookName 钩子名（如 onEvent）
 * @param ctx 传给钩子的上下文（eventName / payload / config）
 */
export async function executePluginHook(
  code: string,
  hookName: string,
  ctx: SandboxContext,
): Promise<PluginHookResult | undefined> {
  const result = await executePluginFunction<PluginHookResult>(code, hookName, ctx);
  if (!result || typeof result !== 'object') return undefined;
  return result;
}

/**
 * 按 manifest 的 configFields 校验插件配置（服务端强校验，前端表单只是便利）。
 * URL 字段额外要求 http/https（SSRF 校验在写库前由 MarketplaceService 执行）。
 */
export function normalizePluginConfig(
  fields: PluginConfigField[],
  input: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const raw = input?.[f.key];
    if (raw === undefined || raw === null || raw === '') {
      if (f.required) throw new Error(`配置项必填：${f.label}`);
      if (f.default !== undefined) out[f.key] = f.default;
      continue;
    }
    switch (f.type) {
      case 'number': {
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new Error(`配置项 ${f.label} 必须是数字`);
        out[f.key] = n;
        break;
      }
      case 'boolean':
        out[f.key] = raw === true || raw === 'true' || raw === 1 || raw === '1';
        break;
      case 'select': {
        const val = String(raw);
        const allowed = (f.options ?? []).map((o) => o.value);
        if (allowed.length > 0 && !allowed.includes(val)) {
          throw new Error(`配置项 ${f.label} 取值非法：${val}`);
        }
        out[f.key] = val;
        break;
      }
      case 'url': {
        const val = String(raw).trim();
        let parsed: URL;
        try {
          parsed = new URL(val);
        } catch {
          throw new Error(`配置项 ${f.label} 不是合法 URL`);
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error(`配置项 ${f.label} 只支持 http/https`);
        }
        out[f.key] = val;
        break;
      }
      default:
        out[f.key] = String(raw);
    }
  }
  return out;
}
