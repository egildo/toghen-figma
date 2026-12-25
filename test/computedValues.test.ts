/**
 * Values the core computes, through the real engines: a colour written `color-mix()`, a dimension written `calc()`,
 * the shadow of issue #123 whose colour mixes a token with `transparent`, a gradient of a named colour and an
 * `oklch()` string. A value the core cannot compute (a mix with `currentColor`) is one skip with the core's reason.
 * Synthetic tokens in the W3C structured shapes, the Figma mock.
 */

import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeColorToSRGB01, Resolver, type ResolverDocument } from '@toghen/lib';
import { VariableSyncEngine } from '../main/engines/variableSyncEngine.js';
import { StyleSyncEngine } from '../main/engines/styleSyncEngine.js';
import { run } from '../main/components/run.js';
import { readComponentFile, type Desired } from '../shared/components/index.js';
import { resetState, setState } from '../main/runtimeState.js';
import { toPaintStyleProps } from '../main/utils/figmaStyleAdapter.js';
import { defaultTokenTypeMap } from '../shared/tokenTypeMap.js';
import type { Operation } from '../shared/operations.js';
import { danglingSymbolWarnings } from '../main/utils/planSymbols.js';
import { runOperations } from '../main/engines/batchRunner.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from './support/figmaMock.js';
import { byAddress } from './components/support.js';

const shadowOf = (color: string) => ({ color, offsetX: '0px', offsetY: '1px', blur: '2px', spread: '0px' });

const DOCUMENT = {
  version: '2025-11-01',
  name: 'Demo',
  sets: {
    base: {
      sources: [
        {
          ink: { $type: 'color', $value: { colorSpace: 'oklch', components: [0.3, 0.1, 260] } },
          paper: { $type: 'color', $value: { colorSpace: 'oklch', components: [0.95, 0.02, 90] } },
          wash: { $type: 'color', $value: 'color-mix(in oklch, {ink} 40%, {paper})' },
          glow: { $type: 'color', $value: 'color-mix(in srgb, currentColor 40%, {ink})' },
          space: { md: { $type: 'dimension', $value: { value: 1, unit: 'rem' } } },
          gap: { $type: 'dimension', $value: 'calc({space.md} * 2)' },
          shadow: {
            $type: 'shadow',
            ink: { $type: 'color', $value: { colorSpace: 'srgb', components: [0.2, 0.4, 0.6] } },
            raised: { $value: shadowOf('color-mix(in srgb, {shadow.ink} 5%, transparent)') },
            lit: { $value: shadowOf('color-mix(in srgb, currentColor 40%, {shadow.ink})') },
          },
          elevation: { card: { $type: 'shadow', $value: '{shadow.raised}' } },
          sky: {
            $type: 'gradient',
            $value: {
              type: 'linear',
              angle: '0.25turn',
              stops: [
                { color: 'rebeccapurple', position: 0 },
                { color: 'oklch(0.7 0.15 150)', position: 1 },
              ],
            },
          },
        },
      ],
    },
  },
  resolutionOrder: [{ $ref: '#/sets/base' }],
} as unknown as ResolverDocument;

type Skip = Extract<Operation, { kind: 'SKIP' }>;
const valueOf = (operations: Operation[], path: string): unknown =>
  operations.find(
    (op): op is Extract<Operation, { kind: 'SET_VARIABLE_VALUE' }> => op.kind === 'SET_VARIABLE_VALUE' && op.tokenPath === path,
  )?.value;
const styleOf = (operations: Operation[], path: string) =>
  operations.find((op): op is Extract<Operation, { kind: 'CREATE_STYLE' }> => op.kind === 'CREATE_STYLE' && op.tokenPath === path);
