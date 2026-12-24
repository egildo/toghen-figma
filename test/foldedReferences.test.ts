/**
 * References that end at a token Figma has no variable for: a part folded into another component's rest, which every
 * component that extends one with parts holds, and a target that can be no alias. The file is held against what lib
 * answers, in every context and every mode, and what it cannot hold is said. Synthetic tokens in the W3C structured shapes.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeColorToSRGB01, normalizeDimensionToPx, Resolver, type ResolverDocument } from '@toghen/lib';
import { EXECUTE_STYLE_SYNC } from '../main/handlers/executeStyleSync.js';
import { EXECUTE_VARIABLE_SYNC } from '../main/handlers/executeVariableSync.js';
import { LOAD_DOCUMENT } from '../main/handlers/loadDocument.js';
import { PLAN_STYLE_SYNC } from '../main/handlers/planStyleSync.js';
import { PLAN_VARIABLE_SYNC } from '../main/handlers/planVariableSync.js';
import { getState, resetState } from '../main/runtimeState.js';
import type { Operation } from '../shared/operations.js';
import { byAddress, runFile } from './components/support.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from './support/figmaMock.js';
import { oneFile } from './support/oneFile.js';

type Tokens = Record<string, unknown>;

const px = (value: number) => ({ value, unit: 'px' });
const size = (value: unknown) => ({ $type: 'dimension', $value: value });
const srgb = (...components: number[]) => ({ colorSpace: 'srgb', components });
const color = (value: unknown) => ({ $type: 'color', $value: value });
const INK = { ink: color(srgb(0, 0, 0)), blue: color(srgb(0, 0, 1)), step: size(px(4)) };
const DARK = { ink: { $value: srgb(1, 1, 1) }, blue: { $value: srgb(0.5, 0.5, 1) }, step: { $value: px(6) } };
const BUTTON = {
  bg: color('{ink}'),
  hover: { bg: color('{blue}') },
  pressed: { bg: color('{button.hover.bg}') },
  primary: { bg: color('{blue}') },
};
/** The parts of each axis, in two orders: the vocabulary's order is the modes' and the chain's. */
const AXES = { state: ['hover', 'pressed'], variant: ['primary'] };
const parts = (axes: Record<string, string[]>) =>
  Object.fromEntries(Object.entries(axes).map(([axis, keys]) => [axis, Object.fromEntries(keys.map((key) => [key, `[data-${key}]`]))]));

function documentOf(
  tokens: Tokens,
  contexts: Record<string, Record<string, Tokens>> = { theme: { light: {}, dark: DARK } },
  { axes = AXES as Record<string, string[]>, name = 'Demo' } = {},
) {
  return {
    version: '2025-11-01',
    name,
    sets: { base: { sources: [{ $extensions: { 'com.toghen': { css: { parts: parts(axes) } } }, ...INK, ...tokens }] } },
    modifiers: Object.fromEntries(
      Object.entries(contexts).map(([modifier, each]) => [
        modifier,
        { default: Object.keys(each)[0], contexts: Object.fromEntries(Object.entries(each).map(([context, held]) => [context, [held]])) },
      ]),
    ),
    resolutionOrder: [{ $ref: '#/sets/base' }, ...Object.keys(contexts).map((modifier) => ({ $ref: `#/modifiers/${modifier}` }))],
  } as unknown as ResolverDocument;
}

/** Syncs the variables, or the styles, and answers the plan it ran. */
async function sync(document: ResolverDocument, what: 'variables' | 'styles' = 'variables'): Promise<Operation[]> {
  await LOAD_DOCUMENT(oneFile(JSON.stringify(document), 'kit.resolver.json'));
  await (what === 'styles' ? PLAN_STYLE_SYNC({}) : PLAN_VARIABLE_SYNC({}));
  const plan = getState().lastPlan!;
  await (what === 'styles' ? EXECUTE_STYLE_SYNC() : EXECUTE_VARIABLE_SYNC());
  return plan;
}
const writes = (plan: Operation[]) => plan.filter((op) => !['SKIP', 'NOTE', 'WARNING'].includes(op.kind));
const warnings = (plan: Operation[]) => plan.flatMap((op) => (op.kind === 'WARNING' ? [op.message] : []));

