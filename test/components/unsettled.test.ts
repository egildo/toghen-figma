/**
 * What a file may say in Figma and FigCraft never settles on: every run would write it again, or find its own work
 * changed. A run into FigCraft, dry or real, stops before it writes and says what to write instead. Each pair was
 * measured by three runs with `figcraft-cli` 0.20.0 and 0.21.0. Synthetic fields only.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Desired } from '../../shared/components/steps.js';
import type { Resolved } from '../../main/components/resolve.js';
import { refuses } from '../../cli/figcraftApply.js';
import { readComponentFile } from '../../shared/components/index.js';
import { startFakeFigcraft } from '../support/fakeFigcraft.js';
import { sendFiles } from './support.js';

/** The tokens a field takes as values: a line height of 4/3, one of 1.1 (which is not 110 in floating point), a place. */
const resolved = {
  textValue: (_field: string, path: string) =>
    path === 'space.md' ? undefined : { value: { unit: 'PERCENT', value: path === 'odd' ? 133.33333 : 1.1 * 100 }, context: 'rest' },
  valueOf: (path: string) => ({ value: path === 'odd' ? 10.125 : 10, context: 'rest' }),
  numberOf: (path: string) => (path === 'odd' ? 10.125 : 10),
  component: ({ name }: { name: string }) => {
    const make = (layoutMode: string, variant = name) => ({
      name: variant,
      layoutMode,
      children: [{ type: 'SLOT', name: 'Body', layoutMode, children: [] }],
    });
    if (name !== 'Set') return make(name === 'Row' ? 'HORIZONTAL' : 'NONE');
    const children = [make('HORIZONTAL', 'Kind=laid, Size=s'), make('NONE', 'Kind=flat, Size=s')];
    return { ...children[0], parent: { type: 'COMPONENT_SET', children } };
  },
} as unknown as Resolved;

const refusedIn = (text: string): string[] => {
  const { component, members, problems } = readComponentFile(text);
  assert.deepEqual(problems, []);
  return refuses({ component, members } as Desired, [], resolved);
};
const refused = (root: string): string[] => refusedIn(`component Card\n${root}\n`);
const inBox = (layer: string, box = 'width=(literal)250 height=(literal)150'): string[] => refused(`FRAME Card ${box} {\n    ${layer}\n}`);
const again = 'so every run would write it again';

