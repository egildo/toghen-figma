/**
 * One run gives the file, and a second run plans nothing: whatever changed between two versions of a file, in a set and
 * on an artboard. The files are made up. `randomEdits.test.ts` draws its changes; each kind that went wrong is here.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeFigcraft, type FakeFigcraft, type Layer as Held } from '../support/fakeFigcraft.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from '../support/figmaMock.js';
import { diffArtboard } from '../../shared/components/diff.js';
import type { Layer } from '../../shared/components/model.js';
import type { CompactReport } from '../../shared/components/index.js';
import { byAddress, planned, runFile, sendFiles } from './support.js';

// The nodes a test reads are the mock's, through the API the engine used.
type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const TARGETS = ['set', 'artboard'] as const;
type Target = (typeof TARGETS)[number];

/** The layers of a card, as a set of one member or as an artboard; a set may have `properties` beside its axis. */
const card = (target: Target, layers: string, properties = ''): string =>
  `${target === 'set' ? `component Card\nproperties {\n    VARIANT Tone calm\n${properties}}` : 'artboard Card'}
FRAME Card layoutMode=VERTICAL {
${layers}
}
`;

const write = (mock: FigmaMockHandle, target: Target, layers: string, properties?: string): Promise<CompactReport & { setId?: string }> =>
  runFile(mock, card(target, layers, properties), { allowBreaking: true }, target === 'set' ? 'card.component.kdl' : 'card.artboard.kdl');

const rootOf = (mock: FigmaMockHandle, target: Target, id: string): Node => {
  const top = mock.node(id) as Node;
  return target === 'set' ? top.children[0] : top;
};

/** The same file into a fake FigCraft: what the run said. */
const send = (fake: FakeFigcraft, target: Target, layers: string, properties?: string): Promise<string> =>
  sendFiles(
    fake,
    { [target === 'set' ? 'card.component.kdl' : 'card.artboard.kdl']: card(target, layers, properties) },
    '--allow-breaking',
  );
const heldRoot = (fake: FakeFigcraft): Held => {
  const top = fake.tabs[0].pages[0].children!.find((node) => node.name === 'Card')!;
  return top.type === 'COMPONENT_SET' ? top.children![0] : top;
};

const permutations = (names: string[]): string[][] =>
  names.length <= 1
    ? [names]
    : names.flatMap((name, at) => permutations([...names.slice(0, at), ...names.slice(at + 1)]).map((rest) => [name, ...rest]));