/** What a variable shows where each collection has the mode `modes` names for it, else its first. */
function shown(mock: FigmaMockHandle, name: string, modes: Record<string, string>): unknown {
  let at = mock.variables().find((variable) => variable.name === name)!;
  for (;;) {
    const home = mock.collections().find((collection) => collection.id === at.variableCollectionId)!;
    const held = mock.valueFor(home.name, at.name, modes[home.name] ?? home.modes[0].name) as { type?: string; id?: string };
    if (held?.type !== 'VARIABLE_ALIAS') return held;
    at = mock.variables().find((variable) => variable.id === held.id)!;
  }
}

/** Every token of the file against lib, in every combination of contexts, a part in the mode it is. */
function heldAgainstLib(mock: FigmaMockHandle, document: ResolverDocument, paths: string[], axes: Record<string, string[]> = AXES): void {
  const resolver = new Resolver(structuredClone(document));
  const combinations = resolver
    .getModifiers()
    .reduce<Record<string, string>[]>(
      (all, { name, contexts }) => all.flatMap((input) => contexts.map((context) => ({ ...input, [name]: context }))),
      [{}],
    );
  for (const path of paths) {
    const modes: Record<string, string> = {};
    const kept = path.split('.').filter((segment) => {
      const axis = Object.keys(axes).find((each) => axes[each].includes(segment));
      if (axis) modes[axis] = segment;
      return axis === undefined;
    });
    for (const input of combinations) {
      const wanted = resolver.valueAt(path, input) as object;
      const plain =
        'unit' in wanted
          ? normalizeDimensionToPx(wanted as never)
          : Object.values(normalizeColorToSRGB01(wanted as never)).map((channel) => Math.fround(channel as number));
      const held = shown(mock, kept.join('/'), { ...input, ...modes });
      assert.deepEqual(typeof held === 'object' ? Object.values(held as object) : held, plain, `${path} in ${JSON.stringify(input)}`);
    }
  }
}
const every = (component: string) => ['', 'hover.', 'pressed.', 'primary.'].map((part) => `${component}.${part}bg`);

