import { readFileSync, writeFileSync } from 'node:fs';

const source = new URL('../design/tokens.json', import.meta.url);
const tokens = JSON.parse(readFileSync(source, 'utf8'));
const checkOnly = process.argv.includes('--check');

const path = '../web/tokens.css';
const declarations = [
  ...Object.entries(tokens.colors).map(([name, value]) => ['color', name, value]),
  ...Object.entries(tokens.space).map(([name, value]) => ['space', name, value + 'px']),
  ...Object.entries(tokens.radii).map(([name, value]) => ['radius', name, value + 'px']),
];
const rules = declarations.map(([group, name, value]) => `  --${group}-${name}: ${value};`);
const contents = [
  '/* Generated from design/tokens.json by pnpm tokens. */',
  ':root {',
  ...rules,
  '}',
  '',
].join('\n');
const output = new URL(path, import.meta.url);

if (checkOnly) {
  let existing;
  try {
    existing = readFileSync(output, 'utf8').replaceAll('\r\n', '\n');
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