describe('the order of the layers after one run', () => {
  useFigmaMock();
  const frames = (names: string[]): string => names.map((name) => `    FRAME ${name}`).join('\n');
  const orderOf = (root: Node): string => root.children.map((node: Node) => node.name).join('');

  for (const target of TARGETS) {
    it(`is the file's for every order five layers may take, and a second run plans nothing: ${target}`, async () => {
      const mock = createFigmaMock().install();
      const first = await write(mock, target, frames(['A', 'B', 'C', 'D', 'E']));
      const root = rootOf(mock, target, first.setId!);
      const ids = new Set(root.children.map((node: Node) => node.id));
      for (const names of permutations(['A', 'B', 'C', 'D', 'E'])) {
        await write(mock, target, frames(names));
        assert.equal(orderOf(root), names.join(''), names.join(''));
        assert.deepEqual(planned(await write(mock, target, frames(names))), [], names.join(''));
        await write(mock, target, frames(['A', 'B', 'C', 'D', 'E']));
      }
      assert.deepEqual(new Set(root.children.map((node: Node) => node.id)), ids, 'every layer is the one made first');
    });
  }

  for (const target of TARGETS) {
    it(`is the file's in FigCraft too: ${target}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        await send(fake, target, frames(['A', 'B', 'C', 'D']));
        for (const names of permutations(['A', 'B', 'C', 'D'])) {
          await send(fake, target, frames(names));
          assert.equal(orderOf(heldRoot(fake)), names.join(''));
          assert.match(await send(fake, target, frames(names)), /Card: 0 steps/);
          await send(fake, target, frames(['A', 'B', 'C', 'D']));
        }
      } finally {
        await fake.close();
      }
    });
  }

  it('takes one move to send the first of fifty layers to the end, and one to bring it back', async () => {
    const mock = createFigmaMock().install();
    const names = Array.from({ length: 50 }, (_, at) => `Row${at}`);
    await write(mock, 'artboard', frames(names));
    assert.deepEqual(planned(await write(mock, 'artboard', frames([...names.slice(1), names[0]]))), ['MOVE_LAYER Row0']);
    assert.deepEqual(planned(await write(mock, 'artboard', frames(names))), ['MOVE_LAYER Row0']);
  });

  it('is compared in well under a second for two thousand layers that did not change', () => {
    const rows = Array.from({ length: 2000 }, (_, at): Layer => ({ kind: 'FRAME', address: `Row${at}`, fields: {}, children: [] }));
    const tree: Layer = { kind: 'FRAME', address: 'Board', fields: {}, children: rows };
    const held = rows.map((row, index) => ({
      id: String(index + 2),
      name: row.address,
      address: row.address,
      kind: 'FRAME' as const,
      index,
      parent: 'Board',
      receipt: {},
      reported: {},
    }));
    const root = { id: '1', name: 'Board', address: 'Board', kind: 'FRAME' as const, index: 0, receipt: {}, reported: {} };
    const started = performance.now();
    const steps = diffArtboard({ name: 'Board', tree } as never, {
      artboard: { id: '1', name: 'Board', layers: [root, ...held], unstamped: [] },
    });
    assert.ok(performance.now() - started < 1000, `${Math.round(performance.now() - started)} ms`);
    assert.deepEqual(steps, []);
  });
});

describe('a layer replaced by one of another kind', () => {
  useFigmaMock();
  const shape = (node: Held): string =>
    `${node.type} ${node.name}${node.children?.length ? ` (${node.children.map(shape).join(', ')})` : ''}`;

  for (const target of TARGETS) {
    it(`that holds no children leaves the layer the file moved out of the old one the node it was: ${target}`, async () => {
      const mock = createFigmaMock().install();
      const first = await write(
        mock,
        target,
        '    FRAME Box layoutMode=VERTICAL {\n        FRAME Inner layoutMode=VERTICAL {\n            FRAME Kept\n        }\n    }',
      );
      const root = rootOf(mock, target, first.setId!);
      const kept = byAddress(root).get('Kept')!.id;
      const now = '    LINE Box\n    FRAME After layoutMode=VERTICAL {\n        FRAME Kept\n    }';
      await write(mock, target, now);
      assert.deepEqual(
        root.children.map((node: Node) => `${node.type} ${node.name}`),
        ['LINE Box', 'FRAME After'],
      );
      assert.equal(root.children[1].children[0].id, kept);
      assert.deepEqual(planned(await write(mock, target, now)), []);
    });

    it(`does so in FigCraft: ${target}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        await send(fake, target, '    FRAME Box layoutMode=VERTICAL {\n        FRAME Kept\n        FRAME Gone\n    }');
        const kept = heldRoot(fake).children![0].children![0].id;
        const now = '    LINE Box\n    FRAME After layoutMode=VERTICAL {\n        FRAME Kept\n    }';
        await send(fake, target, now);
        assert.deepEqual(heldRoot(fake).children!.map(shape), ['LINE Box', 'FRAME After (FRAME Kept)']);
        assert.equal(heldRoot(fake).children![1].children![0].id, kept);
        assert.match(await send(fake, target, now), /Card: 0 steps/);
      } finally {
        await fake.close();
      }
    });

    it(`does not keep, in FigCraft, what the file dropped in a layer it moved out of one it removes: ${target}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        const nest = (inner: string): string => `    FRAME Moved layoutMode=VERTICAL {\n${inner}        FRAME Kept\n    }`;
        await send(fake, target, `    FRAME Gone layoutMode=VERTICAL {\n${nest('        FRAME Dropped\n')}\n    }`);
        await send(fake, target, nest(''));
        assert.deepEqual(heldRoot(fake).children!.map(shape), ['FRAME Moved (FRAME Kept)']);
        assert.match(await send(fake, target, nest('')), /Card: 0 steps/);
      } finally {
        await fake.close();
      }
    });
  }

  it('hands what it held to the new layer in FigCraft where the new kind holds children', async () => {
    const fake = await startFakeFigcraft();
    const text = (kind: string): string => `    ${kind} Box layoutMode=VERTICAL {\n        FRAME One\n        FRAME Two\n    }`;
    try {
      await send(fake, 'set', text('FRAME'));
      const ids = heldRoot(fake).children![0].children!.map((node) => node.id);
      for (const [kind, properties] of [
        ['SLOT', '    SLOT Box\n'],
        ['FRAME', ''],
      ]) {
        await send(fake, 'set', text(kind), properties);
        assert.deepEqual(heldRoot(fake).children!.map(shape), ['FRAME Box (FRAME One, FRAME Two)'], kind);
        assert.equal(heldRoot(fake).children![0].slot, kind === 'SLOT' ? 'Box' : undefined);
        assert.deepEqual(
          heldRoot(fake).children![0].children!.map((node) => node.id),
          ids,
        );
        assert.match(await send(fake, 'set', text(kind), properties), /Card: 0 steps/);
      }
    } finally {
      await fake.close();
    }
  });
});

describe('a wired field given a value of its own', () => {
  useFigmaMock();
  const PROPERTIES = '    BOOLEAN Show default=#true\n    TEXT Title default="Title"\n    INSTANCE_SWAP Icon default=Glyph\n';
  const wiredCard = (visible: string, characters: string, component: string): string => `    TEXT A characters=${characters}
    TEXT B characters=(property)Title
    FRAME C visible=${visible}
    FRAME D visible=(property)Show
    INSTANCE E component=${component}
    INSTANCE F component=(property)Icon`;
  const WIRED = wiredCard('(property)Show', '(property)Title', '(property)Icon');
  /** Each way to take the three layers off their properties: the values, and whether what a layer shows changes. */
  const OWN = {
    'other plain values': wiredCard('#false', '"Fixed"', 'Mark'),
    'the plain values they showed': wiredCard('#true', '"Title"', 'Glyph'),
    literals: wiredCard('(literal)#false', '(literal)"Fixed"', 'Mark'),
  };
  const glyphs = () => createFigmaMock().withComponent('Glyph').withComponent('Mark').install();

  for (const [what, own] of Object.entries(OWN)) {
    it(`leaves its property in one run, and the layers beside it as they are: ${what}`, async () => {
      const mock = glyphs();
      const { setId } = await write(mock, 'set', WIRED, PROPERTIES);
      const set = mock.node(setId!) as Node;
      const layers = byAddress(set.children[0]);
      const others = () => ['B', 'D', 'F'].map((name) => layers.get(name).componentPropertyReferences);
      const [held, defaults] = [JSON.stringify(others()), JSON.stringify(set.componentPropertyDefinitions)];
      await write(mock, 'set', own, PROPERTIES);
      for (const name of ['A', 'C', 'E']) assert.deepEqual(layers.get(name).componentPropertyReferences, {}, name);
      assert.equal(JSON.stringify(others()), held);
      assert.equal(JSON.stringify(set.componentPropertyDefinitions), defaults);
      assert.deepEqual(planned(await write(mock, 'set', own, PROPERTIES)), []);
      await write(mock, 'set', WIRED, PROPERTIES);
      for (const [name, other] of ['AB', 'CD', 'EF'])
        assert.deepEqual(layers.get(name).componentPropertyReferences, layers.get(other).componentPropertyReferences);
    });

    it(`does so in FigCraft too: ${what}`, async () => {
      const fake = await startFakeFigcraft();
      const sendAll = (layers: string): Promise<string> =>
        sendFiles(fake, {
          'glyph.component.kdl': 'component Glyph\nFRAME Glyph width=(literal)10 height=(literal)10\n',
          'mark.component.kdl': 'component Mark\nFRAME Mark width=(literal)12 height=(literal)12\n',
          'card.component.kdl': card('set', layers, PROPERTIES),
        });
      try {
        await sendAll(WIRED);
        const member = fake.tabs[0].pages[0].children!.find((top) => top.name === 'Card')!.children![0];
        const read = (names: string): unknown =>
          [...names].map((name) => {
            const {
              visible = true,
              characters,
              mainComponent,
              propertyReferences,
            } = member.children!.find((layer) => layer.name === name)!;
            return { visible, characters, mainComponent, propertyReferences };
          });
        const [held, defaults] = [structuredClone(read('BDF')), structuredClone(member.componentPropertyDefinitions)];
        await sendAll(own);
        for (const name of 'ACE')
          assert.deepEqual(Object.keys(member.children!.find((layer) => layer.name === name)!.propertyReferences ?? {}), [], name);
        assert.deepEqual(read('BDF'), held);
        assert.deepEqual(member.componentPropertyDefinitions, defaults);
        assert.match(await sendAll(own), /Card: 0 steps/);
      } finally {
        await fake.close();
      }
    });
  }

  it('leaves alone a wire a person added to a field the file does not write', async () => {
    const mock = glyphs();
    const own = wiredCard('(property)Show', '"Fixed"', '(property)Icon');
    const { setId } = await write(mock, 'set', WIRED, PROPERTIES);
    const layers = byAddress((mock.node(setId!) as Node).children[0]);
    const { visible } = layers.get('D').componentPropertyReferences;
    layers.get('A').componentPropertyReferences = { ...layers.get('A').componentPropertyReferences, visible };
    await write(mock, 'set', own, PROPERTIES);
    assert.deepEqual(layers.get('A').componentPropertyReferences, { visible });
  });
});

describe('a field that followed a token given a value', () => {
  useFigmaMock();
  const bound = 'width minHeight itemSpacing paddingLeft cornerRadius topLeftRadius strokeWeight strokeTopWeight'.split(' ');
  // An opacity's variable holds a percentage, and its literal a share of 1.
  const box = (value: string, visible: string): string =>
    `    FRAME Box layoutMode=HORIZONTAL ${bound.map((field) => `${field}=${value}`).join(' ')} ` +
    `opacity=${value.replace(/\d+$/, (percent) => String(Number(percent) / 100))} visible=${visible}`;

  for (const target of TARGETS)
    it(`lets its variable go, so a second run plans nothing: ${target}`, async () => {
      const mock = createFigmaMock()
        .withCollection('Demo', ['light'])
        .withVariable('Demo', 'space/md', 'FLOAT', { light: 16 })
        .withVariable('Demo', 'on', 'BOOLEAN', { light: true })
        .install();
      const { setId } = await write(mock, target, box('"{space.md}"', '"{on}"'));
      const node = byAddress(rootOf(mock, target, setId!)).get('Box');
      assert.equal(Object.keys(node.boundVariables).length, 14, 'four corners, four sides, and six fields');
      const own = box('(literal)20', '#false');
      await write(mock, target, own);
      assert.deepEqual(node.boundVariables, {});
      assert.deepEqual(planned(await write(mock, target, own)), []);
      await write(mock, target, box('"{space.md}"', '"{on}"'));
      assert.equal(Object.keys(node.boundVariables).length, 14);
    });

  // FigCraft leaves a variable on a field written with the very value it shows (measured 23 December 2026, 0.20.0 and 0.21.0).
  for (const target of TARGETS)
    it(`lets its variable go in FigCraft, also for the value the variable shows: ${target}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        fake.tabs[0].collections.push({ id: 'VariableCollectionId:1', name: 'Demo', modes: [{ id: 'm', name: 'light' }] });
        const variables = {
          md: ['number', 16],
          on: ['boolean', true],
          ink: ['color', { r: 1, g: 0, b: 0, a: 1 }],
          word: ['string', 'Hello'],
        };
        for (const [at, [name, [type, value]]] of Object.entries(variables).entries())
          fake.tabs[0].variables.push({
            id: `VariableID:${at + 1}`,
            name,
            resolvedType: String(type),
            description: '',
            collection: 'VariableCollectionId:1',
            values: { m: { type: String(type), value } },
          });
        const layers = (size: string, visible: string, ink: string, word: string, label: string): string => `${box(size, visible)} {
        fills ${ink}
        strokes ${ink}
    }
    TEXT Line characters=${word} fontSize=${size}
    INSTANCE Chip component=Chip width=${size} {
        set Label=${label}
    }`;
        const files = (text: string) => ({
          'chip.component.kdl':
            'component Chip\nproperties {\n    TEXT Label default="Chip"\n}\nFRAME Chip layoutMode=HORIZONTAL width="{md}" height=(literal)10 {\n    TEXT Name characters=(property)Label\n}\n',
          [target === 'set' ? 'card.component.kdl' : 'card.artboard.kdl']: card(target, text),
        });
        await sendFiles(fake, files(layers('"{md}"', '"{on}"', '"{ink}"', '"{word}"', '"{word}"')));
        const bound = (): number[] => heldRoot(fake).children!.map((node) => Object.keys(node.boundVariables ?? {}).length);
        assert.deepEqual(bound(), [16, 2, 2]);
        const own = files(layers('(literal)16', '#true', '(literal)"#ff0000"', '(literal)"Hello"', '"Hello"'));
        await sendFiles(fake, own);
        assert.deepEqual(bound(), [0, 0, 0]);
        assert.match(await sendFiles(fake, own), /Card: 0 steps/);
      } finally {
        await fake.close();
      }
    });

  for (const target of TARGETS)
    it(`is a corner's and a side's own beside a whole that follows one, made so or changed: ${target}`, async () => {
      const mock = createFigmaMock()
        .withCollection('Demo', ['light'])
        .withVariable('Demo', 'space/md', 'FLOAT', { light: 16 })
        .withVariable('Demo', 'space/sm', 'FLOAT', { light: 8 })
        .install();
      const parts = (whole: string): string =>
        `    FRAME Box cornerRadius="{space.${whole}}" topLeftRadius=(literal)4 strokeWeight="{space.${whole}}" strokeTopWeight=(literal)4`;
      for (const whole of ['md', 'sm']) {
        const { setId } = await write(mock, target, parts(whole));
        const node = byAddress(rootOf(mock, target, setId!)).get('Box');
        assert.equal(Object.keys(node.boundVariables).length, 6, 'three corners and three sides');
        assert.deepEqual([node.topLeftRadius, node.strokeTopWeight], [4, 4]);
        assert.deepEqual(planned(await write(mock, target, parts(whole))), [], whole);
      }
    });
});

