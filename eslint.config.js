// Lint rules: typescript-eslint strict-type-checked plus code-shape limits.
// The money rule exists because a float anywhere near an amount is how ledgers drift by a cent.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'coverage/', 'node_modules/', '*.tgz'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      complexity: ['error', 15],
      'max-lines': ['error', { max: 1000, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['error', { max: 100, skipBlankLines: true, skipComments: true }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['src/core/money.ts', 'src/core/ledger.ts', 'src/core/reports.ts', 'src/core/year-end-close.ts', 'src/core/close-exceptions.ts', 'src/core/rounding-variance.ts', 'src/intake/bank-csv/amount.ts', 'src/intake/bank-csv/checks.ts', 'src/intake/onchain-ledger.ts'],
    rules: {
      'no-restricted-syntax': ['error',
        { selector: 'Literal[raw=/\\./][value>0]', message: 'No decimal number literals in money code. Use bigint cents.' },
        { selector: 'CallExpression[callee.name="parseFloat"]', message: 'No parseFloat in money code.' },
        { selector: 'MemberExpression[property.name="toFixed"]', message: 'No toFixed in money code.' },
      ],
    },
  },
  {
    files: ['test/**/*.ts'],
    rules: {
      'max-lines-per-function': 'off',
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },
  { files: ['**/*.mjs', '**/*.js'], ...tseslint.configs.disableTypeChecked },
  {
    files: ['scripts/**/*.mjs', 'examples/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', URL: 'readonly', performance: 'readonly' } },
  },
  {
    files: ['installer/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        URL: 'readonly',
        Buffer: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        fetch: 'readonly',
      },
    },
  },
);
