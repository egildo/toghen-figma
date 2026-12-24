import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installFigma } from './support/partialApi.js';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { StyleSyncEngine } from '../main/engines/styleSyncEngine.js';
import { defaultTokenTypeMap } from '../shared/tokenTypeMap.js';
import type { Operation } from '../shared/operations.js';
import { runOperations } from '../main/engines/batchRunner.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from './support/figmaMock.js';
import { stampAs, stampOf } from './support/stamps.js';
import { setStamp } from '../main/components/stamp.js';

function createResolver(headingSize = 16): Resolver {
  const doc: ResolverDocument = {
    version: '2025-11-01',
    name: 'Demo',
    sets: {
      base: {
        sources: [
          {
            color: {
              primary: { $type: 'color', $value: '#0055cc' },
            },
            text: {
              heading: {
                $type: 'typography',
                $value: {
                  fontFamily: 'Inter',
                  fontSize: { value: headingSize, unit: 'px' },
                  fontWeight: 600,
                  lineHeight: { value: 24, unit: 'px' },
                  fontStyle: 'Regular',
                },
              },
            },
            effects: {
              card: {
                $type: 'shadow',
                $value: {
                  color: '#00000066',
                  offsetX: '0px',
                  offsetY: '2px',
                  blur: '8px',
                },
              },
            },
            gradients: {
              hero: {
                $type: 'gradient',
                $value: {
                  type: 'linear',
                  angle: '90deg',
                  stops: [
                    { color: '#ff0000', position: 0 },
                    { color: '#0000ff', position: 1 },
                  ],
                },
              },
            },
          },
        ],
      },
    },
    resolutionOrder: [{ $ref: '#/sets/base' }],
  };

  return new Resolver(doc);
}

/**
 * A document whose modifier declares `dark` before `light` but defaults to
 * `light` — the shape that separates "first permutation" from "default mode".
 */
function createThemedResolver(): Resolver {
  const gradient = (color: string) => ({
    $type: 'gradient' as const,
    $value: {
      type: 'linear' as const,
      angle: '90deg',
      stops: [
        { color, position: 0 },
        { color: '#000000', position: 1 },
      ],
    },
  });

  return new Resolver({
    version: '2025-11-01',
    name: 'Demo',
    sets: {
      dark: { sources: [{ gradients: { hero: gradient('#111111') } }] },
      light: { sources: [{ gradients: { hero: gradient('#eeeeee') } }] },
    },
    modifiers: {
      theme: {
        // Declaration order deliberately puts the non-default first.
        contexts: { dark: [{ $ref: '#/sets/dark' }], light: [{ $ref: '#/sets/light' }] },
        default: 'light',
      },
    },
    resolutionOrder: [{ $ref: '#/modifiers/theme' }],
  });
}

function setupFigmaMock(params?: {
  textStyles?: Array<{ id: string; name: string }>;
  effectStyles?: Array<{ id: string; name: string }>;
  paintStyles?: Array<{ id: string; name: string }>;
}): void {
  installFigma({
    getLocalTextStyles: () => params?.textStyles ?? [],
    getLocalEffectStyles: () => params?.effectStyles ?? [],
    getLocalPaintStyles: () => params?.paintStyles ?? [],
    getLocalTextStylesAsync: async () => params?.textStyles ?? [],
    getLocalEffectStylesAsync: async () => params?.effectStyles ?? [],
    getLocalPaintStylesAsync: async () => params?.paintStyles ?? [],
    listAvailableFontsAsync: async () => [{ fontName: { family: 'Inter', style: 'Regular' } }],
    // A member that refers to a token is looked up among the file's variables.
    variables: {
      getLocalVariableCollectionsAsync: async () => [],
      getLocalVariablesAsync: async () => [],
    },
  });
}