describe('the modes and the cells after one run', () => {
  useFigmaMock();
  const start = (): FigmaMockHandle =>
    createFigmaMock().withCollection('Scale', ['default', 'small']).withCollection('State', ['rest', 'hover']).install();
  const fakeWithModes = async (): Promise<FakeFigcraft> => {
    const fake = await startFakeFigcraft();
    for (const [at, [name, ...modes]] of [
      ['Scale', 'default', 'small'],
      ['State', 'rest', 'hover'],
    ].entries()) {
      const id = `VariableCollectionId:${at + 1}`;
      fake.tabs[0].collections.push({ id, name, modes: modes.map((mode) => ({ id: `${id}/${mode}`, name: mode })) });
    }
    return fake;
  };

  const PINS: Array<[before: string, after: string, pinned: string[]]> = [
    ['Scale=small State=hover', 'Scale=small', ['small']],
    ['Scale=small', 'State=hover', ['hover']],
    ['Scale=small State=hover', 'Scale=default State=hover', ['default', 'hover']],
  ];
  for (const target of TARGETS) {
    it(`are the modes the file pins, and no other: ${target}`, async () => {
      for (const [before, after, pinned] of PINS) {
        const mock = start();
        await write(mock, target, `    FRAME A {\n        modes ${before}\n    }`);
        const { setId } = await write(mock, target, `    FRAME A {\n        modes ${after}\n    }`);
        const collections = await figma.variables.getLocalVariableCollectionsAsync();
        const nameOf = (id: string): string => collections.flatMap(({ modes }) => modes).find(({ modeId }) => modeId === id)!.name;
        const held = rootOf(mock, target, setId!).children[0].explicitVariableModes as Record<string, string>;
        assert.deepEqual(Object.values(held).map(nameOf).sort(), pinned, `${before} to ${after}`);
        assert.deepEqual(planned(await write(mock, target, `    FRAME A {\n        modes ${after}\n    }`)), []);
      }
    });

    it(`are the modes the file pins, and no other, in FigCraft: ${target}`, async () => {
      for (const [before, after, pinned] of PINS) {
        const fake = await fakeWithModes();
        try {
          await send(fake, target, `    FRAME A {\n        modes ${before}\n    }`);
          await send(fake, target, `    FRAME A {\n        modes ${after}\n    }`);
          const held = heldRoot(fake).children![0].variableModes as Record<string, string>;
          assert.deepEqual(
            Object.values(held)
              .map((id) => id.split('/')[1])
              .sort(),
            pinned,
            `${before} to ${after}`,
          );
          assert.match(await send(fake, target, `    FRAME A {\n        modes ${after}\n    }`), /Card: 0 steps/);
        } finally {
          await fake.close();
        }
      }
    });
  }

  /** A grid by its cells, a letter for each layer over the cells it is in and a dot for a free one: `AB/AC` is two rows of two. */
  const grid = (cells: string, name = 'Grid'): string => {
    const rows = cells.split('/');
    const layers = [...new Set(cells.replace(/[./]/g, ''))].sort().map((letter) => {
      const at = rows.flatMap((row, r) => [...row].flatMap((cell, c) => (cell === letter ? [[r, c]] : [])));
      const [[row, column], [lastRow, lastColumn]] = [at[0], at[at.length - 1]];
      const spans = [
        ['rowSpan', lastRow - row + 1],
        ['columnSpan', lastColumn - column + 1],
      ].flatMap(([span, count]) => (count === 1 ? [] : [` ${span}=${count}`]));
      return `        ${letter === 'T' ? 'TEXT T characters="t"' : `FRAME ${letter}`} {\n            grid row=${row} column=${column}${spans.join('')}\n        }`;
    });
    return `    FRAME ${name} layoutMode=GRID {
        gridRowSizes { ${rows.map(() => 'FLEX; ').join('')}}
        gridColumnSizes { ${[...rows[0]].map(() => 'FLEX; ').join('')}}
${layers.join('\n')}
    }`;
  };
  /** A grid's cells as `grid` takes them, read from the layers. */
  const cellsOf = (rows: number, columns: number, children: Array<{ name: string; at: number[] }>): string => {
    const out = Array.from({ length: rows }, () => Array.from({ length: columns }, () => '.'));
    for (const { name, at } of children)
      for (let row = at[0]; row < at[0] + at[2]; row++) for (let column = at[1]; column < at[1] + at[3]; column++) out[row][column] = name;
    return out.map((row) => row.join('')).join('/');
  };
  const inFigma = (node: Node): string =>
    cellsOf(
      node.gridRowCount,
      node.gridColumnCount,
      node.children.map((child: Node) => ({
        name: child.name,
        at: [child.gridRowAnchorIndex, child.gridColumnAnchorIndex, child.gridRowSpan, child.gridColumnSpan],
      })),
    );

  const GRIDS: Array<[what: string, before: string, after: string]> = [
    ['two that swap in a full grid', 'AB', 'BA'],
    ['four that go round in a full grid', 'AB/CD', 'BD/AC'],
    ['three that shift right', 'ABC.', '.ABC'],
    ['a span the file drops', 'AA/B.', 'A./B.'],
    ['a span that moves to the last column', 'AA./B..', 'B.A/...'],
    ['a span over what is in the way', 'AABC', 'BCAA'],
    ['spans that swap', 'AAB/CCB', 'BAA/BCC'],
    ['a new layer where another was', 'AB', 'AC/B.'],
    ['a new layer in place of one the file drops', 'AB', 'AC'],
    ['a column that goes', 'ABC', 'CA/B.'],
    ['a row that goes with what is in it', 'AB/CD', 'BA'],
    ['a column that comes', 'A/B', 'BA'],
    ['another kind of layer in the same cells', 'FG', 'TG'],
  ];
  for (const target of TARGETS) {
    it(`are the cells the file names: ${target}`, async () => {
      for (const [what, before, after] of GRIDS) {
        const mock = createFigmaMock().install();
        await write(mock, target, grid(before));
        const { setId } = await write(mock, target, grid(after));
        assert.equal(inFigma(rootOf(mock, target, setId!).children[0]), after, what);
        assert.deepEqual(planned(await write(mock, target, grid(after))), [], what);
      }
    });

    it(`are the cells the file names in FigCraft: ${target}`, async () => {
      for (const [what, before, after] of GRIDS) {
        const fake = await startFakeFigcraft();
        try {
          await send(fake, target, grid(before));
          await send(fake, target, grid(after));
          const node = heldRoot(fake).children![0];
          const at = ({ row, column, rowSpan, columnSpan }: Record<string, number>): number[] => [row, column, rowSpan, columnSpan];
          const children = node.children!.map(({ name, gridCell }) => ({ name, at: at(gridCell) }));
          assert.equal(cellsOf(node.layout.rowTracks.length, node.layout.columnTracks.length, children), after, what);
          assert.match(await send(fake, target, grid(after)), /Card: 0 steps/, what);
        } finally {
          await fake.close();
        }
      }
    });

    it(`are the cells the file names for a layer that goes from one grid to the same cell of another: ${target}`, async () => {
      const mock = createFigmaMock().install();
      await write(mock, target, `${grid('AB', 'One')}\n${grid('CD', 'Two')}`);
      const after = `${grid('CB', 'One')}\n${grid('AD', 'Two')}`;
      const { setId } = await write(mock, target, after);
      assert.deepEqual(rootOf(mock, target, setId!).children.map(inFigma), ['CB', 'AD']);
      assert.deepEqual(planned(await write(mock, target, after)), []);
    });
  }

  it('are where a person put one that the file only moves among its siblings, also when it moves another there', async () => {
    const mock = createFigmaMock().install();
    const { setId } = await write(mock, 'artboard', grid('AB.'));
    const node = (mock.node(setId!) as Node).children[0];
    node.children[1].setGridChildPosition(0, 2);
    const turned = (cells: string): string => grid(cells).replace(/( {8}FRAME A[^}]*\}\n)( {8}FRAME B[^}]*\})\n/, '$2\n$1');
    await write(mock, 'artboard', turned('AB.'));
    assert.deepEqual(
      node.children.map((child: Node) => child.name),
      ['B', 'A'],
    );
    assert.equal(inFigma(node), 'A.B');
    await assert.rejects(write(mock, 'artboard', grid('.BA')), /the cell is occupied/);
    assert.match(inFigma(node), /B$/);
  });

  it('are the cells the file names after a run that stopped on the way there, with nothing to settle by hand', async () => {
    for (const [what, before, after] of GRIDS)
      for (let nth = 1; ; nth++) {
        const mock = createFigmaMock().install();
        await write(mock, 'artboard', grid(before));
        mock.failOn('node.setGridChildPosition', nth);
        const stopped = await write(mock, 'artboard', grid(after)).then(
          () => false,
          () => true,
        );
        if (!stopped) break;
        const report = await write(mock, 'artboard', grid(after));
        assert.deepEqual(report.notes, [], `${what}, stopped at ${nth}`);
        assert.equal(inFigma((mock.node(report.setId!) as Node).children[0]), after, `${what}, stopped at ${nth}`);
        assert.deepEqual(planned(await write(mock, 'artboard', grid(after))), [], `${what}, stopped at ${nth}`);
      }
  });

  it('are for Figma to choose in a frame that is a grid there and that the file no longer calls one', async () => {
    for (const target of TARGETS) {
      const frames = (box: string, inside: string, beside: string): string => `    FRAME Box${box} {\n${inside}    }\n${beside}`;
      const tracks = '        gridRowSizes { FLEX; FLEX; }\n        gridColumnSizes { FLEX; FLEX; }\n';
      const mock = createFigmaMock().install();
      await write(mock, target, frames(' layoutMode=GRID', tracks, '    FRAME A\n'));
      const moved = frames('', '        FRAME A\n', '');
      const { setId } = await write(mock, target, moved);
      const box = byAddress(rootOf(mock, target, setId!)).get('Box');
      assert.deepEqual([box.layoutMode, box.children.map((child: Node) => child.name)], ['GRID', ['A']]);
      assert.deepEqual(planned(await write(mock, target, moved)), []);
    }
  });

  it('are for Figma to choose in a frame a person made a grid, whatever the file does in it', async () => {
    const box = (...names: string[]): string =>
      `    FRAME Box {\n${names.map((name) => (name === 'T' ? '        TEXT T characters="t"\n' : `        FRAME ${name}\n`)).join('')}    }`;
    const CHANGES: Array<[before: string, after: string]> = [
      [box(), box('A', 'B')],
      [box('A', 'B'), box('B', 'A')],
      [box('A', 'B'), box('B', 'A', 'C')],
      [box('A', 'B'), box('B', 'T')],
      [`${box('A', 'B')}\n    FRAME C`, box('B', 'C', 'A')],
    ];
    for (const target of TARGETS)
      for (const [before, after] of CHANGES)
        for (const placed of [false, true]) {
          const mock = createFigmaMock().install();
          const { setId } = await write(mock, target, before);
          const node = rootOf(mock, target, setId!).children[0];
          node.layoutMode = 'GRID';
          if (placed)
            node.children.forEach((child: Node, at: number) => {
              node.gridColumnCount = Math.max(node.gridColumnCount, at + 1);
              child.setGridChildPosition(0, at);
            });
          await write(mock, target, after);
          const names = [...after.matchAll(/^ {8}\w+ (\w)/gm)].map(([, name]) => name);
          assert.deepEqual(
            node.children.map((child: Node) => child.name),
            names,
          );
          assert.deepEqual(planned(await write(mock, target, after)), []);
        }
  });

  it("leaves a person's layer in its cell, and the layers the file moves where they were, when one is to go there", async () => {
    const mock = createFigmaMock().install();
    const { setId } = await write(mock, 'artboard', grid('AB.'));
    const node = (mock.node(setId!) as Node).children[0];
    const own = figma.createFrame();
    own.name = 'M';
    node.appendChild(own);
    assert.equal(inFigma(node), 'ABM');
    await assert.rejects(write(mock, 'artboard', grid('A.B')), /the cell is occupied/);
    assert.equal(inFigma(node), 'ABM');
  });
});

