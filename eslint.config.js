import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      '.pnpm-store/**',
      'data/**',
      'output/**',
      'coverage/**',
      '.agents/**',
      '.claude/**',
      '.cursor/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['server/**/*.js', 'scripts/**/*.js', 'tests/**/*.js'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['web/**/*.js'],
    languageOptions: { globals: globals.browser },
  },
];