describe('what FigCraft never settles on', () => {
  it('a number of more than two decimals, on the fields it rounds', () => {
    for (const [layer, field, given, write] of [
      ['FRAME A width=(literal)10.125', 'width', '10.125', '(literal)10.13'],
      ['FRAME A height=(literal)0.001', 'height', '0.001', '(literal)0.01'],
      ['FRAME A x=(literal)-3.333', 'x', '-3.333', '(literal)-3.33'],
      ['FRAME A y=(literal)0.001', 'y', '0.001', '(literal)0'],
      ['LINE A width=(literal)10.123', 'width', '10.123', '(literal)10.12'],
      ['FRAME A rotation=33.333', 'rotation', '33.333', '33.33'],
      ['FRAME A rotation=-179.996', 'rotation', '-179.996', '180'],
      ['TEXT A characters="Go" lineHeight=(literal)10.123', 'lineHeight', '10.123', '(literal)10.12'],
      ['TEXT A characters="Go" letterSpacing=(literal)0.125', 'letterSpacing', '0.125', '(literal)0.13'],
    ])
      assert.deepEqual(inBox(layer), [
        `"Card" A: ${field} is ${given}, and FigCraft keeps two decimals, ${again}; write ${field}=${write} (line 3)`,
      ]);
  });

  it('a token written as a value of more than two decimals', () => {
    assert.deepEqual(inBox('TEXT A characters="Go" lineHeight="{odd}"'), [
      `"Card" A: lineHeight follows {odd}, written as 133.33333%, and FigCraft keeps two decimals, ${again}; give the token a value that needs no more (line 3)`,
    ]);
    assert.deepEqual(inBox('FRAME A x="{odd}"'), [
      `"Card" A: x follows {odd}, written as 10.125, and FigCraft keeps two decimals, ${again}; give the token a value that needs no more (line 3)`,
    ]);
  });

  it('takes two decimals, a bound token, and any number on a field it does not round', () => {
    for (const layer of [
      'FRAME A width=(literal)10.12 height=(literal)0.29 x=(literal)-1.15 y=(literal)99999.99 rotation=-15.55',
      'FRAME A width="{odd}" x="{even}"',
      'FRAME A minWidth=(literal)10.125 maxHeight=(literal)10.125 opacity=(literal)0.333 cornerRadius=(literal)0.125',
      'TEXT A characters="Go" lineHeight="{even}" letterSpacing="{space.md}" fontSize=(literal)10.125',
    ])
      assert.deepEqual(inBox(layer), [], layer);
  });

  it('half a turn the other way', () => {
    assert.deepEqual(inBox('FRAME A rotation=-180'), [
      `"Card" A: rotation is -180, which FigCraft keeps as 180, ${again}; write rotation=180 (line 3)`,
    ]);
    assert.deepEqual(inBox('FRAME A rotation=180'), []);
  });

  it('a turned layer that fills one axis and gives the size of the other', () => {
    const turned = (fields: string): string[] => inBox(`FRAME A ${fields}`, 'layoutMode=HORIZONTAL');
    assert.deepEqual(turned('rotation=30 layoutSizingHorizontal=FILL height=(literal)20'), [
      `"Card" A: it is turned, has layoutSizingHorizontal=FILL and gives its height, which FigCraft changes as the layer fills, ${again}; give it a width in place of FILL, or drop the height or the rotation (line 3)`,
    ]);
    assert.deepEqual(turned('rotation=-90 layoutSizingVertical=FILL width=(literal)20'), [
      `"Card" A: it is turned, has layoutSizingVertical=FILL and gives its width, which FigCraft changes as the layer fills, ${again}; give it a height in place of FILL, or drop the width or the rotation (line 3)`,
    ]);
    for (const fine of [
      'rotation=180 layoutSizingHorizontal=FILL height=(literal)20',
      'rotation=0 layoutSizingHorizontal=FILL height=(literal)20',
      'rotation=30 layoutSizingHorizontal=FILL height="{odd}"',
      'rotation=30 layoutSizingHorizontal=FILL layoutSizingVertical=FILL',
      'rotation=30 width=(literal)20 height=(literal)20',
      // Hidden, it settles on the second run.
      'rotation=30 layoutSizingHorizontal=FILL height=(literal)20 visible=#false',
      'layoutSizingHorizontal=FILL height=(literal)20',
    ])
      assert.deepEqual(turned(fine), [], fine);
    for (const [shown, lines] of [
      ['#true', 1],
      ['#false', 0],
    ] as const) {
      const root = `properties {\n    BOOLEAN Shown default=${shown}\n}\nFRAME Card layoutMode=HORIZONTAL {\n    FRAME A rotation=30 layoutSizingHorizontal=FILL height=(literal)20 visible=(property)Shown\n}`;
      assert.equal(refused(root).length, lines, shown);
    }
  });

  it('a layer that fills the axis its frame hugs, along the flow and in a grid', () => {
    const sized = 'FRAME Bar width=(literal)40 height=(literal)30';
    const frame = (fields: string, kids: string): string[] => refused(`FRAME Card ${fields} {\n    ${kids}\n}`);
    assert.deepEqual(frame('layoutMode=HORIZONTAL layoutSizingHorizontal=HUG', `${sized}\n    FRAME A layoutSizingHorizontal=FILL`), [
      '"Card" A: it fills the width of "Card", which hugs it, and FigCraft fixes one of the two, so every run would find it changed; give "Card" a width in place of HUG, or "A" in place of FILL (line 4)',
    ]);
    assert.deepEqual(frame('layoutMode=VERTICAL layoutSizingVertical=HUG', `FRAME A layoutSizingVertical=FILL\n    ${sized}`), [
      '"Card" A: it fills the height of "Card", which hugs it, and FigCraft fixes one of the two, so every run would find it changed; give "Card" a height in place of HUG, or "A" in place of FILL (line 3)',
    ]);
    const grid = (fields: string): string[] =>
      frame(
        `layoutMode=GRID ${fields}`,
        'gridRowSizes { FIXED 50; }\n    gridColumnSizes { FIXED 50; }\n    FRAME A layoutSizingVertical=FILL {\n        grid row=0 column=0\n    }',
      );
    assert.equal(grid('layoutSizingVertical=HUG').length, 1);
    assert.deepEqual(grid('layoutSizingHorizontal=HUG'), []);

    // Across the flow the layer takes the width of the widest, and the run settles.
    assert.deepEqual(frame('layoutMode=VERTICAL layoutSizingHorizontal=HUG', `${sized}\n    FRAME A layoutSizingHorizontal=FILL`), []);
    assert.deepEqual(frame('layoutMode=HORIZONTAL', `${sized}\n    FRAME A layoutSizingHorizontal=FILL`), []);
  });

  it('a text with both maxLines and a maxHeight', () => {
    for (const height of ['(literal)50', '"{odd}"'])
      assert.deepEqual(inBox(`TEXT A characters="Go" maxLines=(literal)2 maxHeight=${height}`), [
        '"Card" A: it has maxLines and maxHeight, and FigCraft keeps one of the two, so every run would find it changed; drop one (line 3)',
      ]);
    assert.deepEqual(inBox('TEXT A characters="Go" maxLines=(literal)2 maxHeight=#null minHeight=(literal)4'), []);
    assert.deepEqual(inBox('TEXT A characters="Go" maxHeight=(literal)50'), []);
  });

  it('a size outside a limit that is a token, read at its default, where a layout holds the limit', () => {
    const limited = (fields: string, box = 'layoutMode=HORIZONTAL', kind = 'FRAME'): string[] => inBox(`${kind} A ${fields}`, box);
    const line = (size: string, given: number, side: string, limit: string, path: string, value: number, write = value): string[] => [
      `"Card" A: ${size} is ${given}, ${side} its ${limit} {${path}}, which is ${value}, and FigCraft keeps the limit, ${again}; write a ${size} of at ${side === 'under' ? 'least' : 'most'} ${write}, or drop one of the two (line 3)`,
    ];
    assert.deepEqual(limited('width=(literal)9 minWidth="{even}"'), line('width', 9, 'under', 'minWidth', 'even', 10));
    assert.deepEqual(limited('width=(literal)11 maxWidth="{odd}"'), line('width', 11, 'over', 'maxWidth', 'odd', 10.125, 10.13));
    // FigCraft keeps the limit to two decimals too.
    assert.deepEqual(limited('width=(literal)10.13 maxWidth="{odd}"'), []);
    assert.deepEqual(limited('width=(literal)10.12 minWidth="{odd}"'), line('width', 10.12, 'under', 'minWidth', 'odd', 10.125, 10.13));
    assert.deepEqual(limited('height=(literal)9 minHeight="{even}"'), line('height', 9, 'under', 'minHeight', 'even', 10));
    assert.deepEqual(
      limited('height=(literal)11 maxHeight="{even}"', 'layoutMode=VERTICAL'),
      line('height', 11, 'over', 'maxHeight', 'even', 10),
    );
    // Its own layout holds it too.
    assert.equal(limited('layoutMode=VERTICAL width=(literal)9 minWidth="{even}"', '').length, 1);
    assert.equal(refused('FRAME Card layoutMode=VERTICAL width=(literal)9 minWidth="{even}"').length, 1);
    assert.equal(limited('width=(literal)9 minWidth="{even}"', undefined, 'LINE').length, 1);
    // Its own layout holds it hidden or out of the flow as well, an instance's being its component's.
    assert.equal(limited('layoutMode=VERTICAL width=(literal)9 minWidth="{even}" visible=#false').length, 1);
    assert.equal(limited('layoutMode=VERTICAL width=(literal)9 minWidth="{even}" layoutPositioning=ABSOLUTE').length, 1);
    assert.equal(limited('component=Row width=(literal)9 minWidth="{even}"', '', 'INSTANCE').length, 1);
    assert.deepEqual(limited('component=Icon width=(literal)9 minWidth="{even}"', '', 'INSTANCE'), []);
    // Of a set, the variant the instance shows.
    assert.equal(limited('component=Set width=(literal)9 minWidth="{even}"', '', 'INSTANCE').length, 1);
    assert.deepEqual(limited('component=Set width=(literal)9 minWidth="{even}" { set Kind=flat; }', '', 'INSTANCE'), []);

    for (const fine of [
      'width=(literal)10 minWidth="{even}" maxWidth="{even}"',
      // A size that is a token settles, whatever the limit is.
      'width="{even}" minWidth=(literal)30',
      'width="{even}" minWidth="{odd}"',
      // Of two tokens the wrong way round FigCraft keeps the minimum.
      'width=(literal)10.13 minWidth="{odd}" maxWidth="{even}"',
      'width=(literal)9 minWidth="{even}" layoutPositioning=ABSOLUTE',
      // Hidden, it settles on the second run.
      'width=(literal)9 minWidth="{even}" visible=#false',
    ])
      assert.deepEqual(limited(fine), [], fine);
    // With no layout on the layer or around it, FigCraft holds the size as written.
    assert.deepEqual(limited('width=(literal)9 minWidth="{even}"', ''), []);

    // What fills an instance's slot is held by the slot's layout, which its component says.
    const inSlot = (component: string): string[] =>
      refusedIn(
        `artboard Board\nFRAME Board layoutMode=VERTICAL {\n    INSTANCE I component=${component} {\n        slot Body {\n            FRAME A width=(literal)9 minWidth="{even}"\n        }\n    }\n}\n`,
      );
    assert.equal(inSlot('Row').length, 1);
    assert.deepEqual(inSlot('Icon'), []);
  });

  it('a minimum over a maximum where one of the two is a token, whatever holds the layer', () => {
    const line = (min: string, value: string, max: string, other: string): string[] => [
      `"Card" A: its ${min} is ${value} and its ${max} is ${other}, and FigCraft keeps no minimum over a maximum, so every run would find it changed; change one of the two (line 3)`,
    ];
    assert.deepEqual(
      inBox('FRAME A minWidth="{even}" maxWidth=(literal)9'),
      line('minWidth', '{even}, which is 10,', 'maxWidth', '(literal)9'),
    );
    assert.deepEqual(
      inBox('FRAME A minHeight=(literal)11 maxHeight="{even}"'),
      line('minHeight', '(literal)11', 'maxHeight', '{even}, which is 10'),
    );
    // Hidden, placed by hand, or an instance of a component with no layout.
    assert.equal(inBox('FRAME A minWidth="{even}" maxWidth=(literal)9 visible=#false', 'layoutMode=VERTICAL').length, 1);
    assert.equal(inBox('FRAME A minWidth="{even}" maxWidth=(literal)9 layoutPositioning=ABSOLUTE', 'layoutMode=VERTICAL').length, 1);
    assert.equal(inBox('INSTANCE A component=Icon minWidth="{even}" maxWidth=(literal)9').length, 1);

    for (const fine of [
      'minWidth="{even}" maxWidth=(literal)10',
      'minWidth=(literal)10 maxWidth="{odd}"',
      // Two tokens settle.
      'minWidth="{odd}" maxWidth="{even}"',
      'minWidth="{even}" maxWidth=#null',
      'minWidth="{even}" maxHeight=(literal)9',
    ])
      assert.deepEqual(inBox(`FRAME A ${fine}`), [], fine);
  });

  it('says it once for a layer several members share, and in an artboard, inside an instance’s slot', () => {
    const lines = refused(
      'properties {\n    VARIANT Size s l\n}\nFRAME Card width=(literal)9 height=(literal)9 {\n    FRAME A width=(literal)1.125\n}',
    );
    assert.equal(lines.length, 1);
    // In the second member alone.
    const one = refused(
      'guard big { is (input)Size l }\nproperties {\n    VARIANT Size s l\n}\nFRAME Card {\n    when big { FRAME A width=(literal)1.125; }\n}',
    );
    assert.equal(one.length, 1);
    const board =
      'artboard Board\nFRAME Board layoutMode=VERTICAL {\n    INSTANCE I component=Card {\n        slot Body {\n            FRAME A width=(literal)1.125\n        }\n    }\n}\n';
    assert.match(refusedIn(board).join('\n'), /^"Board" A: width is 1\.125, .* \(line 5\)$/);
  });

  it('stops a dry run and a real one, with nothing written', async () => {
    const fake = await startFakeFigcraft();
    try {
      const file = { 'card.component.kdl': 'component Card\nFRAME Card width=(literal)10.125\n' };
      for (const flags of [['--dry-run'], []])
        await assert.rejects(
          sendFiles(fake, file, ...flags),
          /will not build "Card": nothing was written[\s\S]*"Card" Card: width is 10\.125/,
        );
      assert.deepEqual(
        fake.labels.filter((label) => label !== 'Read'),
        [],
      );
    } finally {
      await fake.close();
    }
  });
});
