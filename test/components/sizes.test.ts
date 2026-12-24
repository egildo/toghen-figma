/**
 * A size the file says two things about.
 *
 * `#null` clears a size limit, and a width or a height has nothing to clear to. A width or a height is a fixed size, so
 * beside a sizing that lets the layer size itself (`HUG`, `FILL`, a text's `textAutoResize`) the file contradicts itself,
 * whether it wrote a literal or a binding, or `tokens=` inferred it. So does `FILL` on a layer placed by hand, and a size
 * outside its own limits. The check every run and `toghen-figma check` share refuses them all. Synthetic tokens in the W3C structured shapes, read through the `designSourceOf` the plugin uses.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { designSourceOf } from '../../main/utils/designSource.js';
import { readArtboardFile, readComponentFile } from '../../shared/components/index.js';

const DOCUMENT = {
  version: '2025-11-01',
  name: 'Tokens',
  sets: {
    base: {
      sources: [
        {
          chip: {
            height: { $type: 'dimension', $value: { value: 32, unit: 'px' } },
            backgroundColor: { $type: 'color', $value: { colorSpace: 'srgb', components: [0.2, 0.4, 0.9] } },
          },
        },
      ],
    },
  },
  resolutionOrder: [{ $ref: '#/sets/base' }],
} as unknown as ResolverDocument;

const errors = (text: string) =>
  readComponentFile(text, designSourceOf(new Resolver(DOCUMENT)))
    .problems.filter((problem) => problem.severity === 'error')
    .map((problem) => problem.message);

describe('#null on a size', () => {
  const root = (fields: string) => `component Chip\nFRAME Chip layoutMode=HORIZONTAL ${fields}\n`;

  it('is refused on width and on height, saying how the layer sizes itself', () => {
    assert.deepEqual(errors(root('width=#null')), [
      '"width=#null": a width cannot be cleared; to let the layer size itself, write layoutSizingHorizontal=HUG (or FILL)',
    ]);
    assert.deepEqual(errors(root('height=#null')), [
      '"height=#null": a height cannot be cleared; to let the layer size itself, write layoutSizingVertical=HUG (or FILL)',
    ]);
  });

  it('clears a limit', () => {
    assert.deepEqual(errors(root('minWidth=#null maxWidth=#null minHeight=#null maxHeight=#null')), []);
  });
});

describe('a bound size beside a sizing that lets the layer size itself', () => {
  it('is refused when the file binds it, naming both fields and the token', () => {
    assert.deepEqual(errors('component Chip\nFRAME Chip layoutMode=HORIZONTAL layoutSizingVertical=HUG height="{chip.height}"\n'), [
      'FRAME "Chip": "height" is bound to {chip.height} while layoutSizingVertical=HUG: a bound height is a fixed size; write layoutSizingVertical=HUG and drop the height token, or keep the token and drop HUG',
    ]);
    const fill = errors(
      'component Chip\nFRAME Chip layoutMode=HORIZONTAL {\n    FRAME Box layoutSizingHorizontal=FILL width="{chip.height}"\n}\n',
    );
    assert.deepEqual(fill, [
      'FRAME "Box": "width" is bound to {chip.height} while layoutSizingHorizontal=FILL: a bound width is a fixed size; write layoutSizingHorizontal=FILL and drop the width token, or keep the token and drop FILL',
    ]);
  });

  it('is refused when tokens= binds it, on a frame and on a text that sizes itself', () => {
    const text = `component Chip tokens="{chip}"
FRAME Chip layoutMode=HORIZONTAL layoutSizingVertical=HUG {
    TEXT Label tokens="{chip}" characters="Go" textAutoResize=WIDTH_AND_HEIGHT
}
`;
    assert.deepEqual(errors(text), [
      'FRAME "Chip": "height" is bound to {chip.height} while layoutSizingVertical=HUG: a bound height is a fixed size; write layoutSizingVertical=HUG and drop the height token, or keep the token and drop HUG',
      'TEXT "Label": "height" is bound to {chip.height} while textAutoResize=WIDTH_AND_HEIGHT: a bound height is a fixed size; write textAutoResize=WIDTH_AND_HEIGHT and drop the height token, or keep the token and write textAutoResize=NONE',
    ]);
  });

  it('is a fixed size the file says once: a bound size with FIXED sizing, or HUG on the other axis', () => {
    const text = `component Chip tokens="{chip}"
FRAME Chip layoutMode=HORIZONTAL layoutSizingHorizontal=HUG layoutSizingVertical=FIXED {
    TEXT Label tokens="{chip}" characters="Go" textAutoResize=NONE
}
`;
    assert.deepEqual(errors(text), []);
  });
});

describe('a frame that hugs an axis its children only fill', () => {
  const frame = (sizing: string, children: string) =>
    `component Chip\nFRAME Chip layoutMode=VERTICAL ${sizing} {\n${children
      .split('\n')
      .map((line) => `    ${line}`)
      .join('\n')}\n}\n`;

  it('is refused at the child, naming both layers and the axis', () => {
    assert.deepEqual(errors(frame('layoutSizingHorizontal=HUG', 'FRAME Face layoutMode=VERTICAL layoutSizingHorizontal=FILL')), [
      'FRAME "Face" fills the width of FRAME "Chip", which hugs it: a frame cannot hug children that only fill it; give "Chip" a fixed width, or a child a width of its own',
    ]);
    assert.deepEqual(errors(frame('layoutSizingVertical=HUG', 'FRAME A layoutSizingVertical=FILL\nFRAME B layoutSizingVertical=FILL')), [
      'FRAME "A", FRAME "B" fill the height of FRAME "Chip", which hugs it: a frame cannot hug children that only fill it; give "Chip" a fixed height, or a child a height of its own',
    ]);
  });

  it('is a size the file says once: a child that sizes the frame, a child out of the flow, or FILL on the other axis', () => {
    const fixed = 'FRAME Bar width=(literal)120 height=(literal)8';
    assert.deepEqual(errors(frame('layoutSizingHorizontal=HUG', `${fixed}\nFRAME Face layoutSizingHorizontal=FILL`)), []);
    assert.deepEqual(errors(frame('layoutSizingHorizontal=FIXED width=(literal)200', 'FRAME Face layoutSizingHorizontal=FILL')), []);
    assert.deepEqual(errors(frame('layoutSizingHorizontal=HUG', 'FRAME Face layoutSizingVertical=FILL')), []);
    assert.deepEqual(errors(frame('layoutSizingHorizontal=HUG', `${fixed}\nFRAME Badge layoutPositioning=ABSOLUTE width=(literal)20`)), []);
  });
});

/** The errors of a file with this one layer under a frame that fills nothing, as `line: message`. */
const inside = (line: string, properties = ''): string[] =>
  readComponentFile(
    `component Chip\n${properties}FRAME Chip layoutMode=HORIZONTAL {\n    ${line}\n}\n`,
    designSourceOf(new Resolver(DOCUMENT)),
  )
    .problems.filter((problem) => problem.severity === 'error')
    .map((problem) => `${problem.line}: ${problem.message}`);