describe('a side’s weight given to a layer that had none', () => {
  useFigmaMock();
  const line = (weights = ''): string => `    FRAME Box${weights} {\n        strokes (literal)"#000000"\n    }`;
  const SIDES = ['strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight'];
  for (const target of TARGETS) {
    it(`leaves the other sides none, as on a layer made with it: ${target}`, async () => {
      const mock = createFigmaMock().install();
      const { setId } = await write(mock, target, line());
      const node = byAddress(rootOf(mock, target, setId!)).get('Box');
      await write(mock, target, line(' strokeBottomWeight=(literal)2'));
      assert.deepEqual(
        SIDES.map((side) => node[side]),
        [0, 0, 2, 0],
      );
      assert.deepEqual(planned(await write(mock, target, line(' strokeBottomWeight=(literal)2'))), []);
    });

    it(`does so in FigCraft: ${target}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        await send(fake, target, line());
        await send(fake, target, line(' strokeBottomWeight=(literal)2'));
        assert.deepEqual(heldRoot(fake).children![0].strokeSides, [0, 0, 2, 0]);
        assert.match(await send(fake, target, line(' strokeBottomWeight=(literal)2')), /Card: 0 steps/);
      } finally {
        await fake.close();
      }
    });
  }
});

describe('a size given to an axis that fills or hugs', () => {
  useFigmaMock();
  const box = (width = ''): string => `    FRAME Box layoutMode=HORIZONTAL layoutSizingHorizontal=FILL layoutSizingVertical=HUG${width}`;
  for (const target of TARGETS) {
    it(`leaves the sizing the file declares: ${target}`, async () => {
      const mock = createFigmaMock().install();
      const { setId } = await write(mock, target, box());
      const node = byAddress(rootOf(mock, target, setId!)).get('Box');
      await write(mock, target, box(' width=(literal)80 height=(literal)80'));
      assert.deepEqual([node.layoutSizingHorizontal, node.layoutSizingVertical], ['FILL', 'HUG']);
      assert.deepEqual(planned(await write(mock, target, box(' width=(literal)80 height=(literal)80'))), []);
    });

    it(`does so in FigCraft: ${target}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        await send(fake, target, box());
        await send(fake, target, box(' width=(literal)80 height=(literal)80'));
        assert.deepEqual(heldRoot(fake).children![0].sizing, { horizontal: 'fill', vertical: 'hug' });
        assert.match(await send(fake, target, box(' width=(literal)80 height=(literal)80')), /Card: 0 steps/);
      } finally {
        await fake.close();
      }
    });
  }
});

