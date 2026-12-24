/**
 * What a sync says of the objects another document wrote, and of its own that no token has any more.
 *
 * Two documents synced into one file each take what the other wrote under a shared name, and the plan says so. A
 * variable or a style whose token is gone is counted on every sync, listed with `prune: 'list'`, and removed by a plan
 * of its own, `prune: 'remove'`, which the command line runs last. Synthetic documents in the W3C structured shapes.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { StyleSyncEngine } from '../main/engines/styleSyncEngine.js';
import { VariableSyncEngine } from '../main/engines/variableSyncEngine.js';
import { figmaCollectionNameFor } from '../main/utils/resolverModes.js';
import { runOperations } from '../main/engines/batchRunner.js';
import { defaultTokenTypeMap } from '../shared/tokenTypeMap.js';
import type { Operation } from '../shared/operations.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from './support/figmaMock.js';
import { copyStamp, stampOf } from './support/stamps.js';

type Tokens = Record<string, unknown>;

const px = (value: number) => ({ value, unit: 'px' });
const srgb = (...components: number[]) => ({ colorSpace: 'srgb', components });
const color = (...components: number[]) => ({ $type: 'color', $value: srgb(...components) });
const size = (value: number) => ({ $type: 'dimension', $value: px(value) });
const shadow = (blur: number) => ({
  $type: 'shadow',
  $value: { color: srgb(0, 0, 0), offsetX: px(0), offsetY: px(1), blur: px(blur), spread: px(0) },
});

/** A document of `base`, and with `dark` a modifier `theme` whose context `dark` holds those tokens. */
const documentOf = (name: string, base: Tokens, dark?: Tokens): Resolver =>
  new Resolver({
    version: '2025-11-01',
    name,
    sets: { base: { sources: [base] } },
    ...(dark ? { modifiers: { theme: { default: 'light', contexts: { light: [{}], dark: [dark] } } } } : {}),
    resolutionOrder: [{ $ref: '#/sets/base' }, ...(dark ? [{ $ref: '#/modifiers/theme' }] : [])],
  } as unknown as ResolverDocument);

type Options = { allowBreaking?: boolean; prune?: 'list' | 'remove' };
const variables = async (resolver: Resolver, options: Options = {}, collection = figmaCollectionNameFor(resolver)) =>
  (await new VariableSyncEngine().buildPlan(resolver, collection, defaultTokenTypeMap, options)).operations;
const styles = async (resolver: Resolver, options: Options = {}) =>
  (await new StyleSyncEngine().buildPlan(resolver, defaultTokenTypeMap, undefined, options)).operations;
const run = async (operations: Operation[]): Promise<void> => {
  const summary = await runOperations(operations, { onProgress: () => {} });
  assert.deepEqual(
    summary.results.filter((result) => result.status === 'failed'),
    [],
  );
};
const sync = async (resolver: Resolver): Promise<void> => {
  await run(await variables(resolver, { allowBreaking: true }));
  await run(await styles(resolver));
};
const said = (operations: Operation[], kind: 'WARNING' | 'NOTE' | 'BREAKING'): string[] =>
  operations.flatMap((op) => (op.kind === kind && 'message' in op ? [op.message as string] : []));

