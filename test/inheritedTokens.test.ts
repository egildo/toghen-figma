/**
 * What lib reads of a document beside plain tokens, as the sync and a component file meet it: a group that takes
 * another's tokens (`$extends`), a `$ref` in place of a token, a group's own token (`$root`), a context named
 * `default` that is not the default, and a dot in the document's name. Synthetic tokens in the W3C structured shapes.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { EXECUTE_VARIABLE_SYNC } from '../main/handlers/executeVariableSync.js';
import { LOAD_DOCUMENT } from '../main/handlers/loadDocument.js';
import { PLAN_VARIABLE_SYNC } from '../main/handlers/planVariableSync.js';
import { VariableSyncEngine } from '../main/engines/variableSyncEngine.js';
import { getState, resetState } from '../main/runtimeState.js';
import { defaultTokenTypeMap } from '../shared/tokenTypeMap.js';
import { byAddress, runFile } from './components/support.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from './support/figmaMock.js';
import { oneFile } from './support/oneFile.js';
import { stampOf } from './support/stamps.js';

type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Tokens = Record<string, unknown>;

const px = (value: number) => ({ $type: 'dimension', $value: { value, unit: 'px' } });
const gray = (value: number) => ({ colorSpace: 'srgb', components: [value, value, value] });
const color = (value: number) => ({ $type: 'color', $value: gray(value) });

const documentOf = (tokens: Tokens, dark?: Tokens, name = 'Demo'): ResolverDocument =>
  ({
    version: '2025-11-01',
    name,
    sets: { base: { sources: [tokens] } },
    ...(dark ? { modifiers: { theme: { default: 'light', contexts: { light: [{}], dark: [dark] } } } } : {}),
    resolutionOrder: [{ $ref: '#/sets/base' }, ...(dark ? [{ $ref: '#/modifiers/theme' }] : [])],
  }) as unknown as ResolverDocument;

/** Syncs a document into the mock through the plugin's own commands, and answers the plan it ran. */
async function sync(document: ResolverDocument) {
  await LOAD_DOCUMENT(oneFile(JSON.stringify(document), 'kit.resolver.json'));
  await PLAN_VARIABLE_SYNC({});
  const plan = getState().lastPlan!;
  await EXECUTE_VARIABLE_SYNC();
  return plan;
}
const quiet = async (document: ResolverDocument) =>
  assert.deepEqual(
    (await sync(document)).filter((op) => op.kind !== 'SKIP' && op.kind !== 'NOTE' && op.kind !== 'WARNING'),
    [],
  );
const aliasOf = (mock: FigmaMockHandle, collection: string, name: string, mode = 'default') =>
  (mock.valueFor(collection, name, mode) as { id?: string }).id;
const red = (mock: FigmaMockHandle, collection: string, name: string, mode: string) =>
  Number((mock.valueFor(collection, name, mode) as { r: number }).r.toFixed(4));