const near = (actual: number, expected: number, what: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${what}: ${actual} is not ${expected}`);

describe('values the core computes, in Figma', () => {
  useFigmaMock();
  afterEach(() => resetState());

  it('writes a COLOR variable from color-mix() of two oklch tokens, as the core computes the mix', async () => {
    createFigmaMock().install();
    const { operations } = await new VariableSyncEngine().buildPlan(new Resolver(DOCUMENT), 'Demo', defaultTokenTypeMap);
    const wash = valueOf(operations, 'Demo.wash') as { r: number; g: number; b: number; a: number };
    assert.ok(wash, 'the mix is written');
    const expected = normalizeColorToSRGB01('color-mix(in oklch, oklch(0.3 0.1 260) 40%, oklch(0.95 0.02 90))');
    for (const channel of ['r', 'g', 'b', 'a'] as const) near(wash[channel], expected[channel], channel);
  });

  it("skips a COLOR variable that mixes currentColor, with the core's reason, and writes the rest", async () => {
    createFigmaMock().install();
    const { operations } = await new VariableSyncEngine().buildPlan(new Resolver(DOCUMENT), 'Demo', defaultTokenTypeMap);
    const rows = operations.filter((op): op is Skip => op.kind === 'SKIP' && op.path === 'Demo.glow');
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0].cause, 'cannot-write');
    assert.match(
      rows[0].reason,
      /^"Demo\.glow" cannot be written in Demo \/ default: 'color-mix\(.*currentColor has no value until an element uses it/,
    );
    assert.equal(valueOf(operations, 'Demo.glow'), undefined, 'not half written');
    assert.ok(valueOf(operations, 'Demo.wash'), 'the plan went on');
  });

  it('writes a FLOAT variable from calc() of a rem token, in pixels', async () => {
    createFigmaMock().install();
    const { operations } = await new VariableSyncEngine().buildPlan(new Resolver(DOCUMENT), 'Demo', defaultTokenTypeMap);
    assert.equal(valueOf(operations, 'Demo.gap'), 32);
  });

  it('builds the effect style of a shadow whose colour mixes a token with transparent: the token at alpha 0.05 (issue #123)', async () => {
    createFigmaMock().install();
    const { operations } = await new StyleSyncEngine().buildPlan(new Resolver(DOCUMENT), defaultTokenTypeMap);
    const raised = styleOf(operations, 'Demo.shadow.raised');
    assert.ok(raised, JSON.stringify(operations.filter((op) => op.kind === 'SKIP')));
    const [effect] = (
      raised.props as {
        effects: Array<{
          color: { r: number; g: number; b: number; a: number };
          offset: { x: number; y: number };
          radius: number;
          spread: number;
        }>;
      }
    ).effects;
    near(effect.color.r, 0.2, 'r');
    near(effect.color.g, 0.4, 'g');
    near(effect.color.b, 0.6, 'b');
    near(effect.color.a, 0.05, 'a');
    assert.deepEqual([effect.offset.x, effect.offset.y, effect.radius, effect.spread], [0, 1, 2, 0]);
  });

  it('builds the paint style of a gradient of a named colour and an oklch() string, at an angle in turns', async () => {
    createFigmaMock().install();
    const { operations } = await new StyleSyncEngine().buildPlan(new Resolver(DOCUMENT), defaultTokenTypeMap);
    const sky = styleOf(operations, 'Demo.sky');
    assert.ok(sky);
    const [paint] = (
      sky.props as {
        paints: Array<{ gradientStops: Array<{ color: { r: number; g: number; b: number; a: number } }>; gradientTransform: unknown }>;
      }
    ).paints;
    const [purple, green] = paint.gradientStops.map((stop) => stop.color);
    near(purple.r, 0x66 / 255, 'r');
    near(purple.g, 0x33 / 255, 'g');
    near(purple.b, 0x99 / 255, 'b');
    const expected = normalizeColorToSRGB01('oklch(0.7 0.15 150)');
    for (const channel of ['r', 'g', 'b', 'a'] as const) near(green[channel], expected[channel], channel);
    const quarter = toPaintStyleProps({
      type: 'linear',
      angle: 90,
      stops: [
        { color: '#000000', position: 0 },
        { color: '#ffffff', position: 1 },
      ],
    });
    assert.deepEqual(paint.gradientTransform, (quarter.paints[0] as { gradientTransform: unknown }).gradientTransform, '0.25turn is 90deg');
  });

  it("skips a shadow that mixes currentColor, with the core's reason, and builds the rest", async () => {
    createFigmaMock().install();
    const { operations } = await new StyleSyncEngine().buildPlan(new Resolver(DOCUMENT), defaultTokenTypeMap);
    const rows = operations.filter((op): op is Skip => op.kind === 'SKIP' && op.path === 'Demo.shadow.lit');
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0].cause, 'cannot-build');
    assert.ok(rows[0].reason.startsWith('"Demo.shadow.lit" cannot be built in '), rows[0].reason);
    assert.match(rows[0].reason, /Token "Demo\.shadow\.lit" \(mode "[^"]+"\): color: .*currentColor has no value until an element uses it/);
    assert.ok(styleOf(operations, 'Demo.shadow.raised'), 'the plan went on');
  });
});

describe('a reference to a token the plan skips', () => {
  useFigmaMock();

  const color = (value: unknown) => ({ $type: 'color', $value: value });
  const srgb = (...components: number[]) => color({ colorSpace: 'srgb', components });
  // Computed for the element that uses it, so the core refuses it and the plan skips the token whole.
  const REFUSED = color('color-mix(in srgb, currentColor 40%, {ink})');
  const themed = (light: Record<string, unknown>, dark: Record<string, unknown>, base: Record<string, unknown> = {}) =>
    new Resolver({
      version: '2025-11-01',
      name: 'Demo',
      sets: { base: { sources: [{ ink: srgb(0, 0, 0), ...base }] } },
      modifiers: { theme: { default: 'light', contexts: { light: [light], dark: [dark] } } },
      resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/theme' }],
    } as unknown as ResolverDocument);
  const plan = async (resolver: Resolver) => (await new VariableSyncEngine().buildPlan(resolver, 'Demo', defaultTokenTypeMap)).operations;
  /** Plans and runs with nothing dangling and nothing failed, and answers the plan. */
  const sync = async (resolver: Resolver) => {
    const operations = await plan(resolver);
    assert.deepEqual(danglingSymbolWarnings(operations), []);
    const summary = await runOperations(operations, { onProgress: () => {} });
    assert.deepEqual([summary.failed, summary.skipped - operations.filter((op) => op.kind === 'SKIP').length], [0, 0]);
    return operations;
  };
  const valuesOf = (operations: Operation[], path: string) =>
    operations.flatMap((op) => (op.kind === 'SET_VARIABLE_VALUE' && op.tokenPath === path ? [[op.modeName, op.value]] : []));
  const warningsOf = (operations: Operation[], path: string) =>
    operations.flatMap((op) => (op.kind === 'WARNING' && op.path === path ? [op.message] : []));
  const writes = (operations: Operation[]) => operations.filter((op) => 'variableId' in op);
  const said = (path: string, to: string) =>
    `"${path}" refers to "${to}", which is skipped and has no variable, so the value is written instead of an alias: ` +
    `the one of the mode's own context, which does not follow "${to}" when it changes.`;
  const RED = { r: 1, g: 0, b: 0, a: 1 };
  const GREEN = { r: 0, g: 1, b: 0, a: 1 };

  it('writes the value in its own context, through a chain of references, and says that it does not follow', async () => {
    createFigmaMock().install();
    // `glow` can be written in light alone; `ring` is one value in the base collection, and `halo` refers to `ring`.
    const resolver = themed({ glow: srgb(1, 0, 0) }, { glow: REFUSED }, { halo: color('{ring}'), ring: color('{glow}') });

    const operations = await sync(resolver);

    assert.deepEqual(valuesOf(operations, 'Demo.glow'), []);
    assert.deepEqual(valuesOf(operations, 'Demo.ring'), [['default', RED]]);
    assert.deepEqual(warningsOf(operations, 'Demo.ring'), [
      `${said('Demo.ring', 'Demo.glow')} Its value cannot be computed in theme=dark.`,
    ]);
    assert.deepEqual(valuesOf(operations, 'Demo.halo'), [['default', { type: 'VARIABLE_ALIAS', id: '$var:Demo/ring' }]]);
    assert.deepEqual(writes(await plan(resolver)), [], 'and the next plan has nothing to write');
  });

  it('skips a token whose own value goes with it, and what refers to that one takes the value too', async () => {
    createFigmaMock().install();
    // In dark, `ring` could only be the value `glow` is refused: it is skipped as well, and `halo` cannot alias it.
    const resolver = themed(
      { glow: srgb(1, 0, 0), ring: color('{glow}'), halo: color('{ring}') },
      { glow: REFUSED, ring: color('{glow}'), halo: srgb(0, 1, 0) },
    );

    const operations = await sync(resolver);

    assert.deepEqual(
      operations.flatMap((op) => (op.kind === 'SKIP' ? [[op.path, op.cause]] : [])),
      [
        ['Demo.glow', 'cannot-write'],
        ['Demo.ring', 'cannot-write'],
      ],
    );
    assert.deepEqual(valuesOf(operations, 'Demo.halo'), [
      ['light', RED],
      ['dark', GREEN],
    ]);
    assert.deepEqual(warningsOf(operations, 'Demo.halo'), [said('Demo.halo', 'Demo.ring')]);
    assert.deepEqual(writes(await plan(resolver)), []);
  });

  it('keeps the alias to a variable an earlier sync made', async () => {
    createFigmaMock().install();
    const ring = { ring: color('{glow}') };
    await sync(themed({ glow: srgb(1, 0, 0) }, { glow: srgb(0, 1, 0) }, ring));

    const operations = await sync(themed({ glow: srgb(1, 0, 0) }, { glow: REFUSED }, ring));

    assert.deepEqual(writes(operations), []);
    assert.deepEqual(warningsOf(operations, 'Demo.ring'), []);
  });

  it('keeps the aliases of two tokens that refer to each other in different contexts', async () => {
    createFigmaMock().install();
    const operations = await sync(themed({ a: color('{b}'), b: srgb(1, 0, 0) }, { a: srgb(0, 1, 0), b: color('{a}') }));
    assert.deepEqual(
      warningsOf(operations, 'Demo.a')
        .concat(warningsOf(operations, 'Demo.b'))
        .filter((message) => /skipped/.test(message)),
      [],
    );
  });
});