// FigCraft keeps a bound size fixed whatever sizing is written beside it (measured 23 December 2026, 0.20.0 and 0.21.0).
describe('a layer whose size followed a token and that is to size itself', () => {
  const frame = 'FRAME Box layoutMode=HORIZONTAL';
  const text = 'TEXT Box characters="One"';
  const edits: Array<[layer: string, sizes: string[], sizing: string]> = [
    ...['HUG', 'FILL'].flatMap((to): typeof edits => [
      [frame, ['width'], `layoutSizingHorizontal=${to}`],
      [frame, ['height'], `layoutSizingVertical=${to}`],
    ]),
    [text, ['width'], 'layoutSizingHorizontal=FILL'],
    [text, ['height'], 'layoutSizingVertical=HUG'],
    // A text that hugs across hugs down too.
    [text, ['width', 'height'], 'layoutSizingHorizontal=HUG'],
    [text, ['width', 'height'], 'textAutoResize=WIDTH_AND_HEIGHT'],
    [text, ['height'], 'textAutoResize=HEIGHT'],
  ];
  for (const [layer, sizes, sizing] of edits)
    it(`does so in FigCraft, and a second run plans nothing: ${layer.split(' ')[0]} ${sizing}`, async () => {
      const fake = await startFakeFigcraft();
      fake.tabs[0].collections.push({ id: 'VariableCollectionId:1', name: 'Demo', modes: [{ id: 'm', name: 'light' }] });
      const variable = { resolvedType: 'number', description: '', collection: 'VariableCollectionId:1' };
      fake.tabs[0].variables.push({ ...variable, id: 'VariableID:1', name: 'gap', values: { m: { type: 'number', value: 48 } } });
      try {
        await send(fake, 'artboard', `    ${layer} ${sizes.map((size) => `${size}="{gap}"`).join(' ')}`);
        await send(fake, 'artboard', `    ${layer} ${sizing}`);
        assert.deepEqual(heldRoot(fake).children![0].boundVariables ?? {}, {});
        assert.match(await send(fake, 'artboard', `    ${layer} ${sizing}`), /Card: 0 steps/);
      } finally {
        await fake.close();
      }
    });
});