describe('a literal size beside a sizing that lets the layer size itself', () => {
  const says = (what: string, size: string, value: number, auto: string): string[] => [
    `3: ${what}: "${size}" is (literal)${value} while ${auto}: a given ${size} is a fixed size; drop one of the two`,
  ];

  it('is refused on a frame and on a line, on either axis, at the line of the size', () => {
    assert.deepEqual(
      inside('FRAME Box width=(literal)200 layoutSizingHorizontal=FILL'),
      says('FRAME "Box"', 'width', 200, 'layoutSizingHorizontal=FILL'),
    );
    assert.deepEqual(
      inside('FRAME Box layoutMode=VERTICAL height=(literal)40 layoutSizingVertical=HUG'),
      says('FRAME "Box"', 'height', 40, 'layoutSizingVertical=HUG'),
    );
    assert.deepEqual(
      inside('LINE Rule width=(literal)200 layoutSizingHorizontal=FILL'),
      says('LINE "Rule"', 'width', 200, 'layoutSizingHorizontal=FILL'),
    );
  });

  it('is refused on a text that sizes itself, by its sizing or by textAutoResize', () => {
    const text = (fields: string) => inside(`TEXT Label characters="Go" ${fields}`);
    assert.deepEqual(
      text('width=(literal)200 layoutSizingHorizontal=HUG'),
      says('TEXT "Label"', 'width', 200, 'layoutSizingHorizontal=HUG'),
    );
    assert.deepEqual(
      text('width=(literal)200 textAutoResize=WIDTH_AND_HEIGHT'),
      says('TEXT "Label"', 'width', 200, 'textAutoResize=WIDTH_AND_HEIGHT'),
    );
    assert.deepEqual(text('height=(literal)20 textAutoResize=HEIGHT'), says('TEXT "Label"', 'height', 20, 'textAutoResize=HEIGHT'));
    assert.deepEqual(text('width=(literal)200 textAutoResize=HEIGHT'), []);
  });

  it('is refused as a height on a text that hugs its width, since it then hugs its height too', () => {
    const text = (fields: string) => inside(`TEXT Label characters="Go" layoutSizingHorizontal=HUG ${fields}`);
    for (const fixed of ['', ' layoutSizingVertical=FIXED'])
      assert.deepEqual(text(`height=(literal)80${fixed}`), [
        '3: TEXT "Label": "height" is (literal)80 while layoutSizingHorizontal=HUG: a text that hugs its width hugs its height too; drop one of the two',
      ]);
    assert.deepEqual(text('height="{chip.height}"'), [
      '3: TEXT "Label": "height" is bound to {chip.height} while layoutSizingHorizontal=HUG: a text that hugs its width hugs its height too; write layoutSizingHorizontal=HUG and drop the height token, or keep the token and drop HUG',
    ]);
    assert.deepEqual(inside('FRAME Box layoutMode=VERTICAL layoutSizingHorizontal=HUG height=(literal)80'), []);
  });

  it('is refused as FIXED alone, with no size, on an axis the text sizes itself on', () => {
    const text = (fields: string) => inside(`TEXT Label characters="Go" ${fields}`);
    assert.deepEqual(text('layoutSizingHorizontal=HUG layoutSizingVertical=FIXED'), [
      '3: TEXT "Label": layoutSizingVertical=FIXED while layoutSizingHorizontal=HUG: a text that hugs its width hugs its height too; drop one of the two',
    ]);
    for (const [fixed, auto] of [
      ['layoutSizingVertical', 'HEIGHT'],
      ['layoutSizingVertical', 'WIDTH_AND_HEIGHT'],
      ['layoutSizingHorizontal', 'WIDTH_AND_HEIGHT'],
    ])
      assert.deepEqual(text(`textAutoResize=${auto} ${fixed}=FIXED`), [
        `3: TEXT "Label": ${fixed}=FIXED while textAutoResize=${auto}: the text sizes itself there; drop one of the two`,
      ]);
    for (const fine of [
      'layoutSizingVertical=FIXED',
      'layoutSizingHorizontal=FILL layoutSizingVertical=FIXED',
      'layoutSizingHorizontal=HUG layoutSizingVertical=FILL',
      'textAutoResize=HEIGHT layoutSizingHorizontal=FIXED',
    ])
      assert.deepEqual(text(fine), [], fine);
    assert.deepEqual(inside('FRAME Box layoutMode=VERTICAL layoutSizingHorizontal=HUG layoutSizingVertical=FIXED'), []);
  });

  it('is refused as a sizing that is not what textAutoResize says, at the sizing', () => {
    const text = (fields: string, parent = 'layoutMode=HORIZONTAL') =>
      errors(`component Chip\nFRAME Chip ${parent} {\n    TEXT Label characters="Go" ${fields}\n}\n`);
    const both = ['layoutSizingHorizontal', 'layoutSizingVertical'];
    for (const [resize, sizing, why, axes] of [
      ['NONE', 'HUG', 'a text of a given size hugs nothing', both],
      ['WIDTH_AND_HEIGHT', 'FILL', 'a text that takes both sizes from its characters fills nothing', both],
      ['HEIGHT', 'HUG', 'only the height follows the characters, so the width hugs nothing', both.slice(0, 1)],
    ] as const)
      for (const axis of axes)
        assert.deepEqual(text(`textAutoResize=${resize} ${axis}=${sizing}`), [
          `TEXT "Label": ${axis}=${sizing} while textAutoResize=${resize}: ${why}; drop one of the two`,
        ]);
    assert.equal(text('textAutoResize=NONE layoutSizingHorizontal=HUG', '').length, 1);
    assert.equal(text('textAutoResize=HEIGHT layoutSizingHorizontal=HUG maxWidth=#null').length, 1);
    assert.equal(text('textAutoResize=NONE layoutSizingHorizontal=HUG visible=#false').length, 1);
    assert.equal(text('textAutoResize=HEIGHT layoutSizingHorizontal=HUG visible=#true').length, 1);
    for (const fine of [
      'textAutoResize=WIDTH_AND_HEIGHT layoutSizingHorizontal=HUG layoutSizingVertical=HUG',
      'textAutoResize=HEIGHT layoutSizingHorizontal=FILL layoutSizingVertical=HUG',
      'textAutoResize=HEIGHT layoutSizingVertical=FILL',
      'textAutoResize=NONE layoutSizingHorizontal=FILL layoutSizingVertical=FIXED',
      // Out of a flow, with a height that fills, or at a limit of its width, HEIGHT beside HUG settles in FigCraft.
      'textAutoResize=HEIGHT layoutSizingHorizontal=HUG maxWidth=(literal)200',
      'textAutoResize=HEIGHT layoutSizingHorizontal=HUG minWidth="{chip.height}"',
      'textAutoResize=HEIGHT layoutSizingHorizontal=HUG layoutSizingVertical=FILL',
      'textAutoResize=HEIGHT layoutSizingHorizontal=HUG layoutPositioning=ABSOLUTE',
      // Hidden, it settles on the second run, and a token may hide it.
      'textAutoResize=HEIGHT layoutSizingHorizontal=HUG visible=#false',
      'textAutoResize=WIDTH_AND_HEIGHT layoutSizingVertical=FILL visible=#false',
      'textAutoResize=WIDTH_AND_HEIGHT layoutSizingHorizontal=FILL visible="{chip.shown}"',
    ])
      assert.deepEqual(text(fine), [], fine);
    assert.deepEqual(text('textAutoResize=HEIGHT layoutSizingHorizontal=HUG', ''), []);
    const wired = (first: string) =>
      errors(
        `component Chip\nproperties {\n    BOOLEAN Shown default=${first}\n}\nFRAME Chip layoutMode=HORIZONTAL {\n    TEXT Label characters="Go" textAutoResize=WIDTH_AND_HEIGHT layoutSizingVertical=FILL visible=(property)Shown\n}\n`,
      );
    assert.equal(wired('#true').length, 1);
    assert.deepEqual(wired('#false'), []);
  });

  it('is refused on an instance of an artboard', () => {
    const file = readArtboardFile(
      'artboard Board\nFRAME Board layoutMode=HORIZONTAL {\n    INSTANCE Stage component=Panel width=(literal)200 layoutSizingHorizontal=FILL\n}\n',
    );
    assert.deepEqual(
      file.problems.map((problem) => `${problem.line}: ${problem.message}`),
      says('INSTANCE "Stage"', 'width', 200, 'layoutSizingHorizontal=FILL'),
    );
  });

  it('is refused in the member whose when turns the sizing on, and there only', () => {
    const file = readComponentFile(
      `component Chip
properties {
    VARIANT Size fixed free
}
guard free { is (input)Size free }
FRAME Chip layoutMode=HORIZONTAL {
    FRAME Box width=(literal)200 {
        when free layoutSizingHorizontal=FILL
    }
}
`,
    );
    assert.deepEqual(
      file.problems.map((problem) => [problem.line, problem.member]),
      [[7, 'Size=free']],
    );
  });
});

