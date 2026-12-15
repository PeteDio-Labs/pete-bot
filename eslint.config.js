import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['dist/**', 'node_modules/**']
  },
  {
    // A promise nobody awaits fails silently, so the failure never reaches a log or a retry.
    // These two rules need type information, which `projectService` reads from tsconfig.json.
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.test.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname }
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      // `checksVoidReturn.arguments` stays off: 13 Express 4 handlers are `async` and Express 4
      // drops their rejections. Wrapping them is a follow-up; the conditional and spread checks
      // stay on.
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { arguments: false } }]
    }
  },
  {
    // Match mc-backend's convention: _-prefixed args are intentionally unused
    // (Express error middleware needs the 4-arg signature; metadata helpers
    // accept-but-ignore positional params; etc.).
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
      ]
    }
  }
);