// Measured 23 December 2026, 0.20.0 and 0.21.0: what a stroke is like is not listed on a layer with no stroke, nor a cell on
// a grid's child that is hidden or absolute, though FigCraft holds them; a text that hugs its width hugs its height too.
describe('what FigCraft holds and does not list', () => {
  const stroke = (join: string): string =>
    `    FRAME Box strokeWeight=(literal)3 strokeTopWeight=(literal)1 strokeAlign=CENTER strokeJoin=${join} {
        dashPattern (literal)4 (literal)2
    }`;
  const child = 'width=(literal)10 height=(literal)10 gridChildHorizontalAlign=CENTER gridChildVerticalAlign=MAX';
  const grid = (layer: string): string => `    FRAME Box layoutMode=GRID width=(literal)90 height=(literal)90 {
        gridRowSizes { FLEX; FLEX; }
        gridColumnSizes { FLEX; FLEX; }
        FRAME Dot ${child} ${layer} {
            grid row=1 column=1
        }
    }`;
  const files: Array<[what: string, layers: string, then?: string]> = [
    ['a stroke of a layer with none', stroke('ROUND'), stroke('BEVEL')],
    ['the cell of a hidden child', grid('visible=#false'), grid('visible=#true')],
    ['the cell of an absolute child', grid('layoutPositioning=ABSOLUTE'), grid('layoutPositioning=AUTO')],
    ['the height of a text that names no width', '    TEXT Box characters="One" layoutSizingVertical=FIXED'],
    ['a text that grows downwards and names no width', '    TEXT Box characters="One" textAutoResize=HEIGHT'],
  ];
  for (const target of TARGETS)
    for (const [what, first, then = first] of files)
      it(`plans nothing in a second run: ${what}: ${target}`, async () => {
        const fake = await startFakeFigcraft();
        try {
          for (const layers of [first, then, first]) {
            await send(fake, target, layers);
            assert.match(await send(fake, target, layers), /Card: 0 steps/);
          }
        } finally {
          await fake.close();
        }
      });
});