describe('FILL on a layer placed by hand', () => {
  it('is refused on either axis, in a flow and in a grid, naming both fields', () => {
    for (const sizing of ['layoutSizingHorizontal', 'layoutSizingVertical'])
      assert.deepEqual(inside(`FRAME Box layoutPositioning=ABSOLUTE ${sizing}=FILL`), [
        `3: FRAME "Box" has ${sizing}=FILL and layoutPositioning=ABSOLUTE: a layer placed by hand fills nothing; drop one of the two`,
      ]);
    const grid = `component Chip
FRAME Chip layoutMode=GRID {
    gridRowSizes { FLEX; }
    gridColumnSizes { FLEX; }
    TEXT Label characters="Go" layoutPositioning=ABSOLUTE layoutSizingHorizontal=FILL {
        grid row=0 column=0
    }
}
`;
    assert.deepEqual(errors(grid), [
      'TEXT "Label" has layoutSizingHorizontal=FILL and layoutPositioning=ABSOLUTE: a layer placed by hand fills nothing; drop one of the two',
    ]);
  });

  it('is accepted in the flow, and a layer placed by hand has a size of its own', () => {
    assert.deepEqual(inside('FRAME Box layoutPositioning=AUTO layoutSizingHorizontal=FILL'), []);
    assert.deepEqual(inside('FRAME Box layoutPositioning=ABSOLUTE width=(literal)20 layoutSizingHorizontal=FIXED'), []);
  });
});

