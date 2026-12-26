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
    // 验收脚本在 Node 中运行，并在 page.evaluate 回调里使用浏览器全局对象。
    files: ['scripts/**/*.cjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ['web/**/*.js'],
    languageOptions: { globals: globals.browser },
  },
];
