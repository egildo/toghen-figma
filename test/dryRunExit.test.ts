/**
 * A dry run exits as the real run after it would: 1 where that run stops at a breaking step or a refusal, 0 where it
 * goes through (`cli/run.ts`). Each case runs both against the fake FigCraft, the dry run first. Synthetic documents
 * and component files.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { main, type Io } from '../cli/main.js';
import { startFakeFigcraft, type FakeFigcraft } from './support/fakeFigcraft.js';

const color = (...components: number[]) => ({ $type: 'color', $value: { colorSpace: 'srgb', components } });
const document = (...contexts: string[]) =>
  JSON.stringify({
    version: '2025-11-01',
    name: 'Demo',
    sets: { base: { sources: [{ surface: color(0.9, 0.9, 0.9) }] } },
    modifiers: {
      theme: {
        default: 'light',
        contexts: { light: [{}], ...Object.fromEntries(contexts.map((name, n) => [name, [{ surface: color(0.1 * (n + 1), 0, 0) }]])) },
      },
    },
    resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/theme' }],
  });
const chip = (kinds: string, layout = 'layoutMode=VERTICAL ') =>
  `component Chip\nproperties {\n    VARIANT kind ${kinds}\n}\nFRAME Chip ${layout}{\n    fills "{surface}"\n}\n`;
const board = (more = '') => `artboard Board\nFRAME Board layoutMode=VERTICAL {\n    FRAME One layoutMode=VERTICAL\n${more}}\n`;

type Files = Record<string, string>;

describe('the exit code of a dry run', () => {
  let fake: FakeFigcraft;
  beforeEach(async () => {
    fake = await startFakeFigcraft();
  });
  afterEach(() => fake.close());

  async function command(name: 'sync' | 'variables' | 'components', files: Files, ...flags: string[]) {
    const from = fake.labels.length;
    let stdout = '';
    let stderr = '';
    const io: Io = {
      cwd: '/',
      readFile: (path) => files[path.slice(1)],
      stdout: (line) => (stdout += line),
      stderr: (line) => (stderr += line),
      pairingFile: '/never-written',
    };
    const code = await main([name, ...Object.keys(files), '--figcraft', String(fake.port), ...flags], io);
    return { code, stdout, stderr, wrote: fake.labels.slice(from).filter((label) => label !== 'Read') };
  }

  /** Builds `before`, then runs `after` dry and for real: the two exit alike, and the dry run writes nothing. */
  async function both(name: 'sync' | 'variables' | 'components', before: Files, after: Files, ...flags: string[]) {
    const built = await command(name, before);
    assert.equal(built.code, 0, built.stdout + built.stderr);
    const dry = await command(name, after, '--dry-run', ...flags);
    assert.deepEqual(dry.wrote, []);
    const real = await command(name, after, ...flags);
    assert.equal(dry.code, real.code, `dry:\n${dry.stdout}${dry.stderr}\nreal:\n${real.stdout}${real.stderr}`);
    return dry;
  }

  const ds = 'ds.json';
  const file = 'chip.component.kdl';
  const plain = (kinds: string, layout?: string) => chip(kinds, layout).replace('    fills "{surface}"\n', '');
  const STOPS = /A run without --allow-breaking stops at what is listed as breaking\.\n$/;

  it('is 1 for a mode the document no longer has, and 0 once breaking is allowed', async () => {
    for (const name of ['variables', 'sync'] as const) {
      const files = (...contexts: string[]): Files => ({
        [ds]: document(...contexts),
        ...(name === 'sync' ? { [file]: chip('calm loud') } : {}),
      });
      const stops = await both(name, files('dark', 'dim'), files('dark'));
      assert.equal(stops.code, 1);
      assert.match(stops.stdout, / {2}breaking: the mode "dim"/);
      assert.match(stops.stderr, STOPS);
      const goes = await both(name, files('dark', 'dim'), files('dark'), '--allow-breaking');
      assert.deepEqual([goes.code, goes.stderr], [0, '']);
    }
  });

  it('is 1 for a member a component file no longer makes, and 0 once breaking is allowed', async () => {
    const stops = await both('components', { [file]: plain('calm loud') }, { [file]: plain('calm') });
    assert.equal(stops.code, 1);
    assert.match(stops.stderr, STOPS);
    const goes = await both('components', { [file]: plain('calm loud') }, { [file]: plain('calm') }, '--allow-breaking');
    assert.deepEqual([goes.code, goes.stderr], [0, '']);
  });

  it('is 1 for a layer an artboard file no longer has', async () => {
    const at = 'board.artboard.kdl';
    const before = { [at]: board('    FRAME Two layoutMode=VERTICAL\n') };
    assert.equal((await both('components', before, { [at]: board() })).code, 1);
    assert.equal((await both('components', before, { [at]: board() }, '--allow-breaking')).code, 0);
  });

  it('is 1 for a file that drops its layout, whatever is allowed', async () => {
    for (const flags of [[], ['--allow-breaking', '--overwrite-drift']]) {
      const dry = await both('components', { [file]: plain('calm loud') }, { [file]: plain('calm loud', '') }, ...flags);
      assert.equal(dry.code, 1);
      assert.match(dry.stdout, /warning: .*no longer gives it a layoutMode/);
      assert.equal(dry.stderr, 'A run does not build Chip: its warnings say why.\n');
    }
  });

  it('is 0 where nothing breaks', async () => {
    const files = { [ds]: document('dark'), [file]: chip('calm') };
    const dry = await both('sync', files, { ...files, [file]: chip('calm loud') });
    assert.deepEqual([dry.code, dry.stderr], [0, '']);
  });
});