describe('two documents synced into one file', () => {
  useFigmaMock();

  const base = { surface: color(0.9, 0.9, 0.9), text: color(0.1, 0.1, 0.1), fx: { low: shadow(2) } };
  const dark = { surface: { $value: srgb(0.1, 0.1, 0.1) }, text: { $value: srgb(0.9, 0.9, 0.9) } };
  const one = () => documentOf('One', base, dark);
  const two = () => documentOf('Two', base, dark);
  const taken = (other: string) => [
    `2 variables here were written by the document "${other}", in "theme"; this sync takes them, and they hold this document's values from now on. ` +
      'If both documents are synced into this file, each run takes them back.',
  ];

  it('says once which document wrote the variables this one takes, and again when the other takes them back', async () => {
    createFigmaMock().install();
    await sync(one());

    const first = await variables(two());
    assert.deepEqual(said(first, 'WARNING'), taken('One'));
    await run(first);
    assert.deepEqual(said(await variables(two()), 'WARNING'), [], 'they are its own now');

    assert.deepEqual(said(await variables(one()), 'WARNING'), taken('Two'));
  });

  it('says the same of styles', async () => {
    createFigmaMock().install();
    const plain = (name: string) => documentOf(name, base);
    await sync(plain('One'));

    const first = await styles(plain('Two'));
    assert.deepEqual(said(first, 'WARNING'), [
      `1 style here was written by the document "One"; this sync takes it, and it holds this document's values from now on. ` +
        'If both documents are synced into this file, each run takes it back.',
    ]);
    await run(first);
    assert.deepEqual(said(await styles(plain('Two')), 'WARNING'), []);
  });

  it('says nothing of what no document wrote, or this one did for another token', async () => {
    const mock = createFigmaMock()
      .withCollection('theme', ['light', 'dark'])
      .withVariable('theme', 'surface', 'COLOR', { light: { r: 1, g: 1, b: 1, a: 1 } })
      .install();
    assert.deepEqual(said(await variables(one()), 'WARNING'), []);
    await sync(one());

    // `text` is `ink` now: the variable a person named so is taken over within the document.
    mock.variable('theme', 'text')!.name = 'ink';
    const renamed = documentOf('One', { ink: base.text }, { ink: dark.text });
    assert.deepEqual(said(await variables(renamed), 'WARNING'), []);
  });
});

