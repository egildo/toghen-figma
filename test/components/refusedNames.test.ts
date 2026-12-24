/**
 * A component file that names a token the sync skips.
 *
 * Two tokens can have one name in Figma: `s.a.b` and `s."a/b"` are both `s/a/b`. The sync writes the first and skips
 * the second, by name. A component file that names the second must not be built with the first one's variable or style,
 * so the check refuses it. A token whose value or type no variable holds is skipped too, and is refused where the file
 * needs its variable. Synthetic tokens in the W3C structured shapes.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { checkComponents } from '../../main/components/file.js';
import { LOAD_DOCUMENT } from '../../main/handlers/loadDocument.js';
import { EXECUTE_STYLE_SYNC } from '../../main/handlers/executeStyleSync.js';
import { EXECUTE_VARIABLE_SYNC } from '../../main/handlers/executeVariableSync.js';
import { PLAN_STYLE_SYNC } from '../../main/handlers/planStyleSync.js';
import { PLAN_VARIABLE_SYNC } from '../../main/handlers/planVariableSync.js';
import { CHECK_COMPONENTS } from '../../main/handlers/runComponent.js';
import { resetState } from '../../main/runtimeState.js';
import { saveLock } from '../../main/utils/lockStore.js';
import { createFigmaMock, useFigmaMock } from '../support/figmaMock.js';
import { oneFile } from '../support/oneFile.js';
import { runFile } from './support.js';

const px = (value: number) => ({ $type: 'dimension', $value: { value, unit: 'px' } });
const shadow = (blur: number) => ({
  $type: 'shadow',
  $value: {
    color: { colorSpace: 'srgb', components: [0, 0, 0] },
    offsetX: { value: 0, unit: 'px' },
    offsetY: { value: 1, unit: 'px' },
    blur: { value: blur, unit: 'px' },
    spread: { value: 0, unit: 'px' },
  },
});

const DOCUMENT = {
  version: '2025-11-01',
  name: 'Demo',
  sets: {
    base: {
      sources: [{ s: { 'a/b': px(2), a: { b: px(20) }, c: px(4) }, fx: { 'a/b': shadow(2), a: { b: shadow(20) }, c: shadow(4) } }],
    },
  },
  resolutionOrder: [{ $ref: '#/sets/base' }],
};

const card = (fields: string, lines = '') => `component Card\nFRAME Card layoutMode=HORIZONTAL ${fields} {\n${lines}}\n`;

const errors = (fields: string, lines?: string) =>
  checkComponents(
    [{ fileName: 'card.kdl', text: card(fields, lines) }],
    { names: true },
    new Resolver(DOCUMENT as unknown as ResolverDocument),
  ).errors;

describe('a component file that names the second token of one Figma name', () => {
  it('is refused where the token is a variable, naming both', () => {
    const [error, ...rest] = errors('itemSpacing="{s.a.b}"');
    assert.deepEqual(rest, []);
    assert.match(error ?? '', /^card\.kdl:2:\d+ token \{s\.a\.b\}.* is skipped by the sync: .*s\/a\/b/);
  });

  it('is refused where the token is a style', () => {
    const [error, ...rest] = errors('effectStyle="{fx.a.b}"');
    assert.deepEqual(rest, []);
    assert.match(error ?? '', /^card\.kdl:2:\d+ effect style \{fx\.a\.b\}.* is skipped by the sync: .*fx\/a\/b/);
  });

  it('is accepted for the first token of the name, and for a name nobody shares', () => {
    assert.deepEqual(errors('itemSpacing="{s.c}" effectStyle="{fx.c}"'), []);
    assert.deepEqual(errors('itemSpacing="{s.a/b}" effectStyle="{fx.a/b}"'), []);
  });

  it('is accepted where the token is a shadow on `effects`, which needs no style', () => {
    assert.deepEqual(errors('', '    effects "{fx.a.b}"\n'), []);
  });
});

/** A token no variable is made for: the name finds nothing, or what an earlier sync left. */
describe('a component file that names a token with no variable', () => {
  const color = (components: number[]) => ({ colorSpace: 'srgb', components });
  const document = {
    version: '2025-11-01',
    name: 'Demo',
    sets: {
      base: {
        sources: [
          {
            ink: {
              $type: 'color',
              solid: { $value: color([0, 0, 0]) },
              follow: { $value: 'currentColor' },
              led: { $value: '{ink.follow}' },
              dimmed: { $value: 'color-mix(in srgb, {ink.follow} 5%, transparent)' },
              given: { $value: 'currentColor', $extensions: { 'com.toghen': { figma: { value: '{ink.solid}' } } } },
            },
            track: {
              $type: 'letterSpacing',
              em: { $value: { value: 0.1, unit: 'em' } },
              mixed: { $value: { value: 1, unit: 'px' } },
            },
            pace: { $type: 'strokeStyle', $value: 'dashed' },
            beat: { $type: 'duration', $value: { value: 200, unit: 'ms' } },
            soft: px(4),
            half: { $type: 'number', $value: '50%' },
            sum: { $type: 'number', $value: 'calc(1 + 2)' },
            many: { $type: 'number', $value: '{sum}' },
            halo: { $type: 'shadow', $value: { ...shadow(4).$value, color: '{ink.follow}' } },
            veil: {
              $type: 'gradient',
              $value: [
                { color: '{ink.dimmed}', position: 0 },
                { color: color([1, 1, 1]), position: 1 },
              ],
            },
            label: { $type: 'typography', $value: { fontFamily: 'Inter', fontSize: '{sum}', fontWeight: 400 } },
            glow: { $type: 'shadow', $value: { ...shadow(4).$value, color: '{ink.solid}' } },
            ramp: {
              $type: 'gradient',
              $value: [
                { color: '{ink.solid}', position: 0 },
                { color: color([1, 1, 1]), position: 1 },
              ],
            },
            // A shadow and a gradient at the defaults, and another type in the `tight` context.
            lift: shadow(4),
            wash: {
              $type: 'gradient',
              $value: [
                { color: color([0, 0, 0]), position: 0 },
                { color: color([1, 1, 1]), position: 1 },
              ],
            },
          },
        ],
      },
    },
    modifiers: {
      density: {
        default: 'roomy',
        contexts: {
          roomy: [],
          tight: [
            {
              track: { mixed: { $type: 'letterSpacing', $value: { value: 0.1, unit: 'em' } } },
              lift: px(2),
              wash: { $type: 'color', $value: color([0, 0, 0]) },
              late: px(2),
            },
          ],
        },
      },
    },
    resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/density' }],
  };
  const check = (lines: string, overrides?: Record<string, string>) =>
    checkComponents(
      [{ fileName: 'card.kdl', text: `component Card\nFRAME Card layoutMode=HORIZONTAL {\n    ${lines}\n}\n` }],
      { names: true, ...(overrides ? { overrides } : {}) },
      new Resolver(document as unknown as ResolverDocument),
    ).errors;

  it("is refused with the sync's reason: a colour that only CSS holds, itself or behind a reference, and a type no variable has", () => {
    assert.deepEqual(check('fills "{ink.follow}"'), [
      'card.kdl:3:5 token {ink.follow} is skipped by the sync: "Demo.ink.follow" is currentColor, which Figma cannot hold; skipped.',
    ]);
    assert.match(check('strokes "{ink.led}"').join(), /token \{ink\.led\} is skipped by the sync: "Demo\.ink\.led" is currentColor/);
    assert.match(
      check('TEXT Label fontSize="{pace}"').join(),
      /token \{pace\} is skipped by the sync: No Figma variable can hold a token of type "strokeStyle"\.$/,
    );
  });

  it('is refused on a field that needs a variable of another type, as a run refuses it', () => {
    assert.deepEqual(check('FRAME Dot width="{beat}"'), [
      'card.kdl:3:15 token {beat} is a TIMING variable, but a dimension or opacity needs a FLOAT one',
    ]);
    assert.deepEqual(check('FRAME Dot opacity="{ink.solid}"'), [
      'card.kdl:3:15 token {ink.solid} is a COLOR variable, but a dimension or opacity needs a FLOAT one',
    ]);
    assert.deepEqual(check('fills "{soft}"'), ['card.kdl:3:5 token {soft} is a FLOAT variable, but a fill or stroke needs a COLOR one']);
    assert.match(
      check('TEXT Label characters="{soft}"').join(),
      /token \{soft\} is a FLOAT variable, but a field bound to a STRING variable needs a STRING one/,
    );
    assert.match(
      check('TEXT Label letterSpacing="{beat}"').join(),
      /token \{beat\} is a TIMING variable, but a field bound to a FLOAT variable needs a FLOAT one/,
    );
    assert.deepEqual(check('FRAME Dot width="{soft}"'), []);
  });

  it("is refused with the sync's reason for a value Figma cannot hold: one computed from such a colour, and a number written as text", () => {
    const [error, ...rest] = check('strokes "{ink.dimmed}"');
    assert.deepEqual(rest, []);
    assert.match(
      error ?? '',
      /^card\.kdl:3:5 token \{ink\.dimmed\} is skipped by the sync: "Demo\.ink\.dimmed" cannot be written in Demo \/ default: .*currentColor has no value/,
    );
    for (const name of ['half', 'sum', 'many'])
      assert.match(
        check(`FRAME Dot opacity="{${name}}"`).join(),
        new RegExp(
          `token \\{${name}\\} is skipped by the sync: "Demo\\.${name}" cannot be written in Demo / default: Cannot convert value`,
        ),
      );
    assert.match(
      check('FRAME Dot cornerSmoothing="{half}"').join(),
      /token \{half\} is skipped by the sync: "Demo\.half" cannot be written/,
    );
  });

  it('is refused for a gradient, a shadow and a style Figma cannot take, by the fields that read them and by name', () => {
    assert.deepEqual(check('effects "{halo}"', { halo: 'glow' }), [
      'card.kdl:3:5 token {halo} is skipped by the sync: "Demo.halo" cannot be built in roomy: it holds currentColor, which Figma cannot hold.',
    ]);
    assert.deepEqual(check('FRAME Dot effectStyle="{halo}"'), [
      'card.kdl:3:15 effect style {halo} is skipped by the sync: "Demo.halo" cannot be built in roomy: it holds currentColor, which Figma cannot hold.',
    ]);
    assert.match(check('fills "{veil}"').join(), /token \{veil\} is skipped by the sync: "Demo\.veil" cannot be built in roomy: /);
    assert.match(
      check('TEXT Label textStyle="{label}"').join(),
      /text style \{label\} is skipped by the sync: "Demo\.label" cannot be built in roomy: /,
    );
  });

  it('passes where the file needs no variable of it: a value Figma is given, a gradient, a shadow, a blur, a spacing in em', () => {
    assert.deepEqual(check('fills "{ink.given}" "{ramp}"\n    effects "{glow}" "{soft}"\n    TEXT Label letterSpacing="{track.em}"'), []);
  });

  it('passes a gradient and a shadow at the defaults that another context gives another type', () => {
    assert.deepEqual(check('fills "{wash}"\n    strokes "{wash}"\n    effects "{lift}"'), []);
  });

  it('is refused for a letter spacing in pixels at the defaults, which is bound, and in em in another context', () => {
    assert.match(
      check('TEXT Label letterSpacing="{track.mixed}"').join(),
      /token \{track\.mixed\} is skipped by the sync: .*letter spacing in em/,
    );
  });

  it('is refused where the token is written as its value and the design system has none, or none at the defaults', () => {
    for (const field of ['x', 'cornerSmoothing'])
      assert.deepEqual(check(`FRAME Dot layoutPositioning=ABSOLUTE ${field}="{none}"`), [
        'card.kdl:3:42 token {none} is not in the design system "Demo"',
      ]);
    assert.match(check('FRAME Dot layoutPositioning=ABSOLUTE y="{late}"').join(), /token \{late\} is skipped by the sync: .*no value/);
    assert.deepEqual(check('FRAME Dot layoutPositioning=ABSOLUTE x="{soft}"'), []);
  });

  it('passes a token the overrides map of the file replaces, which is not looked for by its own name', () => {
    assert.deepEqual(check('fills "{ink.follow}"', { 'ink.follow': '(key)"abc"' }), []);
    assert.deepEqual(check('fills "{none}"', { none: 'ink.solid' }), []);
  });

  it('is refused for a replaced name the run asks the design system for first: a token on `effects`, one written as its value', () => {
    for (const line of ['effects "{none}"', 'TEXT Label letterSpacing="{none}"', 'FRAME Dot layoutPositioning=ABSOLUTE x="{none}"'])
      assert.match(check(line, { none: 'soft' }).join(), /token \{none\} is not in the design system/);
  });
});