describe('StyleSyncEngine', () => {
  beforeEach(() => {
    setupFigmaMock();
  });

  it('builds create-style operations for style-routed token types', async () => {
    const resolver = createResolver();
    const engine = new StyleSyncEngine();

    const { operations } = await engine.buildPlan(resolver, defaultTokenTypeMap);

    assert.ok(operations.some((op) => op.kind === 'CREATE_STYLE' && op.styleType === 'TEXT'));
    assert.ok(operations.some((op) => op.kind === 'CREATE_STYLE' && op.styleType === 'EFFECT'));
    assert.ok(operations.some((op) => op.kind === 'CREATE_STYLE' && op.styleType === 'PAINT'));
    // A variable's token is the variable plan's, and has no row here (ruling 11b).
    assert.ok(!operations.some((op) => 'path' in op && op.path === 'Demo.color.primary'));
  });

  it('carries the token path on every style operation', async () => {
    const { operations } = await new StyleSyncEngine().buildPlan(createResolver(), defaultTokenTypeMap);

    const creates = operations.filter((op) => op.kind === 'CREATE_STYLE');
    assert.ok(creates.length > 0);
    for (const op of creates) {
      assert.ok(op.kind === 'CREATE_STYLE' && op.tokenPath.startsWith('Demo.'));
    }
  });

  it('builds styles from the default mode, not the first-declared one', async () => {
    // Regression: the engine used getPermutations()[0], which follows
    // declaration order and ignores `default`, so every style in a document
    // declaring dark before light was silently built from the dark theme.
    const { operations } = await new StyleSyncEngine().buildPlan(createThemedResolver(), defaultTokenTypeMap);

    const paint = operations.find((op) => op.kind === 'CREATE_STYLE' && op.styleType === 'PAINT');
    assert.ok(paint && paint.kind === 'CREATE_STYLE', 'a paint style should be planned');

    const props = paint.props as { paints: Array<{ gradientStops: Array<{ color: RGBA }> }> };
    const first = props.paints[0].gradientStops[0];
    assert.ok(first.color.r > 0.5, `expected the light stop, got r=${first.color.r}`);
  });

  it('names the default mode and the modes it cannot represent', async () => {
    const { operations } = await new StyleSyncEngine().buildPlan(createThemedResolver(), defaultTokenTypeMap);

    const warning = operations.find((op) => op.kind === 'WARNING');
    assert.ok(warning && warning.kind === 'WARNING');
    assert.match(warning.message, /default mode "light"/);
    assert.match(warning.message, /dark/);
  });

  it('reports a malformed style token as a warning and keeps planning', async () => {
    const doc: ResolverDocument = {
      version: '2025-11-01',
      name: 'Demo',
      sets: {
        base: {
          sources: [
            {
              text: {
                // fontSize resolves to a bare number, which is not a dimension. Lib
                // checks a value on load, so only a reference can carry this far.
                size: { $type: 'number', $value: 16 },
                broken: {
                  $type: 'typography',
                  $value: { fontFamily: 'Inter', fontSize: '{text.size}', fontWeight: 400, lineHeight: 1.5 },
                },
                fine: {
                  $type: 'typography',
                  $value: {
                    fontFamily: 'Inter',
                    fontSize: { value: 16, unit: 'px' },
                    fontWeight: 400,
                    lineHeight: 1.5,
                  },
                },
              },
            },
          ],
        },
      },
      resolutionOrder: [{ $ref: '#/sets/base' }],
    };

    const { operations } = await new StyleSyncEngine().buildPlan(new Resolver(doc), defaultTokenTypeMap);

    const skip = operations.find((op) => op.kind === 'SKIP' && op.path === 'Demo.text.broken');
    assert.ok(skip && skip.kind === 'SKIP', 'the broken token should be a skip');
    assert.equal(skip.cause, 'cannot-build');
    assert.match(skip.reason, /^"Demo\.text\.broken" cannot be built in default: /);
    assert.ok(
      operations.some((op) => op.kind === 'CREATE_STYLE' && op.tokenPath === 'Demo.text.fine'),
      'the well-formed token should still be planned',
    );
  });

  it('resolves a reference nested inside a composite token value', async () => {
    // The plugin used to resolve nested references itself, taking the first
    // entry of a fontFamily array on the way. @toghen/lib now owns resolution,
    // so this checks the whole path end to end: the reference is expanded, the
    // stack survives resolution intact, and the adapter narrows it.
    setupFigmaMock();

    const resolver = new Resolver({
      version: '2025-11-01',
      name: 'Demo',
      sets: {
        base: {
          sources: [
            {
              font: {
                family: {
                  sans: { $type: 'fontFamily', $value: ['Inter', 'system-ui', 'sans-serif'] },
                },
              },
              text: {
                body: {
                  $type: 'typography',
                  $value: {
                    fontFamily: '{font.family.sans}',
                    fontSize: { value: 16, unit: 'px' },
                    fontWeight: 400,
                    lineHeight: { value: 24, unit: 'px' },
                    fontStyle: 'Regular',
                  },
                },
              },
            },
          ],
        },
      },
      resolutionOrder: [{ $ref: '#/sets/base' }],
    });

    const { operations } = await new StyleSyncEngine().buildPlan(resolver, defaultTokenTypeMap);

    const textOp = operations.find((op) => op.kind === 'CREATE_STYLE' && op.styleType === 'TEXT');
    assert.ok(textOp && textOp.kind === 'CREATE_STYLE', 'a text style should be planned');
    assert.equal((textOp.props as { fontFamily: string }).fontFamily, 'Inter');
  });
});

