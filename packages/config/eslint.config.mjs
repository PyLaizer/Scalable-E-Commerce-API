import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

/**
 * Creates a reusable ESLint 9 flat configuration for TypeScript/NestJS packages.
 *
 * @param {...import('typescript-eslint').ConfigWithExtends} extraConfigs
 */
export function createEslintConfig(...extraConfigs) {
  return tseslint.config(
    {
      ignores: ['dist/**', 'node_modules/**', 'coverage/**', '.turbo/**', '**/src/generated/**'],
    },
    eslint.configs.recommended,
    ...tseslint.configs.recommended,
    {
      rules: {
        '@typescript-eslint/no-unused-vars': [
          'error',
          {
            argsIgnorePattern: '^_',
            varsIgnorePattern: '^_',
            caughtErrorsIgnorePattern: '^_',
          },
        ],
      },
    },
    prettierConfig,
    ...extraConfigs,
  );
}

export default createEslintConfig();
