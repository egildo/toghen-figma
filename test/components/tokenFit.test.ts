/**
 * A token on a field that cannot take it, held to both sides: what the tokens alone show, the check says, and it says
 * nothing of what a run takes. Every field a token reaches is tried with a token of every type, against a file the
 * document was synced into. Synthetic tokens in the W3C structured shapes.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { checkComponents } from '../../main/components/file.js';
import { LOAD_DOCUMENT } from '../../main/handlers/loadDocument.js';
import { EXECUTE_STYLE_SYNC } from '../../main/handlers/executeStyleSync.js';
import { EXECUTE_VARIABLE_SYNC } from '../../main/handlers/executeVariableSync.js';
import { PLAN_STYLE_SYNC } from '../../main/handlers/planStyleSync.js';
import { PLAN_VARIABLE_SYNC } from '../../main/handlers/planVariableSync.js';
import { getState, resetState } from '../../main/runtimeState.js';
import { FIELDS } from '../../shared/components/fields.js';
import { createFigmaMock, useFigmaMock } from '../support/figmaMock.js';
import { oneFile } from '../support/oneFile.js';
import { runFile } from './support.js';

const px = (value: number) => ({ value, unit: 'px' });
const black = { colorSpace: 'srgb', components: [0, 0, 0] };
const TOKENS: Record<string, { $type: string; $value: unknown }> = {
  color: { $type: 'color', $value: black },
  dimension: { $type: 'dimension', $value: px(4) },
  number: { $type: 'number', $value: 2 },
  opacity: { $type: 'number', $value: 0.5 },
  letterSpacing: { $type: 'letterSpacing', $value: px(1) },
  spacingInEm: { $type: 'letterSpacing', $value: { value: 0.1, unit: 'em' } },
  fontFamily: { $type: 'fontFamily', $value: ['Inter'] },
  fontWeight: { $type: 'fontWeight', $value: 400 },
  string: { $type: 'string', $value: 'Regular' },
  boolean: { $type: 'boolean', $value: true },
  duration: { $type: 'duration', $value: { value: 200, unit: 'ms' } },
  cubicBezier: { $type: 'cubicBezier', $value: [0.2, 0, 0, 1] },
  dashes: { $type: 'strokeStyle', $value: { dashArray: [px(4), px(2)], lineCap: 'round' } },
  dashed: { $type: 'strokeStyle', $value: 'dashed' },
  typography: {
    $type: 'typography',
    $value: { fontFamily: ['Inter'], fontSize: px(14), fontWeight: 400, lineHeight: 1.5, fontStyle: 'Regular' },
  },
  shadow: { $type: 'shadow', $value: { color: black, offsetX: px(0), offsetY: px(1), blur: px(4), spread: px(0) } },
  gradient: {
    $type: 'gradient',
    $value: [
      { color: black, position: 0 },
      { color: black, position: 1 },
    ],
  },
  border: { $type: 'border', $value: { color: black, width: px(1), style: 'solid' } },
};
const DOCUMENT = {
  version: '2025-11-01',
  name: 'Demo',
  sets: { base: { sources: [{ t: TOKENS }] } },
  resolutionOrder: [{ $ref: '#/sets/base' }],
};

/** A file with `ref` on `field`, and what else the field needs beside it to be read. */
function fileFor(field: string, ref: string): string {
  const spec = FIELDS[field];
  const root = (inside: string, layout = 'layoutMode=HORIZONTAL') => `component Card\nFRAME Card ${layout} {\n    ${inside}\n}\n`;
  if (field === 'layoutGrids') return root(`layoutGrids { COLUMNS alignment=STRETCH count="${ref}" gutterSize=(literal)8; }`);
  if (spec.value === 'paints' || spec.value === 'effects' || spec.value === 'dashes')
    return root(`FRAME Dot {\n        ${field} "${ref}"\n    }`);
  if (spec.nodes[0] === 'TEXT')
    return root(
      `TEXT Label ${field === 'characters' ? '' : 'characters="Go" '}${field === 'maxLines' ? 'textTruncation=ENDING ' : ''}${field}="${ref}"`,
    );
  const beside: Record<string, string> = {
    x: 'layoutPositioning=ABSOLUTE',
    y: 'layoutPositioning=ABSOLUTE',
    counterAxisSpacing: 'layoutMode=HORIZONTAL layoutWrap=WRAP',
  };
  if (/^grid(Row|Column)Gap$/.test(field))
    return root(`gridRowSizes { FLEX; }\n    gridColumnSizes { FLEX; }`, `layoutMode=GRID ${field}="${ref}"`);
  return root(`FRAME Dot ${beside[field] ?? 'layoutMode=HORIZONTAL'} ${field}="${ref}"`);
}