describe('StyleSyncEngine — the stamp on a style', () => {
  useFigmaMock();

  const HEADING = 'Demo.text.heading';
  const plan = (overwriteDrift = false) =>
    new StyleSyncEngine().buildPlan(createResolver(), defaultTokenTypeMap, undefined, { overwriteDrift });
  const forHeading = (operations: Operation[]) =>
    operations.filter((op) => ('tokenPath' in op && op.tokenPath === HEADING) || ('path' in op && op.path === HEADING));

  /** A file the style sync has run in once. */
  async function synced(): Promise<FigmaMockHandle> {
    const mock = createFigmaMock().install();
    await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
    const summary = await runOperations((await plan()).operations, { onProgress: () => {} });
    assert.equal(summary.failed, 0);
    return mock;
  }
  const heading = (mock: FigmaMockHandle) => mock.styles('TEXT').find((style) => style.name === 'text/heading')!;

  it('stamps each style it writes, and skips it next time as unchanged', async () => {
    const mock = await synced();

    assert.deepEqual(stampOf(heading(mock))?.is, { token: HEADING });
    assert.ok(stampOf(heading(mock))?.receipt.fontSize, 'a receipt of what Figma reports, field by field');
    const again = forHeading((await plan()).operations);
    assert.deepEqual(
      again.map((op) => op.kind === 'SKIP' && op.reason),
      ['unchanged'],
    );
  });

  it('gives a style renamed in Figma its name back, before anything else, and says so on that step', async () => {
    const mock = await synced();
    const style = heading(mock);
    style.name = 'Headings/Main';

    const { operations } = await plan();
    assert.deepEqual(operations[0], {
      kind: 'RENAME_STYLE',
      styleId: style.id,
      name: 'text/heading',
      path: HEADING,
      message: 'The style of "Demo.text.heading" was renamed "Headings/Main" in Figma; it is named "text/heading" again.',
    });
    assert.deepEqual(
      forHeading(operations).map((op) => (op.kind === 'SKIP' ? op.reason : op.kind)),
      ['RENAME_STYLE', 'unchanged'],
      'one row for the rename, and its fields are still what was written',
    );
    assert.equal(new StyleSyncEngine().summarizePlan(operations).renames, 1);

    assert.equal((await runOperations(operations, { onProgress: () => {} })).failed, 0);
    assert.equal(style.name, 'text/heading');
    assert.deepEqual(
      forHeading((await plan()).operations).map((op) => op.kind === 'SKIP' && op.reason),
      ['unchanged'],
      'and the next run is quiet',
    );
  });

  it('gives a style renamed and edited in Figma its name back, and keeps the edit', async () => {
    const mock = await synced();
    const style = heading(mock);
    style.name = 'Headings/Main';
    style.fontSize = 40;

    const { operations } = await plan();
    assert.deepEqual(
      forHeading(operations).map((op) => (op.kind === 'SKIP' ? op.reason : op.kind)),
      ['RENAME_STYLE', 'drifted'],
    );
    await runOperations(operations, { onProgress: () => {} });
    assert.deepEqual([style.name, style.fontSize], ['text/heading', 40]);
  });

  it('reports a style edited in Figma as drifted, and writes over it only with --overwrite-drift', async () => {
    const mock = await synced();
    heading(mock).fontSize = 40;

    const kept = forHeading((await plan()).operations);
    assert.equal(kept.length, 1);
    assert.ok(kept[0].kind === 'SKIP' && kept[0].reason === 'drifted');
    assert.match(kept[0].kind === 'SKIP' ? (kept[0].message ?? '') : '', /\(fontSize\).*--overwrite-drift/);
    assert.equal(new StyleSyncEngine().summarizePlan((await plan()).operations).drifted, 1);

    const taken = forHeading((await plan(true)).operations);
    assert.deepEqual(
      taken.map((op) => op.kind),
      ['UPDATE_STYLE'],
    );
  });

  it('writes a style the document moved, though nobody touched it in Figma', async () => {
    await synced();
    const { operations } = await new StyleSyncEngine().buildPlan(createResolver(20), defaultTokenTypeMap);

    assert.deepEqual(
      forHeading(operations).map((op) => op.kind),
      ['UPDATE_STYLE'],
    );
  });

  it('never trusts the receipt of a style it adopts by name: it writes it, and stamps it for this token', async () => {
    // The defect the root record had: a style found by name was skipped on a hash recorded for another style.
    const mock = await synced();
    const style = heading(mock);
    // The style holds exactly what the document asks, with a receipt that matches, but its stamp is another token's.
    setStamp(style as unknown as BaseStyle, { ...stampOf(style)!, is: { token: 'Demo.text.other' } });

    const operations = forHeading((await plan()).operations);
    assert.deepEqual(
      operations.map((op) => op.kind === 'UPDATE_STYLE' && op.styleId),
      [style.id],
      'adopted, so written whole',
    );

    await runOperations(operations, { onProgress: () => {} });
    assert.deepEqual(stampOf(style)?.is, { token: HEADING });
  });

  it('writes a style it adopts by name with no stamp at all, though it agrees', async () => {
    const mock = await synced();
    const style = heading(mock);
    style.setSharedPluginData('toghen', 'stamp', '');

    assert.deepEqual(
      forHeading((await plan()).operations).map((op) => op.kind),
      ['UPDATE_STYLE'],
    );
  });
});