describe('a size outside its own limits', () => {
  it('is refused under its minimum and over its maximum, at the size', () => {
    assert.deepEqual(inside('FRAME Box width=(literal)50 minWidth=(literal)100'), [
      '3: FRAME "Box": "width" is (literal)50 and "minWidth" is (literal)100: a width is not under its own minimum; change one of the two',
    ]);
    assert.deepEqual(inside('TEXT Label characters="Go" textAutoResize=NONE height=(literal)50 maxHeight=(literal)40'), [
      '3: TEXT "Label": "height" is (literal)50 and "maxHeight" is (literal)40: a height is not over its own maximum; change one of the two',
    ]);
  });

  it('is refused where the minimum is over the maximum, at the minimum', () => {
    assert.deepEqual(inside('FRAME Box minHeight=(literal)100 maxHeight=(literal)40'), [
      '3: FRAME "Box": "minHeight" is (literal)100 and "maxHeight" is (literal)40: a minimum is not over its maximum; change one of the two',
    ]);
  });

  it('is accepted at a limit, beside a token, which has a value for each mode, and beside a cleared limit', () => {
    assert.deepEqual(inside('FRAME Box width=(literal)50 minWidth=(literal)50 maxWidth=(literal)50'), []);
    assert.deepEqual(inside('FRAME Box height=(literal)50 minHeight="{chip.height}" maxHeight="{chip.height}"'), []);
    assert.deepEqual(inside('FRAME Box height="{chip.height}" minHeight=(literal)100'), []);
    assert.deepEqual(inside('FRAME Box width=(literal)50 minWidth=#null maxWidth=#null'), []);
    assert.deepEqual(inside('FRAME Box layoutSizingHorizontal=FILL minWidth=(literal)10 maxWidth=(literal)90'), []);
  });
});
