import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['**/dist/**', 'apps/api/deploy/**', '**/node_modules/**', '**/coverage/**']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],

      /* Privacy guardrail (PLAN.md §6): console output can leak identifiers into Application
         Insights. Collectors must use the structured logger instead. */
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
]);