describe('a component a person moved into the set, before its members', () => {
  it('does not hide the set’s properties in FigCraft', async () => {
    const fake = await startFakeFigcraft();
    try {
      const layers = '    TEXT Label characters=(property)Title';
      const properties = '    TEXT Title default="One"\n';
      await send(fake, 'set', layers, properties);
      const set = fake.tabs[0].pages[0].children!.find((node) => node.name === 'Card')!;
      set.children!.unshift({ id: 9000, type: 'COMPONENT', name: 'Tone=bare', x: 0, y: 0, width: 10, height: 10, children: [] });
      assert.match(await send(fake, 'set', layers, properties), /"Tone=bare" .* was left alone/);
      assert.equal(set.children!.length, 2);
    } finally {
      await fake.close();
    }
  });
});

describe('a layer placed by its x and y that goes to another frame', () => {
  const dot = '        FRAME Dot x=(literal)7 y=(literal)9 rotation=15\n';
  const two = (inOne: string, inOther: string): string => `    FRAME One x=(literal)30 y=(literal)40 {
${inOne}    }
    FRAME Other x=(literal)200 y=(literal)300 rotation=30 {
${inOther}    }`;
  // FigCraft keeps the place such a layer has on the canvas, not the one in its parent (measured 23 December 2026, 0.20.0 and 0.21.0).
  it('is in FigCraft where the file puts it, and a second run plans nothing', async () => {
    const fake = await startFakeFigcraft();
    try {
      const file = (layers: string): Record<string, string> => ({
        'card.artboard.kdl': card('artboard', layers).replace(' layoutMode=VERTICAL', ''),
      });
      for (const layers of [two(dot, ''), two('', dot), two(dot, '')]) {
        await sendFiles(fake, file(layers));
        const [one, other] = heldRoot(fake).children!;
        const { x, y, rotation } = [...one.children!, ...other.children!][0];
        assert.deepEqual([x, y, rotation], [7, 9, 15]);
        assert.match(await sendFiles(fake, file(layers)), /Card: 0 steps/);
      }
    } finally {
      await fake.close();
    }
  });
});

describe('an instance that takes another component', () => {
  const PARTS = Object.fromEntries(
    ['Badge', 'Chip'].map((name) => [`${name.toLowerCase()}.component.kdl`, `component ${name}\nFRAME ${name} width=(literal)90\n`]),
  );
  for (const [how, properties, component] of [
    ['of its own', () => '', (name: string) => name],
    ['with the property it follows', (name: string) => `    INSTANCE_SWAP Icon default=${name}\n`, () => '(property)Icon'],
  ] as const)
    it(`keeps in FigCraft the variables of its layout grids: ${how}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        fake.tabs[0].collections.push({ id: 'VariableCollectionId:1', name: 'Demo', modes: [{ id: 'm', name: 'light' }] });
        const variable = { resolvedType: 'number', description: '', collection: 'VariableCollectionId:1' };
        fake.tabs[0].variables.push({ ...variable, id: 'VariableID:1', name: 'gap', values: { m: { type: 'number', value: 3 } } });
        for (const name of ['Badge', 'Chip']) {
          const layers = `    INSTANCE Part component=${component(name)} {
        layoutGrids { COLUMNS alignment=STRETCH count=(literal)4 gutterSize="{gap}" offset=(literal)0; }
    }`;
          const files = { ...PARTS, 'card.component.kdl': card('set', layers, properties(name)) };
          await sendFiles(fake, files, '--allow-breaking');
          assert.deepEqual(heldRoot(fake).children![0].boundVariables, { 'layoutGrids/0/gutter': 'VariableID:1' });
          assert.match(await sendFiles(fake, files), /Card: 0 steps/);
        }
      } finally {
        await fake.close();
      }
    });
});

describe('an instance whose component someone deleted and a run makes again', () => {
  useFigmaMock();
  const DOT = 'component Dot\nproperties {\n    VARIANT Size small large\n}\nFRAME Dot width=(literal)8\n';
  for (const [how, properties, layer] of [
    ['its own', '', '    INSTANCE Mark component=Dot'],
    ['a property', '    INSTANCE_SWAP Icon default=Dot\n', '    INSTANCE Mark component=(property)Icon opacity=(literal)0.5'],
  ]) {
    it(`takes the new one in one run, in Figma: ${how}`, async () => {
      const mock = createFigmaMock().install();
      const dot = await runFile(mock, DOT);
      const { setId } = await write(mock, 'set', layer, properties);
      (mock.node(dot.setId!) as Node).remove();
      const again = await runFile(mock, DOT);
      const report = await write(mock, 'set', layer, properties);
      assert.deepEqual(report.notes, []);
      const mark = byAddress(rootOf(mock, 'set', setId!)).get('Mark') as Node;
      assert.equal((await mark.getMainComponentAsync()).parent.id, again.setId);
      assert.equal(mark.componentPropertyReferences?.mainComponent !== undefined, how === 'a property', 'wired as it was');
      assert.deepEqual(planned(await write(mock, 'set', layer, properties)), []);
    });

    it(`takes the new one in one run, in FigCraft: ${how}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        const files = { 'dot.component.kdl': DOT, 'card.component.kdl': card('set', layer, properties) };
        await sendFiles(fake, files);
        const shapes = fake.tabs[0].pages[0].children!;
        shapes.splice(
          shapes.findIndex((node) => node.name === 'Dot'),
          1,
        );
        assert.doesNotMatch(await sendFiles(fake, files), /changed in Figma/);
        const dot = shapes.find((node) => node.name === 'Dot')!;
        const mark = heldRoot(fake).children![0];
        assert.equal(mark.mainComponent, dot.children![0].id);
        assert.equal(mark.propertyReferences?.mainComponent, how === 'a property' ? 'Icon' : undefined, 'wired as it was');
        assert.match(await sendFiles(fake, files), /Card: 0 steps/);
      } finally {
        await fake.close();
      }
    });
  }
});