describe('a token on a field that cannot take it', () => {
  useFigmaMock();

  it('is refused by the check exactly where a run stops, for every field and every type of token', async () => {
    resetState();
    const mock = createFigmaMock()
      .withFonts([{ family: 'Inter', style: 'Regular' }])
      .install();
    await LOAD_DOCUMENT(oneFile(JSON.stringify(DOCUMENT), 'demo.resolver.json'));
    await PLAN_VARIABLE_SYNC({});
    await EXECUTE_VARIABLE_SYNC();
    await PLAN_STYLE_SYNC({});
    await EXECUTE_STYLE_SYNC();
    const { resolver } = getState();
    assert.ok(resolver, JSON.stringify(mock.calls('ui.postMessage')[0]));

    const wrong: string[] = [];
    for (const field of Object.keys(FIELDS).filter((name) => FIELDS[name].token)) {
      for (const type of Object.keys(TOKENS)) {
        const text = fileFor(field, `{t.${type}}`);
        const said = checkComponents([{ fileName: 'card.kdl', text }], { names: true }, resolver).errors;
        const stopped = await runFile(mock, text, { dryRun: true }).then(
          () => '',
          (error: Error) => error.message,
        );
        if (said.length > 0 !== (stopped !== '')) wrong.push(`${field} ${type}: ${said.join() || stopped}`);
      }
    }
    assert.deepEqual(wrong, []);
  });

  const check = (lines: string, properties = '') =>
    checkComponents(
      [{ fileName: 'card.kdl', text: `component Card\n${properties}FRAME Card layoutMode=HORIZONTAL {\n    ${lines}\n}\n` }],
      { names: true },
      new Resolver(DOCUMENT as unknown as ResolverDocument),
    ).errors;

  it('names the fault, the token and the line', () => {
    for (const [lines, error] of [
      ['fills "{t.shadow}"', '3:5 token {t.shadow} is a shadow, and "fills" takes a color or a gradient'],
      ['effects "{t.color}"', '3:5 token {t.color} is a color, and "effects" takes a shadow or a dimension'],
      ['FRAME A effectStyle="{t.color}"', '3:13 effect style {t.color} is a color, and "effectStyle" takes a shadow'],
      ['TEXT A textStyle="{t.dimension}"', '3:12 text style {t.dimension} is a dimension, and "textStyle" takes a typography'],
      ['dashPattern "{t.dimension}"', '3:5 token {t.dimension} is a dimension, and "dashPattern" takes a strokeStyle'],
      ['dashPattern "{t.dashed}"', '3:5 token {t.dashed} is "dashed", and "dashPattern" takes lengths'],
      ['TEXT A maxLines="{t.dimension}"', '3:12 token {t.dimension} is a dimension, and "maxLines" takes a number'],
      ['TEXT A letterSpacing="{t.number}"', '3:12 token {t.number} is a number, and "letterSpacing" takes a dimension or a letterSpacing'],
      [
        'FRAME A opacity="{t.number}"',
        '3:13 token {t.number} is bound to opacity but is not an opacity; declare figma.scopes ["OPACITY"] on it',
      ],
      ['FRAME A width="{t.opacity}"', '3:13 token {t.opacity} is an opacity, bound to width'],
      [
        'layoutGrids { GRID sectionSize=(literal)8 color="{t.number}"; }',
        '3:5 token {t.number} is a number, and "layoutGrids" takes a color',
      ],
    ])
      assert.deepEqual(check(lines), [`card.kdl:${error}`]);
  });

  it('is looked for on every field, not on the first the token is on', () => {
    assert.deepEqual(check('FRAME A width="{t.number}"\n    FRAME B opacity="{t.number}"'), [
      'card.kdl:4:13 token {t.number} is bound to opacity but is not an opacity; declare figma.scopes ["OPACITY"] on it',
    ]);
    assert.deepEqual(check('FRAME A cornerSmoothing="{t.number}"\n    FRAME B layoutPositioning=ABSOLUTE x="{t.number}"'), [
      'card.kdl:4:40 token {t.number} is a number, and "x" takes a dimension',
    ]);
    assert.deepEqual(check('TEXT A characters="{t.string}"\n    TEXT B lineHeight="{t.string}"'), [
      'card.kdl:4:12 token {t.string} is a STRING variable, but a field bound to a FLOAT variable needs a FLOAT one',
    ]);
  });

  it("is refused as a property's default and as what an instance sets, whose variable is a text or a boolean", () => {
    const set = (token: string) => check(`INSTANCE A component=Icon {\n        set Shown="{t.${token}}"\n    }`);
    for (const token of ['string', 'boolean', 'fontFamily']) assert.deepEqual(set(token), []);
    assert.deepEqual(set('color'), [
      "card.kdl:4:13 token {t.color} is a COLOR variable, but an instance's property needs a BOOLEAN or STRING one",
    ]);
    assert.deepEqual(set('shadow'), ['card.kdl:4:13 token {t.shadow} is a shadow, and "set" takes a string or a boolean']);
    assert.deepEqual(check('TEXT A characters=(property)Label', 'properties {\n    TEXT Label default="{t.shadow}"\n}\n'), [
      'card.kdl:3:5 token {t.shadow} is a shadow, and "default" takes a string',
    ]);
  });
});
