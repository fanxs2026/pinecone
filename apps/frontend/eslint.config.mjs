// ESLint 9 flat config（2026-12-03 补齐 lint 门禁）。
//
// 背景：Next 16 已移除 `next lint`，原脚本 `next lint` 会把 "lint" 当目录参数，
// 直接报 "Invalid project directory provided"。改为标准 `eslint .` +
// eslint-config-next 的 flat config（core-web-vitals 预设）。
import next from 'eslint-config-next/core-web-vitals';
import reactHooks from 'eslint-plugin-react-hooks';
import react from 'eslint-plugin-react';

export default [
  {
    ignores: [
      '.next/**',
      // ⚠️ dev 模式的 Turbopack 产物目录（和 .next 不是同一个）：
      // 不忽略会把 [turbopack]_runtime.js 当源码 lint，凭空多出 20+ 条 error。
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
      // React Hooks v7 新增的「编译器友好」规则：存量代码大面积命中
      // （set-state-in-effect 17 处 / refs 6 处 / immutability 2 处）。
      // 逐处改造属于独立重构，先降级为 warning 让它可见但不阻塞门禁。
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/immutability': 'warn',
      // JSX 里的裸引号/撇号：可读性建议，不是缺陷
      'react/no-unescaped-entities': 'warn',
      '@next/next/no-img-element': 'warn',
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx', '**/__tests__/**'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
];
