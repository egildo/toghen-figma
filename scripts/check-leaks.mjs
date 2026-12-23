// Fails when the built plugin in dist/ carries a leak: "[object Object]" in any file
// (an object stringified by mistake), or an unresolved `toghen(` directive in a CSS or
// HTML file (the stylesheet is resolved by @toghen/postcss; code.js may name `toghen(`
// in a comment). Fails too when it leaves out a notice it owes: a bundled package that
// THIRD-PARTY-LICENSES.txt does not name, by the path comments esbuild leaves in code.js
// (a production build has none), or a `/*! … */` comment of the design system's stylesheet
// that ui.html does not carry. Run it after the build. An optional argument names another
// directory.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = process.argv[2] ?? fileURLToPath(new URL('../dist/', import.meta.url));
if (!existsSync(dist)) {
  console.error(`leaks: ${dist} is missing; build the plugin first.`);
  process.exit(1);
}
const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
const all = files(dist);
const NOTICES = 'THIRD-PARTY-LICENSES.txt';
const missing = ['code.js', 'ui.html', NOTICES].filter((name) => !existsSync(join(dist, name)));
if (missing.length > 0 || !all.some((path) => ['.css', '.html'].includes(extname(path)))) {
  console.error(`leaks: ${dist} is incomplete (missing ${missing.join(', ') || 'any CSS or HTML file'}); build the plugin first.`);
  process.exit(1);
}
const hits = [];
for (const path of all) {
  const styled = ['.css', '.html'].includes(extname(path));
  readFileSync(path, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      if (line.includes('[object Object]')) hits.push(`${path}:${index + 1}: "[object Object]"`);
      if (styled && line.includes('toghen(')) hits.push(`${path}:${index + 1}: unresolved "toghen("`);
    });
}
const [code, html, notices] = ['code.js', 'ui.html', NOTICES].map((name) => readFileSync(join(dist, name), 'utf8'));
const bundled = new Set([...code.matchAll(/^ *\/\/ .*node_modules\/((?:@[^/\n]+\/)?[^/\n]+)\//gm)].map(([, name]) => name));
for (const name of bundled)
  if (!name.startsWith('@toghen/') && !notices.includes(`\n${name} `))
    hits.push(`${NOTICES}: no licence of "${name}", which code.js bundles`);
for (const [notice] of readFileSync(fileURLToPath(import.meta.resolve('@toghen/ui/styles.css')), 'utf8').matchAll(/\/\*![\s\S]*?\*\//g))
  if (!html.includes(notice)) hits.push(`ui.html: the stylesheet's notice is gone: ${notice.slice(0, 80)}`);
if (hits.length > 0) {
  console.error(`leaks: ${hits.length} found in ${dist}\n${hits.join('\n')}`);
  process.exit(1);
}
console.log(`leaks: none in ${dist}`);