describe('StyleSyncEngine — a name another token’s style or variable holds', () => {
  useFigmaMock();

  const px = (value: number) => ({ value, unit: 'px' });
  const shadow = (blur: unknown) => ({
    $type: 'shadow',
    $value: { color: { colorSpace: 'srgb', components: [0, 0, 0] }, offsetX: px(0), offsetY: px(1), blur, spread: px(0) },
  });
  const documentOf = (tokens: Record<string, unknown>) =>
    new Resolver({
      version: '2025-11-01',
      name: 'Demo',
      sets: { base: { sources: [tokens] } },
      resolutionOrder: [{ $ref: '#/sets/base' }],
    } as unknown as ResolverDocument);
  const plan = (tokens: Record<string, unknown>) => new StyleSyncEngine().buildPlan(documentOf(tokens), defaultTokenTypeMap);
  const sync = async (tokens: Record<string, unknown>) => {
    const { operations } = await plan(tokens);
    assert.equal((await runOperations(operations, { onProgress: () => {} })).failed, 0);
    return operations;
  };

  it('gives the one a person renamed its own name back, and makes the new token a style of its own', async () => {
    const low = shadow(px(2));
    const high = shadow(px(8));
    // Whichever comes first in the document.
    for (const tokens of [{ fx: { low, high } }, { fx: { high, low } }]) {
      const mock = createFigmaMock().install();
      await sync({ fx: { low } });
      const style = mock.styles('EFFECT')[0];
      style.name = 'fx/high';

      const operations = await sync(tokens);

      assert.deepEqual(
        operations.flatMap((op) => (op.kind === 'RENAME_STYLE' ? [[op.path, op.message]] : [])),
        [['Demo.fx.low', 'The style of "Demo.fx.low" was renamed "fx/high" in Figma; it is named "fx/low" again.']],
      );
      assert.equal(style.name, 'fx/low');
      assert.deepEqual(
        mock.styles('EFFECT').map((held) => [held.name, stampOf(held)?.is.token]),
        [
          ['fx/low', 'Demo.fx.low'],
          ['fx/high', 'Demo.fx.high'],
        ],
      );
      assert.deepEqual(
        (await plan(tokens)).operations.map((op) => op.kind === 'SKIP' && op.reason),
        ['unchanged', 'unchanged'],
      );
    }
  });

  it('gives two styles whose names a person exchanged their own back', async () => {
    const tokens = { fx: { low: shadow(px(2)), high: shadow(px(8)) } };
    const mock = createFigmaMock().install();
    await sync(tokens);
    const [low, high] = mock.styles('EFFECT');
    [low.name, high.name] = [high.name, low.name];

    const operations = await sync(tokens);

    assert.deepEqual(
      operations.map((op) => op.kind),
      ['RENAME_STYLE', 'RENAME_STYLE', 'SKIP', 'SKIP'],
    );
    assert.deepEqual([low.name, high.name], ['fx/low', 'fx/high']);
  });

  it('gives a style its name back though it cannot be built', async () => {
    const mock = createFigmaMock().install();
    await sync({ fx: { low: shadow(px(2)) } });
    const style = mock.styles('EFFECT')[0];
    style.name = 'Lows';

    const { $type, $value } = shadow(px(2));
    const operations = await sync({ fx: { low: { $type, $value: { ...$value, color: 'currentColor' } } } });

    assert.equal(style.name, 'fx/low');
    assert.ok(operations.some((op) => op.kind === 'SKIP' && op.cause === 'cannot-build'));
  });

  it('still adopts one whose token is gone', async () => {
    const mock = createFigmaMock().install();
    await sync({ fx: { low: shadow(px(2)) } });
    const style = mock.styles('EFFECT')[0];
    style.name = 'fx/high';

    await sync({ fx: { high: shadow(px(8)) } });

    assert.equal(mock.styles('EFFECT').length, 1);
    assert.deepEqual(stampOf(style)?.is, { token: 'Demo.fx.high' });
  });

  it('builds the first of two tokens of one style name, and says which is skipped', async () => {
    const mock = createFigmaMock().install();
    const slash = { 'a/b': shadow(px(2)) };
    const dot = { a: { b: shadow(px(8)) } };
    const refused = (path: string, other: string) =>
      `"Demo.fx.${path}" and "Demo.fx.${other}" are both the effect style "fx/a/b"; "Demo.fx.${path}" is skipped. Rename one of them.`;

    const operations = await sync({ fx: { ...slash, ...dot } });
    assert.deepEqual(
      operations.flatMap((op) => (op.kind === 'SKIP' ? [[op.path, op.cause, op.reported, op.reason]] : [])),
      [['Demo.fx.a.b', 'refused-routing', true, refused('a.b', 'a/b')]],
    );
    const [style, ...others] = mock.styles('EFFECT');
    assert.deepEqual([style.name, stampOf(style)?.is.token, others.length], ['fx/a/b', 'Demo.fx.a/b', 0]);

    // The other way round, the first token takes the style the name already has, as a variable is taken.
    const turned = { fx: { ...dot, ...slash } };
    await sync(turned);
    assert.deepEqual([mock.styles('EFFECT').length, stampOf(style)?.is.token], [1, 'Demo.fx.a.b']);
    assert.deepEqual(
      (await plan(turned)).operations.map((op) => op.kind === 'SKIP' && op.reason),
      ['unchanged', refused('a/b', 'a.b')],
    );
  });

  it('does not bind a member to the variable of another token', async () => {
    const mock = createFigmaMock().withCollection('Demo', ['default']).withVariable('Demo', 'pad', 'FLOAT', { default: 4 }).install();
    stampAs(mock.variable('Demo', 'pad')!, 'Demo.gap');

    const size = (value: number) => ({ $type: 'dimension', $value: px(value) });
    const { operations } = await plan({ gap: size(4), pad: size(8), raised: shadow('{pad}') });

    assert.deepEqual(
      operations.flatMap((op) => (op.kind === 'CREATE_STYLE' ? [op.bindings] : [])),
      [undefined],
    );
    assert.deepEqual(
      operations.flatMap((op) => (op.kind === 'WARNING' ? [op.message] : [])),
      ['"Demo.raised.blur" refers to "Demo.pad", which has no variable yet; sync variables first, then styles, to bind it.'],
    );
  });
});

