/**
 * Durations and easings as variables: `TIMING` in seconds and `EASING` in Figma, a number in milliseconds and an easing
 * in FigCraft, which has easings from 0.21.0. And a paint's opacity, which FigCraft has no scope for. Synthetic tokens
 * in the W3C shapes (`{value, unit}` durations, four numbers for a curve); Figma is the mock, FigCraft the fake.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { main } from '../cli/main.js';
import { runOperations } from '../main/engines/batchRunner.js';
import { VariableSyncEngine } from '../main/engines/variableSyncEngine.js';
import { figmaValuesEqual, fromFigmaValue, toFigmaValue } from '../main/utils/figmaTokenAdapter.js';
import { checkDeclaration } from '../main/utils/purpose.js';
import { defaultTokenTypeMap } from '../shared/tokenTypeMap.js';
import { startFakeFigcraft, type FakeFigcraft } from './support/fakeFigcraft.js';
import { createFigmaMock, useFigmaMock } from './support/figmaMock.js';

const ms = (value: number) => ({ $type: 'duration', $value: { value, unit: 'ms' } });
const curve = (...numbers: number[]) => ({ $type: 'cubicBezier', $value: numbers });
const bezier = (x1: number, y1: number, x2: number, y2: number) => ({
  type: 'CUSTOM_CUBIC_BEZIER' as const,
  easingFunctionCubicBezier: { x1, y1, x2, y2 },
});
const scoped = (...scopes: string[]) => ({ $extensions: { 'com.toghen': { figma: { scopes } } } });

const documentOf = (tokens: object, dark: object = {}) =>
  ({
    version: '2025-11-01',
    name: 'Demo',
    sets: { base: { sources: [tokens] } },
    modifiers: { theme: { default: 'light', contexts: { light: [{}], dark: [dark] } } },
    resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/theme' }],
  }) as unknown as ResolverDocument;

const motion = documentOf(
  {
    motion: { quick: ms(200), slow: { $type: 'duration', $value: { value: 0.5, unit: 's' } }, out: curve(0.2, 0, 0, 1) },
    fade: { duration: { $type: 'duration', $value: '{motion.quick}' }, easing: { $type: 'cubicBezier', $value: '{motion.out}' } },
  },
  { motion: { quick: ms(0) } },
);

describe('a duration and an easing in Figma’s shapes', () => {
  it('writes a duration in seconds, or in milliseconds where it is a number, and refuses what is not one', () => {
    assert.equal(toFigmaValue({ value: 200, unit: 'ms' }, 'duration'), 0.2);
    assert.equal(toFigmaValue({ value: 0.07, unit: 's' }, 'duration'), 0.07);
    assert.equal(toFigmaValue('200ms', 'duration'), 0.2);
    assert.equal(toFigmaValue('0.2s', 'duration', 'milliseconds'), 200);
    assert.equal(toFigmaValue({ value: 0.07, unit: 's' }, 'duration', 'milliseconds'), 70);
    for (const wrong of [200, '200', 'fast', 'ms', null, { value: 200 }, { value: '200', unit: 'ms' }, { value: 2, unit: 'px' }])
      assert.throws(() => toFigmaValue(wrong, 'duration'), /is not a duration in ms or s/, JSON.stringify(wrong));
  });

  it('writes a curve as a custom easing, and refuses one CSS would', () => {
    assert.deepEqual(toFigmaValue([0.2, -0.5, 0, 1.4], 'cubicBezier'), bezier(0.2, -0.5, 0, 1.4));
    assert.throws(() => toFigmaValue([0.2, 0, 0], 'cubicBezier'), /not the four numbers/);
    assert.throws(() => toFigmaValue('ease', 'cubicBezier'), /not the four numbers/);
    assert.throws(() => toFigmaValue([1.2, 0, 0, 1], 'cubicBezier'), /from 0 to 1/);
  });

  it('compares two curves by their numbers, within float32, and a curve with nothing else', () => {
    assert.equal(figmaValuesEqual(bezier(Math.fround(0.2), 0, 0, 1), bezier(0.2, 0, 0, 1)), true);
    assert.equal(figmaValuesEqual(bezier(0.2, 0, 0, 1), bezier(0.2, 0, 0.1, 1)), false);
    assert.equal(figmaValuesEqual({ type: 'EASE_OUT' }, bezier(0.2, 0, 0, 1)), false);
    assert.equal(figmaValuesEqual({ type: 'VARIABLE_ALIAS', id: 'V:1' }, bezier(0.2, 0, 0, 1)), false);
  });

  it('reads both back in words', () => {
    assert.equal(fromFigmaValue(Math.fround(0.2), 'TIMING'), '0.2s');
    assert.equal(fromFigmaValue(bezier(Math.fround(0.2), 0, 0, 1), 'EASING'), 'cubic-bezier(0.2, 0, 0, 1)');
    assert.equal(fromFigmaValue({ type: 'EASE_OUT' }, 'EASING'), 'EASE_OUT');
  });
});

describe('a duration and an easing synced to Figma', () => {
  useFigmaMock();
  const planOf = async (document: ResolverDocument) =>
    (await new VariableSyncEngine().buildPlan(new Resolver(document), 'Demo', defaultTokenTypeMap)).operations;

  it('are variables of their own types, with a mode for each context, aliases and no scopes', async () => {
    const mock = createFigmaMock().install();
    const operations = await planOf(motion);
    assert.ok(!operations.some((op) => op.kind === 'NOTE'), 'nothing is said of scopes they do not have');
    const summary = await runOperations(operations, { onProgress: () => {} });
    assert.equal(summary.failed, 0, JSON.stringify(summary.results.filter((result) => result.status === 'failed')));

    const quick = mock.variable('theme', 'motion/quick')!;
    assert.equal(quick.resolvedType, 'TIMING');
    assert.ok(figmaValuesEqual(mock.valueFor('theme', 'motion/quick', 'light'), 0.2));
    assert.equal(mock.valueFor('theme', 'motion/quick', 'dark'), 0);
    assert.equal(mock.valueFor('Demo', 'motion/slow', 'default'), 0.5);
    assert.equal(mock.variable('Demo', 'motion/out')!.resolvedType, 'EASING');
    assert.ok(figmaValuesEqual(mock.valueFor('Demo', 'motion/out', 'default'), bezier(0.2, 0, 0, 1)));
    assert.equal((mock.valueFor('Demo', 'fade/duration', 'default') as { id: string }).id, quick.id);

    assert.ok((await planOf(motion)).every((op) => op.kind === 'SKIP' && op.reason === 'unchanged'));
  });

  it('refuse a list of scopes, and a value that is neither', async () => {
    createFigmaMock().install();
    const operations = await planOf(
      documentOf({ a: { ...ms(200), ...scoped('GAP') }, b: { ...curve(0.2, 0, 0, 1), ...scoped('ALL_FILLS') }, c: ms(100) }),
    );
    const skips = operations.flatMap((op) => (op.kind === 'SKIP' ? [op.reason] : []));
    assert.equal(skips.length, 2);
    assert.match(skips[0], /GAP does not suit a TIMING variable; skipped/);
    assert.match(skips[1], /ALL_FILLS does not suit an EASING variable; skipped/);
  });
});

describe('a duration, an easing and a paint’s opacity synced to FigCraft', () => {
  const folder = mkdtempSync(join(tmpdir(), 'toghen-motion-'));
  process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'motion.resolver.json');
  const run = async (document: ResolverDocument, ...target: string[]) => {
    writeFileSync(path, JSON.stringify(document));
    let stdout = '';
    let stderr = '';
    const code = await main(['variables', path, ...target], {
      cwd: folder,
      readFile: (file) => readFileSync(file, 'utf8'),
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      pairingFile: join(folder, 'never-written'),
    });
    assert.equal(code, 0, stderr);
    return stdout;
  };
  const held = (fake: FakeFigcraft, name: string) => {
    const variable = fake.tabs[fake.active].variables.find((candidate) => candidate.name === name);
    return variable && [variable.resolvedType, ...Object.values(variable.values as Record<string, { value: unknown }>).map((v) => v.value)];
  };
  const customBezier = { customBezier: { x1: 0.2, y1: 0, x2: 0, y2: 1 } };

  it('are a number in milliseconds and an easing in the app, a named curve there being a hand edit', async () => {
    const fake = await startFakeFigcraft(['Target']);
    try {
      const live = ['--figcraft', String(fake.port)];
      await run(motion, ...live);
      assert.deepEqual(held(fake, 'motion/quick'), ['number', 200, 0]);
      assert.deepEqual(held(fake, 'motion/slow'), ['number', 500]);
      assert.deepEqual(held(fake, 'motion/out'), ['easing', customBezier]);
      assert.match(await run(motion, ...live), /Variable sync: 0 applied/);

      const out = fake.tabs[0].variables.find((variable) => variable.name === 'motion/out')!;
      for (const mode of Object.keys(out.values)) out.values[mode] = { type: 'easing', value: 'easeInOut' };
      assert.match(await run(motion, ...live), /1 drifted/);
      await run(motion, ...live, '--overwrite-drift');
      assert.deepEqual(held(fake, 'motion/out'), ['easing', customBezier]);
    } finally {
      await fake.close();
    }
  });

  it('take no purpose from a name: a duration called opacity, width or gap is a time', async () => {
    const fake = await startFakeFigcraft(['Target']);
    try {
      const named = documentOf({
        fade: { opacity: ms(200), width: ms(300), gap: { $root: ms(400) }, own: { ...ms(500), ...scoped('GAP') } },
      });
      assert.doesNotMatch(await run(named, '--figcraft', String(fake.port), '--verbose'), /is an opacity/);
      assert.deepEqual(held(fake, 'fade/opacity'), ['number', 200]);
      const scopes = (name: string) => fake.tabs[0].variables.find((variable) => variable.name === name)?.scopes;
      assert.deepEqual(scopes('fade/width'), scopes('fade/opacity'));
      assert.deepEqual(scopes('fade/gap/$root'), scopes('fade/opacity'));
      assert.notDeepEqual(scopes('fade/own'), scopes('fade/opacity'), 'a declared list stands');
    } finally {
      await fake.close();
    }
  });

  it('stop a run whose component binds a duration to a number’s field, though the variable there is a number', async () => {
    const fake = await startFakeFigcraft(['Target']);
    const live = ['--figcraft', String(fake.port)];
    writeFileSync(join(folder, 'card.component.kdl'), 'component Card\nFRAME Card width="{motion.slow}" height=(literal)10\n');
    try {
      await run(motion, ...live);
      let stderr = '';
      const code = await main(['components', 'card.component.kdl', '--resolver', path, ...live], {
        cwd: folder,
        readFile: (file) => readFileSync(file, 'utf8'),
        stdout: () => {},
        stderr: (text) => (stderr += text),
        pairingFile: join(folder, 'never-written'),
      });
      assert.equal(code, 1);
      assert.match(stderr, /token Demo\.motion\.slow.* is a duration, bound to width/);
    } finally {
      await fake.close();
    }
  });

  it('is skipped, an easing alone, by an app that lists no easing variables', async () => {
    const fake = await startFakeFigcraft(['Target']);
    fake.old = true;
    try {
      const said = await run(motion, '--figcraft', String(fake.port), '--verbose');
      assert.match(said, /skipped: "Demo\.motion\.out": unsupported token type cubicBezier/);
      assert.deepEqual(held(fake, 'motion/quick'), ['number', 200, 0]);
      assert.equal(held(fake, 'motion/out'), undefined);
    } finally {
      await fake.close();
    }
  });

  it('is written headless from 0.21.0, which the session says it is', async () => {
    const before = { ...process.env };
    process.env.FIGCRAFT_CLI = join(dirname(fileURLToPath(import.meta.url)), 'support', 'fakeFigcraftCli.mjs');
    try {
      for (const [version, expected] of [
        ['0.20.0', undefined],
        ['0.21.0', ['easing', customBezier]],
      ] as const) {
        const fake = await startFakeFigcraft(['Untitled']);
        process.env.FAKE_FIGCRAFT_PORT = String(fake.port);
        process.env.FAKE_FIGCRAFT_VERSION = version;
        const file = join(folder, `${version}.figcraft`);
        assert.ok(!existsSync(file));
        await run(motion, '--figcraft-file', file);
        assert.deepEqual(held(fake, 'motion/out'), expected, version);
        await fake.close();
      }
    } finally {
      process.env = before;
    }
  });

  it("names a paint's opacity it skips, and leaves nothing behind for a run into Figma", async () => {
    const fake = await startFakeFigcraft(['Target']);
    const tokens = documentOf({ tint: { $type: 'number', $value: 0.5, ...scoped('COLOR_OPACITY') }, gap: { $type: 'number', $value: 4 } });
    try {
      const said = await run(tokens, '--figcraft', String(fake.port));
      assert.match(said, /"Demo\.tint" has figma\.scopes \["COLOR_OPACITY"\], but FigCraft has no COLOR_OPACITY scope; skipped\./);
      assert.equal(held(fake, 'tint'), undefined);
      assert.ok(held(fake, 'gap'));
    } finally {
      await fake.close();
    }
    assert.deepEqual(checkDeclaration(['COLOR_OPACITY'], 'FLOAT'), { scopes: ['COLOR_OPACITY'] });
  });
});