describe('a reference to a part that is folded away', () => {
  useFigmaMock();
  let mock: FigmaMockHandle;
  beforeEach(() => {
    mock = createFigmaMock().install();
    resetState();
  });

  for (const [order, axes] of Object.entries({
    'in the document’s order': AXES,
    'the other way round': { variant: ['primary'], state: ['pressed', 'hover'] },
  }))
    it(`follows the part on to the token that has a variable, through a chain of $extends (axes ${order})`, async () => {
      const document = documentOf(
        { tiny: { $extends: '{small}' }, small: { $extends: '{button}' }, button: BUTTON, link: { bg: color('{tiny.hover.bg}') } },
        undefined,
        { axes },
      );
      const plan = await sync(document);
      assert.deepEqual(warnings(plan), []);
      heldAgainstLib(mock, document, [...every('button'), ...every('small'), ...every('tiny'), 'link.bg'], axes);
      assert.deepEqual(mock.valueFor('Demo', 'link/bg', 'default'), { type: 'VARIABLE_ALIAS', id: mock.variable('theme', 'blue')!.id });
      assert.deepEqual(writes(await sync(document)), []);
    });

  it('takes the value of a part that is one, and falls back to the rest where the way ends at it', async () => {
    const document = documentOf({
      button: { bg: color('{chip.hover.bg}'), hover: { bg: color('{chip.pressed.bg}') }, pressed: { bg: color('{blue}') } },
      chip: { bg: color(srgb(1, 0, 0)), hover: { bg: color(srgb(0, 1, 0)) }, pressed: { bg: color('{button.bg}') } },
    });
    const plan = await sync(document);
    assert.deepEqual(warnings(plan), []);
    heldAgainstLib(mock, document, ['button.bg', 'button.hover.bg', 'button.pressed.bg', 'chip.bg', 'chip.hover.bg', 'chip.pressed.bg']);
  });

  it('holds the rest it ends at alone, where the mode shows a part of that rest', async () => {
    const document = documentOf({
      button: BUTTON,
      chip: { bg: color('{button.bg}'), hover: { bg: color('{chip.bg}') }, pressed: { bg: color('{button.bg}') } },
      room: { bg: color(srgb(0, 1, 1)), hover: { bg: color('{chip.pressed.bg}') } },
      tab: { bg: color('{tab.hover.bg}'), hover: { bg: color('{blue}') } },
    });
    const plan = await sync(document);
    assert.deepEqual(warnings(plan), []);
    heldAgainstLib(mock, document, ['chip.bg', 'chip.hover.bg', 'chip.pressed.bg', 'room.bg', 'room.hover.bg', 'tab.bg', 'tab.hover.bg']);
    assert.deepEqual(writes(await sync(document)), []);
  });

  it('is followed in each context that writes it', async () => {
    const document = documentOf(
      { button: BUTTON, link: { bg: color('{ink}') } },
      {
        theme: { light: {}, dark: { ...DARK, link: { bg: { $value: '{button.hover.bg}' } } } },
        density: { regular: {}, compact: { blue: { $value: srgb(0, 0.25, 1) } } },
      },
    );
    assert.deepEqual(warnings(await sync(document)), []);
    heldAgainstLib(mock, document, ['link.bg', ...every('button')]);
  });

  it('is written as a value, and said to be wrong where it is, when two modifiers change what the part computes', async () => {
    const document = documentOf(
      {
        room: size(px(1)),
        button: { gap: size(px(2)), hover: { gap: size('calc({step} + {room})') } },
        link: { gap: size('{button.hover.gap}') },
      },
      { theme: { light: {}, dark: DARK }, density: { regular: {}, compact: { room: { $value: px(3) } } } },
    );
    const plan = await sync(document);
    assert.equal(shown(mock, 'link/gap', {}), 5);
    assert.deepEqual(
      warnings(plan).filter((message) => message.startsWith('"Demo.link.gap"')),
      [
        '"Demo.link.gap" refers to "Demo.button.hover.gap", which does not become a variable, so the value is written instead of an alias. ' +
          'The document gives it another value in theme=dark, density=compact.',
      ],
    );
    assert.deepEqual(writes(await sync(document)), []);
  });

  it('repairs, in one run and with no hand edit seen, what an earlier version wrote as the default’s value', async () => {
    const tokens = (bg: unknown) => documentOf({ button: BUTTON, small: { bg: color('{button.bg}'), hover: { bg } } });
    await sync(tokens(color(srgb(0, 0, 1))));
    const fixed = tokens(color('{button.hover.bg}'));
    const plan = await sync(fixed);
    assert.deepEqual(
      writes(plan).map((op) => op.kind),
      ['SET_VARIABLE_VALUE'],
    );
    assert.deepEqual(warnings(plan), []);
    heldAgainstLib(mock, fixed, ['small.bg', 'small.hover.bg']);
    assert.deepEqual(writes(await sync(fixed)), []);
  });

  it('is what a shadow’s colour binds, in its style and on a layer', async () => {
    const glow = { color: '{button.hover.bg}', offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0) };
    const document = documentOf({ button: BUTTON, glow: { $type: 'shadow', $value: glow } });
    await sync(document);
    const blue = mock.variable('theme', 'blue')!.id;
    const plan = await sync(document, 'styles');
    assert.deepEqual(
      plan.flatMap((op) => (op.kind === 'CREATE_STYLE' ? [op.bindings] : [])),
      [[{ field: 'color', variableId: blue, index: 0 }]],
    );
    const report = await runFile(mock, 'component Thing\nFRAME Root layoutMode=VERTICAL {\n    effects "{glow}"\n}\n');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const layer = byAddress((mock.node(report.setId!) as any).children[0]).get('Root')!;
    assert.equal(layer.effects[0].boundVariables.color.id, blue);
  });
});

