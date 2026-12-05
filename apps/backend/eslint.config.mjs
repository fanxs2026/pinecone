// ESLint 9 flat config（2026-12-03 补齐 lint 门禁）。
//
// 背景：此前 `pnpm --filter backend lint` 直接报 "eslint 不是内部或外部命令" ——
// package.json 里写了 lint 脚本，但 eslint 从来没装进 devDependencies，CI 也没有 lint 步骤。
// 这里把门禁补上：只保留「真能拦住 bug」的规则，风格类降级为 warning，
// 避免一上线就几千条红把人劝退。
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'coverage/**',
      // Prisma 生成的客户端，不是手写代码
      'src/generated/**',
      // 迁移与种子按 Prisma 约定，不参与 lint
      'prisma/migrations/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
    },
    // 关闭「多余的 eslint-disable」提示：本配置把 no-explicit-any 设成 off，
    // 而源码里有几十处 `eslint-disable-next-line @typescript-eslint/no-explicit-any`，
    // 于是全会变成「无用指令」噪音。指令本身无害，留着不影响可读性。
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    rules: {
      // 代码里有大量刻意的 `any`（Prisma 动态模型名、(prisma as any)[model] 等），
      // 禁掉会变成噪音。用 no-unsafe-* 未开启 + 类型检查兜底（tsc --noEmit 是另一道门）。
      '@typescript-eslint/no-explicit-any': 'off',
      // 未使用变量降级为 warning（历史遗留较多），下划线前缀视为有意占位。
      // ignoreRestSiblings：`const { passwordHash, ...safe } = user` 这种「解构剥离敏感字段」
      // 是标准写法，剥离用的变量本来就不会再被引用——不设 true 会稳定误报 8 处。
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrors: 'none',
          ignoreRestSiblings: true,
        },
      ],
      // NestJS 惯用法（空 DTO 类、declare 合并、装饰器元数据）会误报
      '@typescript-eslint/no-empty-object-type': 'off',
      '@typescript-eslint/no-namespace': 'off',
      '@typescript-eslint/no-require-imports': 'warn',
      // 允许 @ts-expect-error（必须带说明），禁止 @ts-ignore（会永久掩盖错误）
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': true, 'ts-expect-error': 'allow-with-description' },
      ],
      // 真正有价值的健壮性规则：catch 后静默吞掉、重复定义、恒真判断
      'no-dupe-else-if': 'error',
      'no-constant-binary-expression': 'error',
      'no-self-compare': 'error',
      'require-atomic-updates': 'warn',
      // 注：no-unmodified-loop-condition 不加——对 `for (let d = a; d <= b; d.setDate(...))`
      // 这类通过方法调用改状态的写法全量误报（实测误伤靠后的日期遍历），收益为负。
    },
  },
  {
    // 测试文件放宽：mock 与断言里大量 any / 未使用参数是常态
    files: ['**/*.spec.ts', '**/*.e2e-spec.ts', 'test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
);