describe('what no token has any more', () => {
  useFigmaMock();

  const keep = { gap: size(8), fx: { low: shadow(2) } };
  const all = { ...keep, pad: size(4), rule: size(1), fx: { low: shadow(2), high: shadow(8) } };
  const NOTE = (what: string) => `${what}; --prune lists them, and with --allow-breaking removes them.`;
  const names = (mock: FigmaMockHandle) => [...mock.variables(), ...mock.styles()].map((held) => held.name).sort();
  const prune = async (resolver: Resolver, options: Options) => [
    ...(await styles(resolver, options)),
    ...(await variables(resolver, options)),
  ];
  const listed = async (resolver: Resolver) => said(await prune(resolver, { prune: 'list' }), 'BREAKING');
  const NARROW = /offered to every field/;

  it('is counted on every sync, for variables and for styles, and not where nothing is left over', async () => {
    createFigmaMock().install();
    await sync(documentOf('Demo', all));
    const notes = async (tokens: Tokens) => [
      said(await variables(documentOf('Demo', tokens)), 'NOTE').filter((note) => !NARROW.test(note)),
      said(await styles(documentOf('Demo', tokens)), 'NOTE'),
    ];

    assert.deepEqual(await notes(all), [[], []]);
    assert.deepEqual(await notes(keep), [
      [NOTE('2 variables are left over: no token of the document has them any more')],
      ['1 style is left over: no token of the document has it any more; --prune lists it, and with --allow-breaking removes it.'],
    ]);
  });

  it('is listed with prune, a breaking row each, and carried by no step of the ordinary plan', async () => {
    createFigmaMock().install();
    await sync(documentOf('Demo', all));

    const operations = await prune(documentOf('Demo', keep), { prune: 'list', allowBreaking: true });

    assert.deepEqual(said(operations, 'BREAKING'), [
      'The effect style "fx/high" has no token any more; it is removed at the end of the run.',
      '"pad" in "Demo" has no token any more; it is removed at the end of the run.',
      '"rule" in "Demo" has no token any more; it is removed at the end of the run.',
    ]);
    assert.ok(operations.every((op) => op.kind !== 'DELETE_VARIABLE' && op.kind !== 'DELETE_STYLE'));
    const summary = new StyleSyncEngine().summarizePlan(await styles(documentOf('Demo', keep), { prune: 'list' }));
    assert.equal(summary.breaking, 1);
  });

  it('is removed by a plan of its own, which holds nothing else, and then never mentioned again', async () => {
    const mock = createFigmaMock().install();
    await sync(documentOf('Demo', all));
    const after = documentOf('Demo', { ...keep, gap: size(9) });

    const operations = await prune(after, { prune: 'remove' });
    assert.deepEqual(
      operations.map((op) => op.kind),
      ['BREAKING', 'DELETE_STYLE', 'BREAKING', 'DELETE_VARIABLE', 'BREAKING', 'DELETE_VARIABLE'],
    );
    await run(operations);

    assert.deepEqual(names(mock), ['fx/low', 'gap']);
    assert.deepEqual(await prune(after, { prune: 'remove' }), []);
    assert.deepEqual(
      said(await prune(after, {}), 'NOTE').filter((note) => !NARROW.test(note)),
      [],
    );
  });

  it('takes the stamp off a person’s copies of what it removes, and the row says so', async () => {
    const mock = createFigmaMock().install();
    await sync(documentOf('Demo', all));
    const copyOf = figma.variables.createVariable('pad copy', (await figma.variables.getLocalVariableCollectionsAsync())[0], 'FLOAT');
    copyStamp(mock.variable('Demo', 'pad')!, mock.variable('Demo', 'pad copy')!);
    const style = figma.createEffectStyle();
    style.name = 'fx/high copy';
    const high = mock.styles('EFFECT').find((held) => held.name === 'fx/high')!;
    copyStamp(high, mock.styles('EFFECT').at(-1)!);

    const operations = await prune(documentOf('Demo', keep), { prune: 'remove' });
    const rows = said(operations, 'BREAKING');
    assert.match(rows[0], new RegExp(`end of the run; .*"fx/high copy" \\(${style.id}\\)`));
    assert.match(rows[1], new RegExp(`end of the run; .*"pad copy" \\(${copyOf.id}\\)`));
    await run(operations);

    assert.deepEqual(names(mock), ['fx/high copy', 'fx/low', 'gap', 'pad copy']);
    assert.equal(stampOf(mock.variable('Demo', 'pad copy')!), undefined);
    assert.equal(stampOf(mock.styles('EFFECT').at(-1)!), undefined);
  });

  it('is not a token that is refused, cannot be built, is edited in Figma, or has no type Figma holds', async () => {
    const mock = createFigmaMock().install();
    await sync(documentOf('Demo', all));
    mock.variable('Demo', 'gap')!.setValueForMode(mock.collection('Demo')!.modes[0].modeId, 40);
    const { $type, $value } = shadow(8);

    const broken = {
      ...all,
      pad: { $type: 'number', $value: 4, $extensions: { 'com.toghen': { figma: { scopes: ['NOT_A_SCOPE'] } } } },
      rule: { $type: 'strokeStyle', $value: 'dashed' },
      fx: { low: shadow(2), high: { $type, $value: { ...$value, color: 'currentColor' } } },
    };

    assert.deepEqual(await listed(documentOf('Demo', broken)), []);
  });

  const parts = { $extensions: { 'com.toghen': { css: { parts: { mood: { alert: '[data-mood=alert]' } } } } } };
  const tag = (fill: object, alert: object = color(0.8, 0.2, 0.2)) => ({ tag: { fill, alert: { fill: alert } } });

  it('is not a part, or a chain’s link, of a token that is refused or skipped: neither has another variable to go to', async () => {
    createFigmaMock().install();
    const night = { ui: { tag: { fill: { $value: srgb(0.1, 0.1, 0.1) } } }, ink: { $value: srgb(1, 1, 1) } };
    const ink = color(0, 0, 0);
    // Without the vocabulary each part is a variable of its own; `ink` has a value in `theme` alone.
    await sync(documentOf('Demo', { ui: tag(color(0.9, 0.9, 0.9)), ink }, night));

    const wrong = { $extensions: { 'com.toghen': { figma: { scopes: ['NOT_A_SCOPE'] } } } };
    const refused = { ui: { ...parts, ...tag({ ...color(0.9, 0.9, 0.9), ...wrong }) }, ink };
    assert.deepEqual(await listed(documentOf('Demo', refused, night)), [], 'its rest is refused');
    const skipped = { ui: { ...parts, ...tag({ $type: 'color', $value: 'currentColor' }) }, ink };
    assert.deepEqual(await listed(documentOf('Demo', skipped, { ink: night.ink })), [], 'its rest cannot be written');
  });

  it('is not the old variable of a token that is a style now and cannot be built, nor the old style of one that is refused', async () => {
    const mock = createFigmaMock().install();
    await sync(documentOf('Demo', { gap: size(8), pad: shadow(2), fx: shadow(4) }));
    const unbuilt = { ...shadow(2), $value: { ...shadow(2).$value, color: 'currentColor' } };
    const refused = { $type: 'number', $value: 40, $extensions: { 'com.toghen': { figma: { scopes: ['OPACITY'] } } } };
    const next = documentOf('Demo', { gap: unbuilt, pad: refused, fx: { $type: 'color', $value: 'currentColor' } });

    assert.deepEqual(await listed(next), []);
    await run(await prune(next, { prune: 'remove' }));
    assert.deepEqual(names(mock), ['fx', 'gap', 'pad']);

    // Once it can be written, the old one goes.
    const fixed = documentOf('Demo', { gap: shadow(2), pad: { ...refused, $value: 0.4 }, fx: shadow(4) });
    assert.equal((await listed(fixed)).length, 2);
  });

  it('is not a style whose token only a context that is not the default defines', async () => {
    createFigmaMock().install();
    await sync(documentOf('Demo', all, {}));

    assert.deepEqual(await listed(documentOf('Demo', { ...all, fx: keep.fx }, { fx: { high: shadow(8) } })), []);
  });

  it('is a style whose token is no longer a style, and a variable whose token is one now', async () => {
    createFigmaMock().install();
    await sync(documentOf('Demo', { gap: size(8), pad: shadow(2) }));

    assert.deepEqual(await listed(documentOf('Demo', { gap: shadow(2), pad: size(8) })), [
      'The effect style "pad" has no token any more; it is removed at the end of the run.',
      '"gap" in "Demo" has no token any more; it is removed at the end of the run.',
    ]);
  });

  it('is not a variable or a style another token takes by its name, nor one that moved', async () => {
    const mock = createFigmaMock().install();
    await sync(documentOf('Demo', all, {}));
    mock.variable('Demo', 'pad')!.name = 'inset';
    mock.styles('EFFECT').find((held) => held.name === 'fx/high')!.name = 'fx/top';

    const { pad, ...rest } = all;
    const next = documentOf('Demo', { ...rest, inset: pad, fx: { low: shadow(2), top: shadow(8) } }, { rule: { $value: px(2) } });

    assert.deepEqual(await listed(next), ['"rule" moves from "Demo" to "theme"; the old variable is removed.']);
  });

  it('is the variable of a part that is a mode now, and the link of a chain that is no chain now', async () => {
    createFigmaMock().install();
    const parts = { $extensions: { 'com.toghen': { css: { parts: { mood: { alert: '[data-mood=alert]' } } } } } };
    // Without the vocabulary each part is a variable of its own.
    await sync(documentOf('Demo', { ui: { tag: { fill: color(0.9, 0.9, 0.9), alert: { fill: color(0.8, 0.2, 0.2) } } } }));

    const folded = documentOf('Demo', { ui: { ...parts, tag: { fill: color(0.9, 0.9, 0.9), alert: { fill: color(0.8, 0.2, 0.2) } } } });

    assert.deepEqual(
      (await listed(folded)).filter((row) => row.includes('no token')),
      ['"ui/tag/alert/fill" in "Demo" has no token any more; it is removed at the end of the run.'],
    );
  });

  it('is not in a collection the plan may not write to: its default mode is gone from the modifier', async () => {
    const mock = createFigmaMock().install();
    await sync(documentOf('Demo', all, { gap: { $value: px(9) }, pad: { $value: px(5) } }));
    mock.collection('theme')!.renameMode(mock.collection('theme')!.modes[0].modeId, 'day');

    const rows = await listed(documentOf('Demo', keep, { gap: { $value: px(9) } }));
    assert.deepEqual(rows, [
      'The effect style "fx/high" has no token any more; it is removed at the end of the run.',
      '"rule" in "Demo" has no token any more; it is removed at the end of the run.',
    ]);
  });

  it('is never another document’s, and never everything where the document is empty', async () => {
    const mock = createFigmaMock().install();
    await sync(documentOf('Other', { lead: size(2), fx: { soft: shadow(3) } }));
    await sync(documentOf('Demo', all));

    assert.ok((await listed(documentOf('Demo', keep))).every((row) => !/lead|soft/.test(row)));
    assert.deepEqual(await prune(documentOf('Demo', {}), { prune: 'remove' }), []);
    assert.equal(names(mock).length, 7);
  });
});
