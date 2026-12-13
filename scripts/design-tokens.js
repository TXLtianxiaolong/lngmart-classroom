import { readFileSync, writeFileSync } from 'node:fs';

const source = new URL('../design/tokens.json', import.meta.url);
const tokens = JSON.parse(readFileSync(source, 'utf8'));
const checkOnly = process.argv.includes('--check');

for (const { path, selector, scale, unit } of [
  { path: '../web/tokens.css', selector: ':root', scale: 1, unit: 'px' },
  { path: '../miniapp/tokens.wxss', selector: 'page', scale: 2, unit: 'rpx' },
]) {
  const declarations = [
    ...Object.entries(tokens.colors).map(([name, value]) => ['color', name, value]),
    ...Object.entries(tokens.space).map(([name, value]) => ['space', name, value * scale + unit]),
    ...Object.entries(tokens.radii).map(([name, value]) => ['radius', name, value * scale + unit]),
  ];
  const rules = declarations.map(([group, name, value]) => `  --${group}-${name}: ${value};`);
  const contents = [
    '/* Generated from design/tokens.json by pnpm tokens. */',
    `${selector} {`,
    ...rules,
    '}',
    '',
  ].join('\n');
  const output = new URL(path, import.meta.url);

  if (checkOnly) {
    let existing;
    try {
      existing = readFileSync(output, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (existing !== contents) {
      console.error(`${path} needs to be generated with pnpm tokens.`);
      process.exitCode = 1;
    }
  } else {
    writeFileSync(output, contents);
  }
}