describe('a reference that cannot be an alias', () => {
  useFigmaMock();
  let mock: FigmaMockHandle;
  beforeEach(() => {
    mock = createFigmaMock().install();
    resetState();
  });
  const said =
    '"Demo.btn.pad" refers to "Demo.pads", but they become different variable types (FLOAT, STRING), so the value is written instead of an alias.';
  const padded = (contexts: Record<string, string>) =>
    documentOf(
      { pads: { $type: 'string', $value: '8px' }, btn: { pad: size('{pads}') } },
      { theme: { light: {}, ...Object.fromEntries(Object.entries(contexts).map(([name, $value]) => [name, { pads: { $value } }])) } },
    );

  it('says in which contexts the document gives another value, and in which none can be computed', async () => {
    const plan = await sync(padded({ dim: '9px', dark: '8px 12px', night: '8px' }));
    assert.equal(shown(mock, 'btn/pad', {}), 8);
    assert.deepEqual(warnings(plan), [
      `${said} The document gives it another value in theme=dim. Its value cannot be computed in theme=dark.`,
    ]);
  });

  it('says no more than before where the value is right in every context', async () => {
    assert.deepEqual(warnings(await sync(padded({ dark: '8px' }))), [said]);
  });

  it('does not count a context with a value of its own, nor its own collection’s modes', async () => {
    const document = documentOf(
      { pads: { $type: 'string', $value: '8px' }, btn: { pad: size('{pads}') } },
      { theme: { light: {}, dark: { pads: { $value: '9px' }, btn: { pad: { $value: '{pads}' } } } } },
    );
    assert.deepEqual(warnings(await sync(document)), [said]);
    assert.deepEqual([shown(mock, 'btn/pad', { theme: 'light' }), shown(mock, 'btn/pad', { theme: 'dark' })], [8, 9]);
  });

  it('is skipped with the document’s names, where its value cannot be computed at the defaults', async () => {
    const plan = await sync(
      documentOf({ pads: { $type: 'string', $value: '8px 12px' }, btn: { pad: size('{pads}') } }, undefined, { name: 'Kit 2.0' }),
    );
    const [skip] = plan.flatMap((op) => (op.kind === 'SKIP' && op.path === 'Kit 2-0.btn.pad' ? [op.reason] : []));
    assert.match(skip, /^"Kit 2-0\.btn\.pad" cannot be written in Kit 2\.0 \/ default: '8px 12px' cannot be computed: it is a list/);
    assert.doesNotMatch(skip, /resolved|mode "/);
  });
});

describe('a style given by a whole reference', () => {
  useFigmaMock();
  const font = (more: Tokens = {}) => ({
    $type: 'typography',
    $value: { fontFamily: 'Inter', fontSize: '{step}', fontWeight: 400, lineHeight: 1.5, ...more },
  });
  const glow = { $type: 'shadow', $value: { color: '{ink}', offsetX: px(0), offsetY: px(1), blur: '{step}', spread: px(0) } };

  it('gets the bindings of the token that holds the members, inherited, through a chain and by hand', async () => {
    resetState();
    const mock = createFigmaMock()
      .withFonts([{ family: 'Inter', style: 'Regular' }])
      .install();
    const document = documentOf({
      btn: { font: font({ letterSpacing: '{step}' }), glow },
      sm: { $extends: '{btn}' },
      xs: { $extends: '{sm}' },
      own: { font: { $type: 'typography', $value: '{xs.font}' } },
    });
    await sync(document);
    const plan = await sync(document, 'styles');
    const step = mock.variable('theme', 'step')!.id;
    const ink = mock.variable('theme', 'ink')!.id;
    const bound = Object.fromEntries(plan.flatMap((op) => (op.kind === 'CREATE_STYLE' ? [[op.name, op.bindings]] : [])));
    const text = [
      { field: 'fontSize', variableId: step },
      { field: 'letterSpacing', variableId: step },
    ];
    const effect = [
      { field: 'color', variableId: ink, index: 0 },
      { field: 'radius', variableId: step, index: 0 },
    ];
    assert.deepEqual(bound, {
      'btn/font': text,
      'btn/glow': effect,
      'sm/font': text,
      'sm/glow': effect,
      'xs/font': text,
      'xs/glow': effect,
      'own/font': text,
    });
    assert.deepEqual(writes(await sync(document, 'styles')), []);
  });

  it('keeps the warning that styles have no modes, where a context changes the source itself', async () => {
    resetState();
    createFigmaMock()
      .withFonts([{ family: 'Inter', style: 'Regular' }])
      .install();
    const document = documentOf(
      { btn: { font: font() }, sm: { $extends: '{btn}' } },
      { theme: { light: {}, dark: { btn: { font: { $value: font({ fontSize: px(20) }).$value } } } } },
    );
    await sync(document);
    assert.match(warnings(await sync(document, 'styles'))[0], /^Figma styles have no modes, .* Values in dark are not represented/);
  });
});
