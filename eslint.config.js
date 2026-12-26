import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['data/**', 'output/**', 'coverage/**', '.agents/**', '.claude/**', '.cursor/**'] },
  js.configs.recommended,
  {
    files: ['server/**/*.js', 'scripts/**/*.js', 'tests/**/*.js'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['tests/browser/**/*.js'],
    languageOptions: { globals: { document: 'readonly', window: 'readonly' } },
  },
  {
    files: ['web/**/*.js'],
    languageOptions: { globals: globals.browser },
  },
];