describe('a component file binding the computed shadow', () => {
  useFigmaMock();
  beforeEach(() => setState({ resolver: new Resolver(DOCUMENT) }));
  afterEach(() => resetState());

  it('binds the effect style the shadow becomes, through a reference, in a document holding a value the core refuses', async () => {
    const mock = createFigmaMock().withStyle('EFFECT', 'shadow/raised', {}).install();
    const [style] = await (
      globalThis as unknown as { figma: { getLocalEffectStylesAsync(): Promise<Array<{ id: string }>> } }
    ).figma.getLocalEffectStylesAsync();
    const file = readComponentFile(
      'component Card\nFRAME Card layoutMode=VERTICAL {\n    FRAME Box layoutMode=NONE effectStyle="{elevation.card}"\n}\n',
    );
    assert.deepEqual(
      file.problems.filter((problem) => problem.severity === 'error'),
      [],
    );
    const desired = JSON.parse(JSON.stringify({ component: file.component, members: file.members })) as Desired;
    const report = await run(desired);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.equal(byAddress(mock.node(report.setId!) as any).get('Box')!.effectStyleId, style.id);
  });
});

describe('a value computed from a token that a context changes', () => {
  useFigmaMock();

  const color = (value: unknown) => ({ $type: 'color', $value: value });
  const px = (value: number) => ({ $type: 'dimension', $value: { value, unit: 'px' } });
  const gray = (level: number) => ({ colorSpace: 'srgb', components: [level, level, level] });

  const document = {
    version: '2025-11-01',
    name: 'Demo',
    sets: {
      base: {
        sources: [
          {
            bg: {
              base: color(gray(1)),
              rim: color(gray(0.5)),
              mixed: color('color-mix(in srgb, {bg.base} 80%, black)'),
              // Through a computed token, through an alias, and as the member of a colour.
              deep: color('color-mix(in srgb, {bg.mixed} 50%, black)'),
              same: color('{bg.mixed}'),
              after: color('color-mix(in srgb, {bg.same} 50%, black)'),
              veil: color({ ...gray(0), alpha: '{fade}' }),
              // Written again by `night`, and computed from a token `night` gives the value it has already.
              own: color('color-mix(in srgb, {bg.base} 60%, black)'),
              still: color('color-mix(in srgb, {bg.rim} 60%, black)'),
            },
            fade: { $type: 'number', $value: 0.5 },
            gap: { a: px(4), b: { $type: 'dimension', $value: 'calc({gap.a} * 2)' } },
            both: { $type: 'dimension', $value: 'calc({gap.a} + {edge})' },
            edge: px(1),
            lift: { $type: 'shadow', $value: shadowOf('color-mix(in srgb, {bg.base} 5%, transparent)') },
          },
        ],
      },
    },
    modifiers: {
      theme: {
        default: 'light',
        contexts: {
          light: [],
          night: [
            {
              bg: { base: color(gray(0)), rim: color(gray(0.5)), own: color('color-mix(in srgb, {bg.base} 90%, white)') },
              fade: { $type: 'number', $value: 0.9 },
              edge: px(2),
            },
          ],
          dusk: [{ bg: { base: color(gray(0.3)) } }],
        },
      },
      density: { default: 'roomy', contexts: { roomy: [], tight: [{ gap: { a: px(2) } }] } },
    },
    resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/theme' }, { $ref: '#/modifiers/density' }],
  };

  const warnings = async (changed: Record<string, unknown> = {}): Promise<string[]> => {
    createFigmaMock().install();
    const resolver = new Resolver({ ...document, ...changed } as unknown as ResolverDocument);
    const { operations } = await new VariableSyncEngine().buildPlan(resolver, 'Demo', defaultTokenTypeMap);
    return operations.flatMap((op) => (op.kind === 'WARNING' && op.message.includes('computed from') ? [op.message] : []));
  };

  const theme = ['light', 'night', 'dusk'];
  const planOf = async (tokens: object = document, options = {}) =>
    (await new VariableSyncEngine().buildPlan(new Resolver(tokens as unknown as ResolverDocument), 'Demo', defaultTokenTypeMap, options))
      .operations;
  const write = async (operations: Operation[]) => {
    const summary = await runOperations(operations, { onProgress: () => {} });
    assert.equal(summary.failed, 0, JSON.stringify(summary.results.filter((result) => result.status === 'failed')));
  };
  const writes = (operations: Operation[]) => operations.filter((op) => 'variableId' in op || op.kind.startsWith('CREATE_'));
  /** What a variable holds in each mode, to four decimals: the red channel of a colour, which is gray here, or the number. */
  const held = (mock: FigmaMockHandle, collection: string, name: string, modes: string[]) =>
    modes.map((mode) => {
      const value = mock.valueFor(collection, name, mode) as number | { r: number };
      return Number((typeof value === 'number' ? value : value.r).toFixed(4));
    });

  it('lives in the collection of the one modifier that changes it, with the value of each of its contexts', async () => {
    const mock = createFigmaMock().install();
    await write(await planOf());

    assert.deepEqual(held(mock, 'theme', 'bg/mixed', theme), [0.8, 0, 0.24]);
    assert.deepEqual(held(mock, 'theme', 'bg/deep', theme), [0.4, 0, 0.12]);
    assert.deepEqual(held(mock, 'theme', 'bg/after', theme), [0.4, 0, 0.12]);
    assert.deepEqual(held(mock, 'density', 'gap/b', ['roomy', 'tight']), [8, 4]);
    assert.deepEqual(
      theme.map((mode) => Number((mock.valueFor('theme', 'bg/veil', mode) as { a: number }).a.toFixed(4))),
      [0.5, 0.9, 0.5],
      'a member that is computed',
    );
    // An alias to it needs no mode of its own, and a value no context changes stays in the base.
    assert.equal((mock.valueFor('Demo', 'bg/same', 'default') as { id: string }).id, mock.variable('theme', 'bg/mixed')!.id);
    assert.deepEqual(held(mock, 'Demo', 'bg/still', ['default']), [0.3]);
    assert.equal(mock.variable('theme', 'bg/mixed')!.codeSyntax.WEB, 'var(--bg-mixed)');

    assert.deepEqual(writes(await planOf()), [], 'and the next plan has nothing to write');
  });

  it('is a warning where two modifiers change it, which names the tokens it is computed from and the way out', async () => {
    assert.deepEqual(await warnings(), [
      '"Demo.both" is computed from "Demo.edge", which has another value in theme=night, and from "Demo.gap.a", which has another value in ' +
        'density=tight. The variable keeps the value computed at the defaults there; to give it its own, write "both" again in the tokens of ' +
        'each such context.',
    ]);
  });

  it('is a warning with no way out where a second modifier changes it only beside a context of the first', async () => {
    // Tight points `u` at `v`, which only night moves: alone, tight changes nothing.
    const found = await warnings({
      sets: { base: { sources: [{ u: px(1), v: px(1), pad: { $type: 'dimension', $value: 'calc({u} * 2 + {w})' }, w: px(3) }] } },
      modifiers: {
        theme: { default: 'light', contexts: { light: [], night: [{ v: px(5), w: px(4) }] } },
        density: { default: 'roomy', contexts: { roomy: [], tight: [{ u: { $type: 'dimension', $value: '{v}' } }] } },
      },
    });
    assert.deepEqual(found, [
      '"Demo.pad" is computed from "Demo.u", which has another value in theme=night with density=tight. ' +
        'The variable keeps the value computed at the defaults there.',
    ]);
  });

  it('has no mode for a context Figma does not get, and asks nothing of it', async () => {
    const include = ['light', 'dusk'];
    const only = { ...document.modifiers.theme, $extensions: { 'com.toghen': { figma: { include } } } };
    const mock = createFigmaMock().install();
    await write(await planOf({ ...document, modifiers: { ...document.modifiers, theme: only } }));
    assert.deepEqual(held(mock, 'theme', 'bg/mixed', include), [0.8, 0.24]);
    // Night alone would change it, and Figma has no night.
    assert.equal((mock.valueFor('Demo', 'bg/veil', 'default') as { a: number }).a, 0.5);
    assert.equal(mock.variable('theme', 'bg/veil'), undefined);
  });

  it('is skipped whole, naming the context, where the core refuses to compute it in one', async () => {
    const mock = createFigmaMock().install();
    const night = [{ ink: color('currentColor') }];
    const operations = await planOf({
      ...document,
      sets: { base: { sources: [{ ink: color(gray(0)), haze: color('color-mix(in srgb, {ink} 40%, white)') }] } },
      modifiers: { ...document.modifiers, theme: { default: 'light', contexts: { light: [], night } } },
    });
    const rows = operations.flatMap((op) => (op.kind === 'SKIP' && op.path === 'Demo.haze' ? [op.reason] : []));
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.match(rows[0], /^"Demo\.haze" cannot be written in theme \/ night: .*currentColor has no value/);
    await write(operations);
    assert.equal(mock.variable('theme', 'haze'), undefined);
  });

  it("names a group's own token once, where two modifiers write it and one value is refused", async () => {
    createFigmaMock().install();
    const fill = (value: string) => ({ brand: { $root: { $type: 'color', $value: value } } });
    const operations = await planOf({
      version: '2025.10',
      name: 'Demo',
      sets: { base: { sources: [{ ink: color(gray(0)) }, fill('#fff')] } },
      modifiers: {
        theme: { default: 'light', contexts: { light: [], night: [fill('color-mix(in srgb, currentColor 40%, {ink})')] } },
        tone: { default: 'quiet', contexts: { quiet: [], loud: [fill('#f00')] } },
      },
      resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/theme' }, { $ref: '#/modifiers/tone' }],
    });
    const rows = operations.flatMap((op) => (op.kind === 'SKIP' ? [op.reason] : []));
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.match(rows[0], /^"Demo\.brand\.\$root" cannot be written in theme \/ night: 'color-mix\(/);
  });

  it('is a variable of its own for a part, which the axis has an alias to', async () => {
    const mock = createFigmaMock().install();
    const parts = { $extensions: { 'com.toghen': { css: { parts: { interaction: { hover: '&:hover' } } } } } };
    const chip = { fill: color('{bg.base}'), hover: { fill: color('color-mix(in srgb, {ui.chip.fill} 50%, black)') } };
    const [base] = document.sets.base.sources;
    await write(await planOf({ ...document, sets: { base: { sources: [{ ...base, ui: { ...parts, chip } }] } } }));
    assert.deepEqual(held(mock, 'theme', 'ui/chip/hover/fill', theme), [0.5, 0, 0.15]);
    const hover = mock.valueFor('interaction', 'ui/chip/fill', 'hover') as { id: string };
    assert.equal(hover.id, mock.variable('theme', 'ui/chip/hover/fill')!.id);
  });

  it('moves once in a file an earlier version built, as a breaking step, and then there is nothing to do', async () => {
    const mock = createFigmaMock().install();
    // With no contexts that change anything, each is written to the base, as 0.2.1 wrote it.
    const flat = Object.fromEntries(
      Object.entries(document.modifiers).map(([name, { contexts, ...rest }]) => [
        name,
        { ...rest, contexts: Object.fromEntries(Object.keys(contexts).map((context) => [context, []])) },
      ]),
    );
    await write(await planOf({ ...document, modifiers: flat }));
    assert.ok(mock.variable('Demo', 'gap/b'));

    const operations = await planOf(document, { allowBreaking: true });
    const rows = operations.flatMap((op) => (op.kind === 'BREAKING' ? [op.message] : []));
    assert.ok(rows.includes('"gap/b" moves from "Demo" to "density"; the old variable is removed.'), rows.join('\n'));
    await write(operations);
    assert.equal(mock.variable('Demo', 'gap/b'), undefined);
    assert.deepEqual(held(mock, 'density', 'gap/b', ['roomy', 'tight']), [8, 4]);

    const next = await planOf();
    assert.deepEqual([writes(next), next.filter((op) => op.kind === 'BREAKING')], [[], []]);
  });

  it('says the contexts a chain falls through, and none of those that write the token again', async () => {
    const again = color('color-mix(in srgb, {bg.base} 10%, black)');
    const contexts = document.modifiers.theme.contexts;
    const modifiers = {
      density: { default: 'roomy', contexts: { roomy: [], tight: [{ bg: { mixed: again } }] } },
      theme: { default: 'light', contexts: { ...contexts, night: [...contexts.night, { bg: { mixed: again } }] } },
    };
    const resolutionOrder = [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/density' }, { $ref: '#/modifiers/theme' }];
    const found = await warnings({ modifiers, resolutionOrder });
    assert.match(
      found.find((message) => message.startsWith('"Demo.bg.mixed"')) ?? '',
      /^"Demo\.bg\.mixed" is computed from "Demo\.bg\.base", which has another value in theme=dusk\./,
    );
  });

  const twice = (of: string) => ({ $type: 'dimension', $value: `calc({${of}} * 2)` });
  const again = ' The variable keeps the value computed at the defaults there; to give it its own, write "pad" again in the tokens of ';
  const combined: Array<[what: string, base: object, modifiers: Record<string, Record<string, object>>, message: string]> = [
    [
      'the context gives the token a value that a later modifier covers',
      { u: px(2), pad: px(1) },
      { theme: { light: {}, night: { u: px(5), pad: px(7) } }, brand: { a: { pad: twice('u') }, b: {} } },
      '"Demo.pad" is computed from "Demo.u", which has another value in theme=night. The variable keeps the value computed at the defaults there.',
    ],
    [
      'a later modifier covers the computed value at its default',
      { u: px(2), pad: twice('u') },
      { theme: { light: {}, night: { pad: px(9) } }, brand: { a: { u: px(6), pad: px(3) }, b: { u: px(5) } } },
      '"Demo.pad" is computed from "Demo.u", which has another value in brand=b. The variable keeps the value computed at the defaults there.',
    ],
    [
      'the source has another value only beside the context that computes the token',
      { u: px(1), v: px(1), pad: px(3) },
      { theme: { light: {}, night: { v: px(5), pad: twice('u') } }, brand: { a: {}, b: { u: { $type: 'dimension', $value: '{v}' } } } },
      '"Demo.pad" is computed from "Demo.u", which has another value in theme=night with brand=b. The variable keeps the value computed at ' +
        'the defaults there.',
    ],
    [
      'one of its contexts can write the token again and another cannot',
      { u: px(2), v: px(1), pad: { $type: 'dimension', $value: 'calc({u} + {v})' } },
      { brand: { a: {}, b: { u: px(5) } }, theme: { light: {}, night: { pad: px(9) } }, size: { m: {}, l: { v: px(4) } } },
      '"Demo.pad" is computed from "Demo.u", which has another value in brand=b, and from "Demo.v", which has another value in size=l.' +
        `${again}brand=b.`,
    ],
  ];
  /** The parts of a document with these tokens and modifiers, a modifier's first context its default. */
  const madeOf = (base: object, contexts: Record<string, Record<string, object>>) => ({
    sets: { base: { sources: [base] } },
    modifiers: Object.fromEntries(
      Object.entries(contexts).map(([name, of]) => [
        name,
        {
          default: Object.keys(of)[0],
          contexts: Object.fromEntries(Object.entries(of).map(([context, tokens]) => [context, [tokens]])),
        },
      ]),
    ),
    resolutionOrder: [{ $ref: '#/sets/base' }, ...Object.keys(contexts).map((name) => ({ $ref: `#/modifiers/${name}` }))],
  });
  for (const [what, base, contexts, message] of combined)
    it(`is said where another modifier defines the token too, with the way out only where it is one: ${what}`, async () => {
      assert.deepEqual(await warnings(madeOf(base, contexts)), [message]);
    });

  const V = { $type: 'dimension', $value: '{v}' };
  const jointly = (source: string, where: string) =>
    `"Demo.pad" is computed from "Demo.${source}", which has another value in ${where}. The variable keeps the value computed at the defaults there.`;
  const together: Array<[what: string, base: object, modifiers: Record<string, Record<string, object>>, messages: string[]]> = [
    [
      'neither context changes it alone',
      { u: px(1), v: px(1), pad: twice('u') },
      { theme: { light: {}, night: { v: px(5) }, dusk: {} }, density: { roomy: {}, tight: { u: V } } },
      [jointly('u', 'theme=night with density=tight')],
    ],
    [
      'the two contexts both write the token',
      { u: px(1), pad: px(3) },
      { density: { roomy: {}, tight: { u: px(5), pad: px(9) } }, theme: { light: {}, night: { pad: twice('u') } } },
      [jointly('u', 'density=tight with theme=night')],
    ],
    [
      'the default of a later modifier covers the token, and its other context does not',
      { u: px(1), pad: px(3) },
      { density: { roomy: {}, tight: { pad: twice('u') } }, theme: { light: { pad: px(9) }, night: { u: px(5) } } },
      [jointly('u', 'theme=night')],
    ],
    [
      'it lives in the collection of a third',
      { u: px(1), v: px(1), w: px(3), pad: { $type: 'dimension', $value: 'calc({u} * 2 + {w})' } },
      { size: { m: {}, l: { w: px(4), pad: px(8) } }, theme: { light: {}, night: { v: px(5) } }, density: { roomy: {}, tight: { u: V } } },
      [jointly('u', 'theme=night with density=tight')],
    ],
    [
      'the two give the value it has already',
      { u: px(1), v: px(1), w: px(2), pad: { $type: 'dimension', $value: 'calc({u} * {n})' }, n: { $type: 'number', $value: 2 } },
      { theme: { light: {}, night: { v: px(1), w: px(7) } }, density: { roomy: {}, tight: { u: V } } },
      [],
    ],
    [
      'a later context writes the token, and Figma shows that',
      { u: px(1), v: px(1), pad: twice('u') },
      { density: { roomy: {}, tight: { u: V } }, theme: { light: {}, night: { v: px(5), pad: px(10) } } },
      [],
    ],
    [
      'the default of a later modifier covers it',
      { u: px(1), v: px(1), pad: px(1) },
      {
        density: { roomy: { pad: twice('u') }, tight: { u: V, pad: px(2) } },
        size: { m: {}, l: { u: V } },
        theme: { light: {}, night: { v: px(5) } },
        brand: { a: { pad: px(3) }, b: {} },
      },
      [],
    ],
    [
      'the context that uncovers the token writes the source too',
      { u: px(1), pad: px(3) },
      {
        density: { roomy: {}, tight: { pad: twice('u') } },
        theme: { light: {}, night: { u: px(5) } },
        size: { m: { pad: px(9) }, l: { u: px(1) } },
      },
      [],
    ],
    [
      'the defaults of two later modifiers cover it, and their other contexts do not',
      { u: px(1), pad: px(3) },
      {
        density: { roomy: { pad: twice('u') }, tight: {} },
        theme: { light: {}, night: { u: px(5) } },
        size: { m: { pad: px(9) }, l: {} },
        brand: { a: { pad: px(8) }, b: {} },
      },
      [jointly('u', 'theme=night')],
    ],
  ];
  for (const [what, base, contexts, messages] of together)
    it(`names the combination where only two contexts together change it, and nothing where the value is right: ${what}`, async () => {
      assert.deepEqual(await warnings(madeOf(base, contexts)), messages);
    });

  it('says it of a reference written as its value too', async () => {
    createFigmaMock().install();
    const text = (value: string) => ({ $type: 'string', $value: value });
    const pad = { $type: 'dimension', $value: '{u}' };
    const operations = await planOf({
      ...document,
      ...madeOf(
        { u: text('8px'), v: text('8px'), pad },
        { theme: { light: {}, night: { v: text('9px') } }, density: { roomy: {}, tight: { u: text('{v}') } } },
      ),
    });
    assert.deepEqual(
      operations.flatMap((op) => (op.kind === 'WARNING' && op.path === 'Demo.pad' ? [op.message] : [])),
      [
        '"Demo.pad" refers to "Demo.u", but they become different variable types (FLOAT, STRING), so the value is written instead of an ' +
          'alias. The document gives it another value in theme=night with density=tight.',
      ],
    );
  });

  it('asks only of the modifiers the token depends on', async () => {
    const others = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [
        `m${i}`,
        Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`c${k}`, { [`other${i}`]: px(k) }])),
      ]),
    );
    const asked = mock.method(Resolver.prototype, 'valueAt');
    try {
      const found = await warnings(
        madeOf(
          { u: px(1), v: px(1), pad: twice('u'), ...Object.fromEntries(Object.keys(others).map((_, i) => [`other${i}`, px(0)])) },
          { ...others, theme: { light: {}, night: { v: px(5) } }, density: { roomy: {}, tight: { u: V } } },
        ),
      );
      assert.equal(found.length, 1);
      const pairs = new Set(
        asked.mock.calls
          .map(({ arguments: [, input] }) => Object.keys(input ?? {}))
          .flatMap((names) => (names.length > 1 ? [names.join()] : [])),
      );
      assert.deepEqual([...pairs], ['theme,density']);
    } finally {
      asked.mock.restore();
    }
  });
});