/** The plugin builds a template with no check of its names first, so the lookup says it too. */
describe('a build with no check before it', () => {
  useFigmaMock();
  beforeEach(() => resetState());

  const synced = async () => {
    const mock = createFigmaMock().install();
    await LOAD_DOCUMENT(oneFile(JSON.stringify(DOCUMENT), 'demo.resolver.json'));
    await PLAN_VARIABLE_SYNC({});
    await EXECUTE_VARIABLE_SYNC();
    await PLAN_STYLE_SYNC({});
    await EXECUTE_STYLE_SYNC();
    return mock;
  };

  it('stops at a variable the sync made for the other token of the name', async () => {
    const mock = await synced();
    await assert.rejects(runFile(mock, card('itemSpacing="{s.a.b}"')), /token \{s\.a\.b\}.*"s\/a\/b" was made for \{s\.a\/b\}/s);
  });

  it('stops at a style the sync made for the other token of the name', async () => {
    const mock = await synced();
    await assert.rejects(runFile(mock, card('effectStyle="{fx.a.b}"')), /effect style \{fx\.a\.b\}.*"fx\/a\/b" was made for \{fx\.a\/b\}/s);
  });

  it("reads the lock's overrides in the plugin's own check, whose name the run looks for", async () => {
    const mock = await synced();
    const answer = async () => {
      await CHECK_COMPONENTS({ files: [{ fileName: 'card.kdl', text: card('itemSpacing="{s.a.b}"') }], names: true });
      return (mock.calls('ui.postMessage').at(-1)!.args[0] as { type: string }).type;
    };
    assert.equal(await answer(), 'ERROR');
    saveLock({ libraries: {}, overrides: { 's.a.b': 's.c' } });
    assert.equal(await answer(), 'COMPONENTS_CHECKED');
    assert.ok((await runFile(mock, card('itemSpacing="{s.a.b}"'))).setId);
  });

  it('binds the first token of the name', async () => {
    const mock = await synced();
    assert.ok((await runFile(mock, card('itemSpacing="{s.a/b}" effectStyle="{fx.a/b}"'))).setId);
  });
});