describe('StyleSyncEngine — a member becomes a binding', () => {
  useFigmaMock();

  const SHADE = { colorSpace: 'srgb', components: [0, 0, 0], alpha: 0.4 };
  const px = (value: number) => ({ value, unit: 'px' });

  /**
   * `text.body` refers to a family and a size. `text.ratio` refers to a unitless
   * line height and an `em` letter spacing, both of which Figma reads as
   * PERCENT. `text.fixed` refers to a font stack and a line height in pixels.
   * `effects.raised` has two layers; only the second one's colour is a reference.
   */
  function bindingDocument(size = 16, leading = 1.5): Resolver {
    return new Resolver({
      version: '2025-11-01',
      name: 'Demo',
      sets: {
        base: {
          sources: [
            {
              font: {
                family: {
                  sans: { $type: 'fontFamily', $value: 'Inter' },
                  stack: { $type: 'fontFamily', $value: ['Inter', 'system-ui', 'sans-serif'] },
                },
                size: { md: { $type: 'dimension', $value: px(size) } },
              },
              type: {
                leading: { $type: 'number', $value: 1.5 },
                line: { $type: 'dimension', $value: px(24) },
                tracking: { $type: 'string', $value: '0.05em' },
              },
              color: { shade: { $type: 'color', $value: SHADE } },
              text: {
                body: {
                  $type: 'typography',
                  $value: {
                    fontFamily: '{font.family.sans}',
                    fontSize: '{font.size.md}',
                    fontWeight: 400,
                    lineHeight: leading,
                    fontStyle: 'Regular',
                  },
                },
                ratio: {
                  $type: 'typography',
                  $value: {
                    fontFamily: 'Inter',
                    fontSize: px(16),
                    fontWeight: 400,
                    lineHeight: '{type.leading}',
                    letterSpacing: '{type.tracking}',
                  },
                },
                fixed: {
                  $type: 'typography',
                  $value: {
                    fontFamily: '{font.family.stack}',
                    fontSize: px(16),
                    fontWeight: 400,
                    lineHeight: '{type.line}',
                  },
                },
                plain: {
                  $type: 'typography',
                  $value: {
                    fontFamily: ['Inter', 'sans-serif'],
                    fontSize: px(16),
                    fontWeight: 400,
                    lineHeight: 1.5,
                    fontStyle: 'Regular',
                  },
                },
              },
              effects: {
                raised: {
                  $type: 'shadow',
                  $value: [
                    { color: SHADE, offsetX: px(0), offsetY: px(1), blur: px(2), spread: px(0) },
                    { color: '{color.shade}', offsetX: px(0), offsetY: px(4), blur: px(8), spread: px(0) },
                  ],
                },
              },
            },
          ],
        },
      },
      resolutionOrder: [{ $ref: '#/sets/base' }],
    } as ResolverDocument);
  }

  /** The Figma file: the base collection `Demo`, with its one mode, holding these variables. */
  function fileWith(variables: Array<[string, VariableResolvedDataType]>) {
    let builder = createFigmaMock().withCollection('Demo', ['default']);
    for (const [name, type] of variables) builder = builder.withVariable('Demo', name, type);
    const mock = builder.install();
    return (name: string) => mock.variable('Demo', name)!.id;
  }

  const plan = (size?: number, leading?: number) => new StyleSyncEngine().buildPlan(bindingDocument(size, leading), defaultTokenTypeMap);

  const styleOf = (operations: Operation[], path: string) => {
    const op = operations.find((o) => (o.kind === 'CREATE_STYLE' || o.kind === 'UPDATE_STYLE') && o.tokenPath === path);
    assert.ok(op && (op.kind === 'CREATE_STYLE' || op.kind === 'UPDATE_STYLE'), `no style planned for ${path}`);
    return op;
  };

  // A literal weight's own line, which these tokens give, is the next suite's: these are about the bindings.
  const warningsFor = (operations: Operation[], path: string) =>
    operations.flatMap((op) =>
      op.kind === 'WARNING' && op.path === path && !op.message.startsWith(`"${path}.fontWeight" is `) ? [op.message] : [],
    );

  it('binds a member that refers to a token, and still carries its value', async () => {
    const id = fileWith([
      ['font/family/sans', 'STRING'],
      ['font/size/md', 'FLOAT'],
    ]);

    const { operations } = await plan();
    const body = styleOf(operations, 'Demo.text.body');

    assert.deepEqual(body.bindings, [
      { field: 'fontFamily', variableId: id('font/family/sans') },
      { field: 'fontSize', variableId: id('font/size/md') },
    ]);
    assert.equal(body.props.fontFamily, 'Inter');
    assert.equal(body.props.fontSize, 16);
    assert.deepEqual(warningsFor(operations, 'Demo.text.body'), []);
  });

  it('binds through the variable stamped for the token when the name finds nothing', async () => {
    // Renamed in Figma: only its stamp knows it.
    const mock = createFigmaMock().withCollection('Demo', ['default']).withVariable('Demo', 'renamed/size', 'FLOAT').install();
    const sizeId = mock.variable('Demo', 'renamed/size')!.id;
    stampAs(mock.variable('Demo', 'renamed/size')!, 'Demo.font.size.md');

    const { operations } = await plan();

    assert.deepEqual(styleOf(operations, 'Demo.text.body').bindings, [{ field: 'fontSize', variableId: sizeId }]);
  });

  it('keeps a unitless line height as a value, without a warning', async () => {
    // Figma reads a unitless 1.5 as PERCENT, so a FLOAT variable holding 1.5
    // would read as 1.5%. The variable exists with the right type, so only the
    // unit rule can be what keeps it unbound.
    fileWith([['type/leading', 'FLOAT']]);

    const { operations } = await plan();
    const ratio = styleOf(operations, 'Demo.text.ratio');

    assert.equal(ratio.bindings, undefined);
    assert.deepEqual(ratio.props.lineHeight, { unit: 'PERCENT', value: 150 });
    assert.deepEqual(warningsFor(operations, 'Demo.text.ratio'), []);
  });

  it('binds a line height that is a length', async () => {
    const id = fileWith([['type/line', 'FLOAT']]);

    const { operations } = await plan();

    assert.deepEqual(styleOf(operations, 'Demo.text.fixed').bindings, [{ field: 'lineHeight', variableId: id('type/line') }]);
  });

  it('keeps an em letter spacing as a value, without a warning', async () => {
    // A STRING variable against a FLOAT field would warn, were it looked up.
    fileWith([['type/tracking', 'STRING']]);

    const { operations } = await plan();

    assert.equal(styleOf(operations, 'Demo.text.ratio').bindings, undefined);
    assert.deepEqual(warningsFor(operations, 'Demo.text.ratio'), []);
  });

  it('binds a font stack, whose variable holds its first family', async () => {
    // The variable phase narrows a stack the way the style does, so the two agree.
    const id = fileWith([['font/family/stack', 'STRING']]);

    const { operations } = await plan();
    const fixed = styleOf(operations, 'Demo.text.fixed');

    assert.deepEqual(fixed.bindings, [{ field: 'fontFamily', variableId: id('font/family/stack') }]);
    assert.equal(fixed.props.fontFamily, 'Inter');
    assert.deepEqual(warningsFor(operations, 'Demo.text.fixed'), [
      '"Demo.text.fixed.lineHeight" refers to "Demo.type.line", which has no variable yet; ' +
        'sync variables first, then styles, to bind it.',
    ]);
  });

  it('warns, and writes the value, when the target has no variable yet', async () => {
    createFigmaMock().install();

    const { operations } = await plan();
    const body = styleOf(operations, 'Demo.text.body');

    assert.equal(body.bindings, undefined);
    assert.equal(body.props.fontSize, 16);
    assert.deepEqual(warningsFor(operations, 'Demo.text.body'), [
      '"Demo.text.body.fontFamily" refers to "Demo.font.family.sans", which has no variable yet; ' +
        'sync variables first, then styles, to bind it.',
      '"Demo.text.body.fontSize" refers to "Demo.font.size.md", which has no variable yet; ' +
        'sync variables first, then styles, to bind it.',
    ]);
    for (const path of ['Demo.text.ratio', 'Demo.text.fixed', 'Demo.text.plain', 'Demo.effects.raised']) {
      styleOf(operations, path);
    }
  });

  it('says of a target no sync makes a variable of that it is skipped, or never one', async () => {
    createFigmaMock().install();
    const px = (value: number) => ({ value, unit: 'px' });
    const color = (value: unknown) => ({ $type: 'color', $value: value });
    const shadow = (of: string) => ({
      $type: 'shadow',
      $value: { color: of, offsetX: px(0), offsetY: px(1), blur: px(4), spread: px(0) },
    });
    const black = { colorSpace: 'srgb', components: [0, 0, 0] };
    const resolver = new Resolver({
      version: '2025-11-01',
      name: 'Demo',
      sets: {
        base: {
          sources: [
            {
              ink: color(black),
              s: { a: { b: color(black) }, 'a/b': color(black) },
              fx: { one: shadow('{glow}'), two: shadow('{s.a/b}') },
            },
          ],
        },
      },
      modifiers: {
        theme: {
          default: 'light',
          contexts: {
            light: [{ glow: color(black) }],
            // A colour no variable can hold, in one mode: the variable plan skips the token whole.
            dark: [{ glow: color('color-mix(in srgb, currentColor 40%, {ink})') }],
          },
        },
      },
      resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/theme' }],
    } as unknown as ResolverDocument);

    const { operations } = await new StyleSyncEngine().buildPlan(resolver, defaultTokenTypeMap);

    assert.deepEqual(warningsFor(operations, 'Demo.fx.one'), [
      '"Demo.fx.one.color" refers to "Demo.glow", which the variable sync skips, so the value is written instead of a binding.',
    ]);
    assert.deepEqual(warningsFor(operations, 'Demo.fx.two'), [
      '"Demo.fx.two.color" refers to "Demo.s.a/b", which does not become a variable, so the value is written instead of a binding.',
    ]);
  });

  it('says nothing of a variable the same dry run would create, and binds it when the real run gets there', async () => {
    createFigmaMock().install();
    const pending = {
      variables: [
        { collection: 'Demo', name: 'font/family/sans', type: 'STRING' as const },
        { collection: 'Demo', name: 'font/size/md', type: 'STRING' as const },
      ],
      textStyles: [],
    };

    const { operations } = await new StyleSyncEngine().buildPlan(bindingDocument(), defaultTokenTypeMap, undefined, { pending });

    assert.equal(styleOf(operations, 'Demo.text.body').bindings, undefined, 'a dry run has no variable to bind');
    assert.deepEqual(warningsFor(operations, 'Demo.text.body'), [
      '"Demo.text.body.fontSize" refers to "Demo.font.size.md", but that variable is STRING and ' +
        'the field takes FLOAT, so the value is written instead of a binding.',
    ]);
  });

  it('warns, and writes the value, when the variable has another type', async () => {
    const id = fileWith([
      ['font/family/sans', 'STRING'],
      ['font/size/md', 'STRING'],
    ]);

    const { operations } = await plan();

    assert.deepEqual(styleOf(operations, 'Demo.text.body').bindings, [{ field: 'fontFamily', variableId: id('font/family/sans') }]);
    assert.deepEqual(warningsFor(operations, 'Demo.text.body'), [
      '"Demo.text.body.fontSize" refers to "Demo.font.size.md", but that variable is STRING and ' +
        'the field takes FLOAT, so the value is written instead of a binding.',
    ]);
  });

  it('binds a shadow layer by its index', async () => {
    const id = fileWith([['color/shade', 'COLOR']]);

    const { operations } = await plan();

    assert.deepEqual(styleOf(operations, 'Demo.effects.raised').bindings, [{ field: 'color', variableId: id('color/shade'), index: 1 }]);
  });

  it('writes a style again when a member becomes bound, though its values did not move', async () => {
    const mock = createFigmaMock().withCollection('Demo', ['default']).install();
    await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
    await runOperations((await plan()).operations, { onProgress: () => {} });
    const unchanged = await plan();
    assert.ok(unchanged.operations.some((op) => op.kind === 'SKIP' && op.path === 'Demo.text.body' && op.reason === 'unchanged'));

    figma.variables.createVariable('font/size/md', mock.collection('Demo')!.id, 'FLOAT');
    const bound = await plan();

    assert.deepEqual(styleOf(bound.operations, 'Demo.text.body').kind, 'UPDATE_STYLE', 'a binding is part of what was written');
    assert.ok(
      bound.operations.some((op) => op.kind === 'SKIP' && op.path === 'Demo.text.plain' && op.reason === 'unchanged'),
      'and a style that binds nothing is left',
    );
  });

  it('finishes a style whose update Figma refused halfway, and never reads what it left as a local edit', async () => {
    // Six fields are cleared before the values are written, so the seventh call binds the size. The line height is what
    // the update is for: the size is the variable's to show.
    for (const call of [4, 7]) {
      const mock = createFigmaMock().withCollection('Demo', ['default']).withVariable('Demo', 'font/size/md', 'FLOAT').install();
      await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
      const run = async (operations: Operation[]) => (await runOperations(operations, { onProgress: () => {} })).failed;
      const body = (operations: Operation[]) => operations.filter((op) => 'tokenPath' in op && op.tokenPath === 'Demo.text.body');
      assert.equal(await run((await plan()).operations), 0);

      mock.failOn('style.setBoundVariable', call);
      assert.equal(await run(body((await plan(30, 2)).operations)), 1);

      const next = (await plan(30, 2)).operations;
      assert.equal(styleOf(next, 'Demo.text.body').kind, 'UPDATE_STYLE', `refused at call ${call}`);
      assert.equal(await run(next), 0);
      assert.deepEqual(body((await plan(30, 2)).operations), []);
    }
  });

  it('keeps an edit made in Figma when an update fails before it writes', async () => {
    const mock = createFigmaMock().withCollection('Demo', ['default']).withVariable('Demo', 'font/size/md', 'FLOAT').install();
    await figma.loadFontAsync({ family: 'Inter', style: 'Regular' });
    await runOperations((await plan()).operations, { onProgress: () => {} });
    const update = styleOf((await plan(30, 2)).operations, 'Demo.text.body');
    // Between the plan and the run, a person edits the style and the variable goes.
    mock.styles('TEXT').find((style) => style.name === 'text/body')!.textCase = 'UPPER';
    mock.variable('Demo', 'font/size/md')!.remove();

    assert.equal((await runOperations([update], { onProgress: () => {} })).failed, 1);
    const { operations } = await plan(30, 2);
    assert.ok(operations.some((op) => op.kind === 'SKIP' && op.path === 'Demo.text.body' && op.reason === 'drifted'));
  });

  it('says a bound member follows its variable across modes', async () => {
    setupFigmaMock();

    const { operations } = await new StyleSyncEngine().buildPlan(createThemedResolver(), defaultTokenTypeMap);

    const warning = operations.find((op) => op.kind === 'WARNING');
    assert.ok(warning && warning.kind === 'WARNING');
    assert.match(warning.message, /A member bound to a variable is the exception: it follows that variable's modes\./);
  });

  it('skips and reports a style that holds currentColor, and builds the rest', async () => {
    setupFigmaMock();
    const resolver = new Resolver({
      version: '2025-11-01',
      name: 'Demo',
      sets: {
        base: {
          sources: [
            {
              ink: { $type: 'color', follow: { $value: 'currentColor' }, clear: { $value: 'transparent' } },
              effects: {
                $type: 'shadow',
                ink: { $value: { color: '{ink.follow}', offsetX: '0px', offsetY: '2px', blur: '8px' } },
                clear: { $value: { color: '{ink.clear}', offsetX: '0px', offsetY: '2px', blur: '8px' } },
              },
              text: {
                tag: {
                  $type: 'typography',
                  $value: {
                    fontFamily: ['Inter'],
                    fontSize: { value: 12, unit: 'px' },
                    fontWeight: 500,
                    lineHeight: 1.5,
                    letterSpacing: { value: 0.08, unit: 'em' },
                    fontVariantNumeric: 'tabular-nums',
                  },
                },
              },
            },
          ],
        },
      },
      resolutionOrder: [{ $ref: '#/sets/base' }],
    } as ResolverDocument);

    const { operations } = await new StyleSyncEngine().buildPlan(resolver, defaultTokenTypeMap);

    const skip = operations.find((op) => op.kind === 'SKIP' && op.path === 'Demo.effects.ink');
    assert.ok(skip && skip.kind === 'SKIP');
    assert.equal(skip.cause, 'cannot-build');
    assert.match(skip.reason, /^"Demo\.effects\.ink" cannot be built in default: it holds currentColor, which Figma cannot hold\./);
    assert.ok(!operations.some((op) => op.kind === 'CREATE_STYLE' && op.tokenPath === 'Demo.effects.ink'));

    const clear = operations.find((op) => op.kind === 'CREATE_STYLE' && op.tokenPath === 'Demo.effects.clear');
    assert.ok(clear && clear.kind === 'CREATE_STYLE');
    assert.equal((clear.props as { effects: Array<{ color: { a: number } }> }).effects[0].color.a, 0);

    const tag = operations.find((op) => op.kind === 'CREATE_STYLE' && op.tokenPath === 'Demo.text.tag');
    assert.ok(tag && tag.kind === 'CREATE_STYLE');
    assert.deepEqual((tag.props as { letterSpacing: unknown }).letterSpacing, { unit: 'PERCENT', value: 8 });
    assert.ok(!('fontVariantNumeric' in tag.props));
  });
});

describe('StyleSyncEngine — a W3C typography token, with no fontStyle', () => {
  useFigmaMock();

  /** Typography in the W3C shape: a family stack, dimensions as `{value, unit}`, a number weight, no `fontStyle`. */
  const typography = (extra: Record<string, unknown> = {}) => ({
    $type: 'typography',
    $value: {
      fontFamily: ['Inter', 'sans-serif'],
      fontSize: { value: 20, unit: 'px' },
      fontWeight: 700,
      lineHeight: 1.25,
      letterSpacing: { value: 0, unit: 'px' },
      ...extra,
    },
  });
  const resolver = () =>
    new Resolver({
      version: '2025-11-01',
      name: 'Demo',
      sets: {
        base: {
          sources: [
            {
              font: { weight: { strong: { $type: 'fontWeight', $value: 700 } } },
              text: {
                heading: typography(),
                named: typography({ fontStyle: 'Bold' }),
                bound: typography({ fontWeight: '{font.weight.strong}' }),
              },
            },
          ],
        },
      },
      resolutionOrder: [{ $ref: '#/sets/base' }],
    } as ResolverDocument);

  it('builds the style in the face at its weight, a literal or a referenced one, and says nothing', async () => {
    const mock = createFigmaMock().install();
    const { operations } = await new StyleSyncEngine().buildPlan(resolver(), defaultTokenTypeMap);

    const heading = operations.find((op) => op.kind === 'CREATE_STYLE' && op.tokenPath === 'Demo.text.heading');
    assert.ok(heading && heading.kind === 'CREATE_STYLE');
    assert.deepEqual(
      { family: heading.props.fontFamily, style: heading.props.fontStyle, size: heading.props.fontSize },
      { family: 'Inter', style: 'Bold', size: 20 },
    );
    const bound = operations.find((op) => op.kind === 'CREATE_STYLE' && op.tokenPath === 'Demo.text.bound');
    assert.ok(bound && bound.kind === 'CREATE_STYLE' && bound.props.fontStyle === 'Bold');
    assert.ok(!operations.some((op) => op.kind === 'WARNING' && /fontWeight" is/.test(op.message)));

    // The execute handler loads the fonts first; the runner alone does not.
    for (const style of ['Regular', 'Bold']) await figma.loadFontAsync({ family: 'Inter', style });
    const summary = await runOperations(operations, { onProgress: () => {} });
    assert.deepEqual(
      summary.results.filter((result) => result.status === 'failed').map((result) => result.reason),
      [],
    );
    const style = mock.styles('TEXT').find((candidate) => candidate.name === 'text/heading') as TextStyle | undefined;
    assert.deepEqual({ family: style?.fontName.family, style: style?.fontName.style }, { family: 'Inter', style: 'Bold' });
  });
});
