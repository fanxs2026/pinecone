// ESLint 9 flat config（2026-12-03 补齐 lint 门禁）。
//
// 背景：Next 16 已移除 `next lint`，原脚本 `next lint` 会把 "lint" 当目录参数，
// 直接报 "Invalid project directory provided"。改为标准 `eslint .` +
// eslint-config-next 的 flat config（core-web-vitals 预设）。
import next from 'eslint-config-next/core-web-vitals';
import reactHooks from 'eslint-plugin-react-hooks';
import react from 'eslint-plugin-react';

// 具名导出（import/no-anonymous-default-export）：数组字面量直接 default 会被
// 判为匿名导出，且报错定位在配置文件本身，看得人一头雾水。具名后再导出。
const config = [
  {
    ignores: [
      '.next/**',
      // ⚠️ dev 模式的 Turbopack 产物目录（和 .next 不是同一个）：
      // 不忽略会把 [turbopack_runtime.js 当源码 lint，凭空多出 20+ 条 error。
      '.next-dev/**',
      'node_modules/**',
      'out/**',
      'coverage/**',
      'next-env.d.ts',
    ],
  },
  ...next,
  {
    // 规则严重级微调。flat config 要求插件在本对象内声明，故这里显式再挂一次
    // （与预设里的实例相同，不会重复上报）。
    plugins: { 'react-hooks': reactHooks, react },
    linterOptions: {
      // 源码里有大量 `eslint-disable-next-line @typescript-eslint/no-explicit-any`，
      // 而下面把该规则关掉 → 会全变成「无用指令」噪音。指令本身无害。
      reportUnusedDisableDirectives: 'off',
    },
    rules: {
      // 注：@typescript-eslint/* 不在这里覆盖——预设里已经配好（unused-vars 为 warn、
      // 未启用 no-explicit-any 的强制检查）。flat config 要求插件与规则同对象声明，
      // 单独覆盖这条规则就得再装一份 @typescript-eslint/eslint-plugin，没必要。
      //
      // React Hooks v7 的「编译器友好」规则（2026-12-05 审计 P3 决策：关闭，理由如下）。
      // 这三条来源于 React Compiler 的静止分析建议，命中的是「effect 里回填表单初值」
      // 「同步派生状态」这类写法——在 Next 16 + React Query 的现有架构下属于正常模式，
      // 改成 useSyncExternalStore / key 重挂载是独立重构（涉及 17 处 + 6 处 refs），
      // 收益是编译器优化、代价是回归风险，且当前没有 UI 自动化测试兜底。
      // 因此按「规则选择」关闭并留档，不作为门禁项；真正的 bug 类规则（exhaustive-deps、
      // rules-of-hooks）保持开启。
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/immutability': 'off',
      // JSX 里的裸引号/撇号：可读性建议，不是缺陷
      'react/no-unescaped-entities': 'off',
      // img 元素：静态本地图已改用 next/image；Avatar 的 <img> 是通用透传组件
      // （src 可能是 data:/blob:/任意外链，next/image 需 remotePatterns 白名单），
      // 故就地 disable 并注明理由，见 components/ui/avatar.tsx。
      '@next/next/no-img-element': 'error',
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx', '**/__tests__/**'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
];

export default config;