describe('tokens a document does not write out, synced', () => {
  useFigmaMock();
  let mock: FigmaMockHandle;
  beforeEach(() => {
    mock = createFigmaMock().install();
    resetState();
  });

  it('are aliases of the ones they come from, for a group that extends another and for a `$ref`', async () => {
    const document = documentOf(
      {
        button: { gap: px(8), color: color(0.2) },
        small: { $extends: '{button}', gap: px(4) },
        page: { ink: { $ref: '#/button/color' } },
      },
      { button: { color: { $value: gray(0.9) } } },
    );
    await sync(document);

    const source = mock.variable('theme', 'button/color')!;
    assert.equal(aliasOf(mock, 'Demo', 'small/color'), source.id);
    assert.equal(aliasOf(mock, 'Demo', 'page/ink'), source.id);
    assert.equal(mock.valueFor('Demo', 'small/gap', 'default'), 4, 'what the group writes wins');
    assert.deepEqual([...mock.variable('Demo', 'small/color')!.scopes], ['TEXT_FILL'], 'its name says what it is for');
    await quiet(document);
  });

  it('keep the parts, the list of scopes and the type of the group they come from', async () => {
    const document = documentOf({
      $extensions: { 'com.toghen': { css: { parts: { pointer: { hover: '&:hover' } } } } },
      button: {
        $type: 'color',
        $extensions: { 'com.toghen': { figma: { scopes: ['STROKE_COLOR'] } } },
        fill: { $value: gray(0.2) },
        hover: { fill: { $value: gray(0.4) } },
      },
      small: { $extends: '{button}' },
    });
    await sync(document);

    const small = mock.variable('pointer', 'small/fill')!;
    assert.equal(small.resolvedType, 'COLOR');
    assert.deepEqual([...small.scopes], ['STROKE_COLOR']);
    assert.equal(mock.variable('Demo', 'small/hover/fill'), undefined, 'the part is a mode');
    assert.equal(aliasOf(mock, 'pointer', 'small/fill', 'rest'), mock.variable('pointer', 'button/fill')!.id);
    assert.equal(red(mock, 'pointer', 'small/fill', 'hover'), 0.4, 'the part it comes from is a mode, so its value is written');
    await quiet(document);
  });

  it('are written where the one they come from has a value, and refused where a context has none: the plan goes on', async () => {
    // `glow` is a token of the extended group in dark alone.
    const resolver = new Resolver(
      documentOf(
        { button: { gap: px(8) }, small: { $extends: '{button}' }, tiny: { $extends: '{small}' }, own: { $extends: '{button}' } },
        { button: { glow: color(0.9) }, own: { glow: color(0.1) } },
      ),
    );
    const { operations } = await new VariableSyncEngine().buildPlan(resolver, 'Demo', defaultTokenTypeMap);
    const made = operations.flatMap((op) => (op.kind === 'CREATE_VARIABLE' ? [op.path] : []));
    assert.deepEqual(made.sort(), ['button/gap', 'own/gap', 'small/gap', 'tiny/gap']);
    const said = (path: string) =>
      operations.flatMap((op) => ('path' in op && op.path === path ? [op.kind, 'message' in op && op.message] : []));
    const rest = 'and a hole is not filled or guessed, so it is not written.';
    assert.match(said('Demo.button.glow').join(), /^WARNING,"Demo\.button\.glow" is defined only in theme=dark/);
    assert.deepEqual(said('Demo.small.glow'), [
      'WARNING',
      `"Demo.small.glow" refers to "Demo.button.glow", which has no value at the defaults, ${rest}`,
    ]);
    assert.deepEqual(said('Demo.tiny.glow'), [
      'WARNING',
      `"Demo.tiny.glow" refers to "Demo.small.glow", which has no value at the defaults, ${rest}`,
    ]);
    assert.deepEqual(said('Demo.own.glow'), [
      'WARNING',
      `"Demo.own.glow" refers to "Demo.button.glow", which has no value in theme=light, ${rest}`,
    ]);
  });

  it('are named with their `$root`, are for what the group is named for, and take the group’s name in CSS', async () => {
    const document = documentOf({
      brand: { $root: color(0.2), strong: color(0.1) },
      card: { backgroundColor: { $root: color(0.8), muted: color(0.9) } },
    });
    await sync(document);

    const root = mock.variable('Demo', 'brand/$root')!;
    assert.equal(root.codeSyntax.WEB, 'var(--brand)');
    assert.deepEqual([...mock.variable('Demo', 'card/backgroundColor/$root')!.scopes].sort(), ['FRAME_FILL', 'SHAPE_FILL']);
    await quiet(document);

    const report = await runFile(mock, 'component Thing\nFRAME Root layoutMode=VERTICAL {\n    fills "{brand.$root}"\n}\n');
    const layer = byAddress((mock.node(report.setId!) as Node).children[0]).get('Root')!;
    assert.equal(layer.fills[0].boundVariables.color.id, root.id);
  });
});

describe('names that mean something to lib', () => {
  useFigmaMock();
  beforeEach(() => resetState());

  it('are a context named `default` beside another default: two modes, each with its own value', async () => {
    const mock = createFigmaMock().install();
    const document = {
      ...documentOf({ ink: color(0.5) }),
      modifiers: { contrast: { default: 'high', contexts: { high: [{ ink: color(0) }], default: [{ ink: color(0.3) }] } } },
      resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/contrast' }],
    } as unknown as ResolverDocument;
    await sync(document);
    assert.deepEqual(
      ['high', 'default'].map((mode) => red(mock, 'contrast', 'ink', mode)),
      [0, 0.3],
    );
    await quiet(document);
  });

  it('are a dot in the document’s name: the collection keeps it, the stamps have a hyphen, and a component binds', async () => {
    const mock = createFigmaMock().install();
    const document = documentOf({ page: { gap: px(8), ink: color(0.2) } }, { page: { ink: { $value: gray(0.9) } } }, 'Kit 2.0');
    await sync(document);

    const gap = mock.variable('Kit 2.0', 'page/gap')!;
    assert.equal(stampOf(gap)!.is.token, 'Kit 2-0.page.gap');
    await quiet(document);

    const report = await runFile(mock, 'component Thing\nFRAME Root layoutMode=VERTICAL itemSpacing="{page.gap}"\n');
    const layer = byAddress((mock.node(report.setId!) as Node).children[0]).get('Root')!;
    assert.equal(layer.boundVariables.itemSpacing.id, gap.id);
  });
});