// In FigCraft a component given to a wired instance is the property's new default where its component has no other member, and
// a new default leaves, in a set of several, an instance that shows another variant (measured 24 December 2026, 0.20.0 and 0.21.0).
describe('an instance that follows a property and shows a variant of its own', () => {
  const PARTS = Object.fromEntries(
    ['Dot', 'Star'].map((name) => [
      `${name.toLowerCase()}.component.kdl`,
      `component ${name}\nproperties {\n    VARIANT Size small large\n}\nFRAME ${name} width=(literal)8\n`,
    ]),
  );
  const files = (axis: string, name: string, size: string): Record<string, string> => ({
    ...PARTS,
    'card.component.kdl': card(
      'set',
      `    INSTANCE Mark component=(property)Icon {\n        set Size=${size}\n    }\n    INSTANCE Other component=(property)Icon`,
      `${axis}    INSTANCE_SWAP Icon default=${name}\n`,
    ),
  });
  const cases: Array<[what: string, last: [name: string, size: string], next: [name: string, size: string], gone?: string]> = [
    ['the file gives it another', ['Dot', 'small'], ['Dot', 'large']],
    ['the property has a new default', ['Dot', 'large'], ['Star', 'large']],
    ['its component was deleted', ['Dot', 'large'], ['Dot', 'large'], 'Dot'],
  ];
  for (const [where, axis] of [
    ['one member', ''],
    ['two members', '    VARIANT Weight thin bold\n'],
  ])
    for (const [what, last, next, gone] of cases)
      it(`shows it after one run in FigCraft, where ${what}: ${where}`, async () => {
        const fake = await startFakeFigcraft();
        try {
          await sendFiles(fake, files(axis, ...last));
          const shapes = fake.tabs[0].pages[0].children!;
          if (gone)
            shapes.splice(
              shapes.findIndex((node) => node.name === gone),
              1,
            );
          await sendFiles(fake, files(axis, ...next), '--allow-breaking');
          const [small, large] = shapes.find((node) => node.name === next[0])!.children!;
          for (const { children, componentPropertyDefinitions } of shapes.find((node) => node.name === 'Card')!.children!) {
            assert.deepEqual(
              children!.map((node) => node.mainComponent),
              [large.id, small.id],
            );
            assert.deepEqual(
              children!.map((node) => node.propertyReferences?.mainComponent),
              ['Icon', 'Icon'],
            );
            assert.equal(componentPropertyDefinitions.Icon.default, small.id);
          }
          assert.match(await sendFiles(fake, files(axis, ...next)), /Card: 0 steps/);
        } finally {
          await fake.close();
        }
      });
});

// FigCraft turns a layer about its middle, and a text that hugs grows from the side it is aligned to (measured 23 December
// 2026, 0.20.0 and 0.21.0).
describe('a layer placed by its x and y that is turned, or whose words change', () => {
  const text = (words: string, more = ''): string =>
    `    TEXT Box characters=${words} textAlignHorizontal=CENTER${more} layoutPositioning=ABSOLUTE x=(literal)120 y=(literal)30`;
  const frame = (more = ''): string =>
    `    FRAME Box width=(literal)50 height=(literal)20${more} layoutPositioning=ABSOLUTE x=(literal)120 y=(literal)30`;
  const title = (words: string): string => `    TEXT Title default="${words}"\n`;
  const changes: Array<[what: string, target: Target, from: [string, string?], to: [string, string?]]> = [
    ['is turned', 'artboard', [frame()], [frame(' rotation=15')]],
    ['has other words', 'artboard', [text('"One"')], [text('"One and two"')]],
    ['has larger ones', 'artboard', [text('"One"')], [text('"One"', ' fontSize=(literal)30')]],
    [
      'follows a property with other words',
      'set',
      [text('(property)Title'), title('One')],
      [text('(property)Title'), title('One and two')],
    ],
  ];
  for (const [what, target, from, to] of changes)
    it(`stays in FigCraft where the file puts it, and a second run plans nothing: ${what}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        for (const [layers, properties] of [from, to]) {
          await send(fake, target, layers, properties);
          const { x, y } = heldRoot(fake).children![0];
          assert.deepEqual([x, y], [120, 30]);
          assert.match(await send(fake, target, layers, properties), /Card: 0 steps/);
        }
      } finally {
        await fake.close();
      }
    });

  for (const [what, before, after] of [
    ['it is turned', frame(), frame(' rotation=15')],
    ['its words change', text('"One"'), text('"One and two"')],
  ])
    it(`stays in FigCraft where a person put it: ${what}`, async () => {
      const fake = await startFakeFigcraft();
      try {
        await send(fake, 'artboard', before);
        heldRoot(fake).children![0].x = 60;
        assert.match(await send(fake, 'artboard', after), /"x" was changed in Figma .* left as it is/);
        assert.equal(heldRoot(fake).children![0].x, 60);
      } finally {
        await fake.close();
      }
    });
});
