import * as esbuild from 'esbuild';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const isProduction = process.env.NODE_ENV === 'production';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

/**
 * The design system's stylesheet, built by `@toghen/ui` (`pnpm build` builds it
 * first): its tokens, its components and its fonts, as data URIs. The manifest
 * allows the window no network, so nothing is linked.
 */
const designSystemCss = () => readFileSync(fileURLToPath(import.meta.resolve('@toghen/ui/styles.css')), 'utf8');

/**
 * A sheet without its comments and whitespace, and lowered for nothing: the target is
 * the Chromium of Figma's desktop app (152, in Electron 44.11.3, on 23 November 2026),
 * so nesting, `light-dark()`, `oklch()`, `@layer`, `@property`, the custom properties
 * and an empty `--x: ;` stay as written. Whitespace only: `minify` would also re-spell
 * values (`0.06em` as `.06em`) and selectors (`& > .x` as `>.x`), to save 47 bytes more.
 * In every build, not only in production: `pnpm check` and the publish job build
 * without `NODE_ENV`, and what ships is what the preview and the leak check read.
 * A `/*! … *\/` comment between rules stays: it is where a sheet carries the notice of
 * what it embeds, a font's licence for one.
 */
const minifiedCss = async (css) =>
  (await esbuild.transform(css, { loader: 'css', minifyWhitespace: true, target: 'chrome152', legalComments: 'inline' })).code;

/**
 * The licence of every package the bundles hold, as each ships it: a licence asks that its notice go with every copy.
 * The packages are read from esbuild's own list of what it bundled. Toghen's are left out: theirs is this one's.
 */
function licences(...metafiles) {
  const inputs = metafiles.flatMap((metafile) => Object.keys(metafile.inputs));
  const roots = new Set(inputs.flatMap((path) => path.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/) ?? []));
  const others = [...roots].filter((root) => !/\/@toghen\/[^/]+$/.test(root));
  const texts = others.map((root) => {
    const { name, version } = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
    const file = readdirSync(root).find((entry) => /^licen[cs]e/i.test(entry));
    if (file === undefined) throw new Error(`${name} is bundled and has no licence file in ${root}`);
    return `${name} ${version}\n\n${readFileSync(`${root}/${file}`, 'utf8').trim()}\n`;
  });
  return `The plugin holds code of these packages, each under its own licence.\n\n${texts.sort().join('\n---\n\n')}`;
}

async function buildOnce() {
  const uiResult = await esbuild.build({
    entryPoints: ['ui/main.js'],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2017',
    minify: isProduction,
    metafile: true,
  });

  const uiJs = uiResult.outputFiles[0].text;
  const uiHtmlTemplate = readFileSync('ui/ui.html', 'utf8');
  const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
  const [systemCss, ownCss] = await Promise.all([designSystemCss(), readFileSync('ui/styles.css', 'utf8')].map(minifiedCss));

  // Functions as replacements, so a `$&` or `$'` inside the bundle is not read
  // as a replacement pattern.
  const finalHtml = uiHtmlTemplate
    // The design system's sheet first, the plugin's own after it: its rules come later and unlayered,
    // so they can adjust a component when they must.
    .replace('<!-- INJECT_CSS -->', () => `<style>${systemCss}</style>\n    <style>${ownCss}</style>`)
    .replace('<!-- INJECT_JS -->', () => `<script>${uiJs}</script>`);

  writeFileSync('dist/ui.html', finalHtml, 'utf8');
  writeFileSync(
    'dist/manifest.json',
    `${JSON.stringify(
      {
        ...manifest,
        main: 'code.js',
        ui: 'ui.html',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const codeResult = await esbuild.build({
    entryPoints: ['main/code.ts'],
    bundle: true,
    outfile: 'dist/code.js',
    format: 'iife',
    target: 'es2017',
    platform: 'neutral',
    sourcemap: false,
    minify: isProduction,
    metafile: true,
    define: {
      __html__: JSON.stringify(finalHtml),
    },
  });

  writeFileSync('dist/THIRD-PARTY-LICENSES.txt', licences(uiResult.metafile, codeResult.metafile), 'utf8');
}

await buildOnce();
