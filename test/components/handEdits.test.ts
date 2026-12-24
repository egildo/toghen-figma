/**
 * A field a person changed in Figma is kept, and noted on every run, whatever else the file changes on its layer in the
 * same run. The files are made up.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeFigcraft, type Layer as Held } from '../support/fakeFigcraft.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from '../support/figmaMock.js';
import { reportedOf } from '../../main/components/receipt.js';
import { byAddress, planned, runFile, sendFiles } from './support.js';

// The nodes a test reads are the mock's, through the API the engine used.
type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A field of a layer: what the file says of it, what it says next, and what a person sets it to. */
type Fields = Record<string, [before: string, after: string, hand: unknown]>;

const LAYERS: Record<string, Fields> = {
  'FRAME Bar': {
    layoutMode: ['HORIZONTAL', 'VERTICAL', 'VERTICAL'],
    layoutSizingHorizontal: ['FILL', 'FIXED', 'FIXED'],
    layoutSizingVertical: ['HUG', 'FIXED', 'FIXED'],
    minHeight: ['(literal)44', '(literal)50', 60],
    minWidth: ['(literal)10', '(literal)12', 14],
    cornerRadius: ['(literal)8', '(literal)10', 20],
    topLeftRadius: ['(literal)2', '(literal)3', 21],
    topRightRadius: ['"{space.md}"', '(literal)4', 22],
    strokeWeight: ['(literal)1', '(literal)2', 23],
    strokeTopWeight: ['(literal)3', '(literal)4', 24],
    strokeLeftWeight: ['"{space.md}"', '(literal)5', 25],
    strokeAlign: ['OUTSIDE', 'CENTER', 'INSIDE'],
    paddingLeft: ['(literal)4', '(literal)5', 26],
    opacity: ['(literal)0.5', '(literal)0.25', 0.75],
  },
  'FRAME Box': {
    width: ['(literal)100', '(literal)120', 0],
    height: ['(literal)40', '(literal)50', 0],
    // The file can say nothing else beside a width.
    layoutSizingHorizontal: ['FIXED', 'FIXED', 'FILL'],
    cornerRadius: ['"{space.md}"', '(literal)10', 20],
    opacity: ['(literal)0.5', '(literal)0.25', 0.75],
  },
  'TEXT Name': {
    characters: ['"One"', '"Two"', 'Mine'],
    fontSize: ['(literal)12', '(literal)14', 30],
    letterSpacing: ['(literal)1', '(literal)2', { unit: 'PIXELS', value: 3 }],
    textAlignHorizontal: ['CENTER', 'LEFT', 'RIGHT'],
    layoutSizingHorizontal: ['FILL', 'HUG', 'FIXED'],
    opacity: ['(literal)0.5', '(literal)0.25', 0.75],
  },
  'INSTANCE Tag component=Badge': {
    'set Kind': ['plain', 'tag', 'tag'],
    'set Label': ['"One"', '"Two"', 'Mine'],
    'set Dot': ['#true', '#false', false],
    layoutSizingHorizontal: ['FILL', 'HUG', 'FIXED'],
    opacity: ['(literal)0.5', '(literal)0.25', 0.75],
  },
};

const BADGE = (name: string, wide: number): string => `component ${name}
properties {
    VARIANT Kind plain tag
    TEXT Label default="${name}"
    BOOLEAN Dot default=#true
}
guard tag { is (input)Kind tag }
FRAME Root layoutMode=HORIZONTAL opacity=(literal)0.9 {
    TEXT Label characters=(property)Label
    FRAME Dot visible=(property)Dot width=(literal)${wide}
    when tag opacity=(literal)0.8
}
`;
const nameOf = (what: string): string => what.split(' ')[1];
/** The layer in a set or on an artboard, each field at `before` but those `changed`, which are at `after`. */
const card = (target: string, what: string, changed: string[] = [], line = what): string => {
  const said = Object.entries(LAYERS[what]).map(([field, [before, after]]) => [field, changed.includes(field) ? after : before]);
  const [set, own] = [said.filter(([field]) => field.startsWith('set ')), said.filter(([field]) => !field.startsWith('set '))];
  const inside = [
    ...(set.length > 0 ? [`set ${set.map(([field, value]) => `${field.slice(4)}=${value}`).join(' ')}`] : []),
    // FigCraft reports no weight of a stroke that is not there.
    ...(what.startsWith('FRAME') ? ['strokes (literal)"#000000"'] : []),
  ].map((child) => ` {\n        ${child}\n    }`);
  return `${target === 'set' ? 'component Card\nproperties {\n    VARIANT Tone calm\n}' : 'artboard Card'}
FRAME Card layoutMode=VERTICAL {
    ${line} ${own.map(([field, value]) => `${field}=${value}`).join(' ')}${inside.join('')}
}
`;
};
const fileOf = (target: string): string => `card.${target === 'set' ? 'component' : 'artboard'}.kdl`;

/** Every two fields of a layer: the one a person changes, and the one the file does. */
const pairs = (fields: Fields): Array<[hand: string, file: string]> =>
  Object.keys(fields).flatMap((hand) =>
    Object.keys(fields).flatMap((file): Array<[string, string]> => (hand === file ? [] : [[hand, file]])),
  );

describe('a field changed by hand while the file changes another of its layer', () => {
  useFigmaMock();
  const start = async (): Promise<FigmaMockHandle> => {
    const mock = createFigmaMock().withCollection('Demo', ['light']).withVariable('Demo', 'space/md', 'FLOAT', { light: 16 }).install();
    await runFile(mock, BADGE('Badge', 10));
    await runFile(mock, BADGE('Chip', 20));
    return mock;
  };
  const edit = (node: Node, field: string, to: unknown): void => {
    if (field.startsWith('set ')) {
      const key = Object.keys(node.componentProperties).find((name) => name.split('#')[0] === field.slice(4))!;
      node.setProperties({ [key]: to });
    } else if (field === 'width') node.resize(200, node.height);
    else if (field === 'height') node.resize(node.width, 200);
    else {
      if (field.includes('Radius') || field.includes('Weight')) node.setBoundVariable(field, null);
      // The mock takes a side's own weight from a script only while the stroke is inside.
      const align = node.strokeAlign;
      if (field.includes('Weight')) node.strokeAlign = 'INSIDE';
      node[field] = to;
      if (field.includes('Weight')) node.strokeAlign = align;
    }
  };
  const drifted = (report: { notes: string[] }): string[] =>
    report.notes.flatMap((note) => /: "([^"]+)" was changed in Figma since Toghen wrote it, and was left/.exec(note)?.[1] ?? []);

  /** What a layer shows of a field: a corner's or a side's own value for the field that sets them all, which the file may give one of. */
  const shows = async (node: Node, field: string): Promise<unknown> => {
    const part = { cornerRadius: 'bottomLeftRadius', strokeWeight: 'strokeBottomWeight' }[field] ?? field;
    return (await reportedOf(node, [part]))[part];
  };

  for (const target of ['set', 'artboard'])
    for (const [what, fields] of Object.entries(LAYERS))
      it(`stays as it is, and is noted on that run and on the next: ${what}, ${target}`, async () => {
        const mock = await start();
        for (const [hand, file] of pairs(fields)) {
          const tell = `${hand} by hand, ${file} in the file`;
          const { setId } = await runFile(mock, card(target, what), {}, fileOf(target));
          const top = mock.node(setId!) as Node;
          const node = byAddress(target === 'set' ? top.children[0] : top).get(nameOf(what));
          edit(node, hand, fields[hand][2]);
          const mine = await shows(node, hand);
          const changed = card(target, what, [file]);
          assert.ok(drifted(await runFile(mock, changed, {}, fileOf(target))).includes(hand), tell);
          assert.deepEqual(await shows(node, hand), mine, tell);
          const again = await runFile(mock, changed, {}, fileOf(target));
          assert.ok(drifted(again).includes(hand), tell);
          assert.deepEqual(planned(again), [], tell);
          top.remove();
        }
      });

  for (const target of ['set', 'artboard']) {
    /** The card with its instance of `component`, sent: the report, and the instance as it is now. */
    const send = async (mock: FigmaMockHandle, component: string) => {
      const what = 'INSTANCE Tag component=Badge';
      const report = await runFile(mock, card(target, what, [], what.replace('Badge', component)), {}, fileOf(target));
      const top = mock.node(report.setId!) as Node;
      return { report, node: byAddress(target === 'set' ? top.children[0] : top).get('Tag') as Node };
    };
    const values = (node: Node): Record<string, unknown> =>
      Object.fromEntries(
        Object.entries(node.componentProperties as ComponentProperties).map(([key, { value }]) => [key.split('#')[0], value]),
      );

    it(`has the file's values on an instance whose component the file changes, and nothing to write after: ${target}`, async () => {
      const mock = await start();
      await send(mock, 'Badge');
      const { node } = await send(mock, 'Chip');
      assert.equal((await node.getMainComponentAsync()).parent.name, 'Chip');
      assert.deepEqual(values(node), { Kind: 'plain', Label: 'One', Dot: true });
      const { report } = await send(mock, 'Chip');
      assert.deepEqual([planned(report), report.notes], [[], []]);
    });

    it(`stays as it is on an instance whose component the file changes, and is noted: ${target}`, async () => {
      for (const [hand, [, , to]] of Object.entries(LAYERS['INSTANCE Tag component=Badge'])) {
        const mock = await start();
        const { node } = await send(mock, 'Badge');
        edit(node, hand, to);
        const mine = await shows(node, hand);
        for (const time of ['that run', 'the next']) {
          const { report } = await send(mock, 'Chip');
          // The variant a person chose brought its own opacity, which the two variants of a badge hold differently.
          assert.deepEqual(drifted(report), hand === 'set Kind' ? ['opacity', hand] : [hand], `${hand}, ${time}`);
          assert.deepEqual(await shows(node, hand), mine, `${hand}, ${time}`);
          if (time === 'the next') assert.deepEqual(planned(report), [], hand);
        }
      }
    });
  }

  it('leaves the file its own fields on an instance whose variant is another in the run, whoever chose it', async () => {
    const pill = (name: string, tag: string): string => `component ${name}
properties {
    VARIANT Kind plain tag
}
guard tag { is (input)Kind tag }
FRAME ${name} width=(literal)60 height=(literal)20 {
    when tag opacity=(literal)${tag}
}
`;
    const file = (component: string, kind: string): string =>
      `artboard Card\nFRAME Card {\n    INSTANCE One component=${component} opacity=(literal)0.5 minWidth=(literal)8 {\n        set Kind=${kind}\n    }\n}\n`;
    for (const [what, component, kind, hand] of [
      ['the file, by its property', 'Tinted', 'tag', undefined],
      ['a person, kept across a swap', 'Tinted', 'plain', 'tag'],
    ] as const) {
      const mock = createFigmaMock().install();
      // The two variants of the first are alike, and those of the second are not.
      await runFile(mock, pill('Even', '1'));
      await runFile(mock, pill('Tinted', '0.8'));
      const from = hand ? 'Even' : 'Tinted';
      const { setId } = await runFile(mock, file(from, 'plain'), {}, 'card.artboard.kdl');
      const [one] = (mock.node(setId!) as Node).children;
      if (hand) one.setProperties({ Kind: hand });
      await runFile(mock, file(component, kind), {}, 'card.artboard.kdl');
      assert.deepEqual([one.componentProperties.Kind.value, one.opacity], ['tag', 0.5], what);
      const next = await runFile(mock, file(component, kind), {}, 'card.artboard.kdl');
      assert.deepEqual([planned(next), drifted(next)], [[], hand ? ['set Kind'] : []], what);
    }
  });

  it('leaves the variant a person chose, which the file does not say, on an instance whose component the file changes', async () => {
    const mock = await start();
    const file = (component: string): string => `artboard Card\nFRAME Card {\n    INSTANCE Tag component=${component}\n}\n`;
    const { setId } = await runFile(mock, file('Badge'), {}, 'card.artboard.kdl');
    const [instance] = (mock.node(setId!) as Node).children;
    instance.setProperties({ Kind: 'tag' });
    await runFile(mock, file('Chip'), {}, 'card.artboard.kdl');
    const main = await instance.getMainComponentAsync();
    assert.deepEqual([main.parent.name, main.name], ['Chip', 'Kind=tag']);
  });

  it('shows the default of the component the file changes to where no one chose a variant, in both targets', async () => {
    const pill = (name: string, kinds: string): string =>
      `component ${name}\nproperties {\n    VARIANT Kind ${kinds}\n}\nFRAME ${name} width=(literal)60 height=(literal)20\n`;
    const [even, odd] = [pill('Even', 'plain tag'), pill('Odd', 'tag plain')];
    const file = (component: string): string => `artboard Card\nFRAME Card {\n    INSTANCE One component=${component}\n}\n`;
    const mock = createFigmaMock().install();
    for (const text of [even, odd]) await runFile(mock, text);
    await runFile(mock, file('Even'), {}, 'card.artboard.kdl');
    const { setId } = await runFile(mock, file('Odd'), {}, 'card.artboard.kdl');
    assert.equal((mock.node(setId!) as Node).children[0].componentProperties.Kind.value, 'tag');
    const fake = await startFakeFigcraft();
    try {
      const send = (component: string): Promise<string> =>
        sendFiles(fake, { 'even.component.kdl': even, 'odd.component.kdl': odd, 'card.artboard.kdl': file(component) });
      await send('Even');
      await send('Odd');
      const card = fake.tabs[0].pages[0].children!.find(({ name }) => name === 'Card')!;
      const shown = fake.tabs[0].pages[0].children!.flatMap(({ children }) => children ?? []);
      assert.equal(shown.find(({ id }) => id === card.children![0].mainComponent)?.name, 'Kind=tag');
    } finally {
      await fake.close();
    }
  });

  // What a FigCraft command takes with it beyond the field it writes: the layer, what the file changes, what a person
  // changed, how, and where the file shows it.
  const IN_FIGCRAFT: Array<[what: string, file: string, hand: string, edit: (node: Held) => unknown, read: (node: Held) => unknown]> = [
    [
      'FRAME Bar',
      'topLeftRadius',
      'cornerRadius',
      (n) => Object.assign(n, { cornerRadius: [2, 16, 20, 20] }),
      (n) => n.cornerRadius.slice(2),
    ],
    ['FRAME Bar', 'cornerRadius', 'topLeftRadius', (n) => Object.assign(n, { cornerRadius: [21, 16, 8, 8] }), (n) => n.cornerRadius[0]],
    [
      'FRAME Bar',
      'cornerRadius',
      'topRightRadius',
      (n) => Object.assign(n.boundVariables, { topRightRadius: undefined }),
      (n) => n.boundVariables.topRightRadius,
    ],
    [
      'FRAME Bar',
      'strokeTopWeight',
      'strokeWeight',
      (n) => Object.assign(n, { strokeSides: [3, 23, 23, 16] }),
      (n) => n.strokeSides.slice(1, 3),
    ],
    ['FRAME Bar', 'strokeWeight', 'strokeTopWeight', (n) => Object.assign(n, { strokeSides: [24, 1, 1, 16] }), (n) => n.strokeSides[0]],
    ['FRAME Bar', 'strokeTopWeight', 'strokeAlign', (n) => Object.assign(n, { strokeAlign: 'center' }), (n) => n.strokeAlign],
    ['FRAME Box', 'width', 'layoutSizingHorizontal', (n) => Object.assign(n.sizing, { horizontal: 'fill' }), (n) => n.sizing.horizontal],
    ['INSTANCE Tag component=Badge', 'set Kind', 'opacity', (n) => Object.assign(n, { opacity: 0.75 }), (n) => n.opacity],
    [
      'INSTANCE Tag component=Badge',
      'set Kind',
      'layoutSizingHorizontal',
      (n) => Object.assign(n.sizing, { horizontal: 'fixed' }),
      (n) => n.sizing.horizontal,
    ],
  ];
  it('stays as it is in FigCraft on a corner and a side the file gives no value, when the file changes another', async () => {
    const fake = await startFakeFigcraft();
    const send = (value: number): Promise<string> =>
      sendFiles(fake, {
        'card.artboard.kdl': `artboard Card\nFRAME Card topLeftRadius=(literal)${value} strokeTopWeight=(literal)${value} {\n    strokes (literal)"#000000"\n}\n`,
      });
    try {
      await send(2);
      const node = fake.tabs[0].pages[0].children![0];
      assert.deepEqual(
        [node.cornerRadius, node.strokeSides],
        [
          [2, 0, 0, 0],
          [2, 0, 0, 0],
        ],
      );
      Object.assign(node, { cornerRadius: [2, 0, 5, 0], strokeSides: [2, 0, 5, 0] });
      await send(3);
      assert.deepEqual(
        [node.cornerRadius, node.strokeSides],
        [
          [3, 0, 5, 0],
          [3, 0, 5, 0],
        ],
      );
    } finally {
      await fake.close();
    }
  });

  it('stays as it is where a stroke is aligned and the file does not say, when the file changes a side of it', async () => {
    const file = (sides: string): string => `artboard Card\nFRAME Card ${sides} {\n    strokes (literal)"#000000"\n}\n`;
    const [first, second] = [file('strokeTopWeight=(literal)2'), file('strokeTopWeight=(literal)3 strokeLeftWeight=(literal)1')];
    const mock = await start();
    const node = mock.node((await runFile(mock, first, {}, 'card.artboard.kdl')).setId!) as Node;
    assert.equal(node.strokeAlign, 'INSIDE');
    node.strokeAlign = 'CENTER';
    await runFile(mock, second, {}, 'card.artboard.kdl');
    assert.deepEqual([node.strokeAlign, node.strokeTopWeight, node.strokeLeftWeight], ['CENTER', 3, 1]);
    const fake = await startFakeFigcraft();
    try {
      await sendFiles(fake, { 'card.artboard.kdl': first });
      const held = fake.tabs[0].pages[0].children![0];
      assert.equal(held.strokeAlign, 'inside');
      held.strokeAlign = 'center';
      await sendFiles(fake, { 'card.artboard.kdl': second });
      assert.deepEqual([held.strokeAlign, held.strokeSides], ['center', [3, 0, 0, 1]]);
    } finally {
      await fake.close();
    }
  });

  // Each variant of the component has its own effects and grids, and one of them a grid that follows a token.
  it('stays as it is in FigCraft in the effects and the layout grids of an instance whose variant the file changes', async () => {
    const lists = (blur: string, size: string): string => `effects ${blur}\n        layoutGrids { GRID sectionSize=${size}; }`;
    const pill = `component Pill
properties {
    VARIANT Kind plain tag
}
guard tag { is (input)Kind tag }
FRAME Pill width=(literal)60 height=(literal)20 {
    ${lists('(literal)4', '(literal)4')}
    when tag {
        ${lists('(literal)8', '"{space.md}"')}
    }
}
`;
    for (const bound of [false, true]) {
      const fake = await startFakeFigcraft();
      const collection = { id: 'VariableCollectionId:1', name: 'Demo', modes: [{ id: 'VariableCollectionId:1/mode1', name: 'light' }] };
      const values = { [collection.modes[0].id]: { type: 'number', value: 16 } };
      const variable = { collection: collection.id, resolvedType: 'number', description: '', values };
      fake.tabs[0].collections.push(collection);
      fake.tabs[0].variables.push(
        { ...variable, id: 'VariableID:1', name: 'space/md' },
        { ...variable, id: 'VariableID:2', name: 'space/sm' },
      );
      const send = (kind: string): Promise<string> =>
        sendFiles(fake, {
          'pill.component.kdl': pill,
          'card.artboard.kdl': `artboard Card\nFRAME Card {\n    INSTANCE One component=Pill {\n        set Kind=${kind}\n        ${lists('(literal)5', '(literal)5')}\n    }\n}\n`,
        });
      try {
        await send('plain');
        const node = fake.tabs[0].pages[0].children!.find((layer) => layer.name === 'Card')!.children![0];
        node.effects = [{ type: 'layerBlur', visible: true, radius: 9 }];
        node.grids = [{ kind: 'grid', visible: true, color: '#ff000019', size: 21 }];
        node.boundVariables = bound ? { 'effects/0/radius': 'VariableID:2', 'layoutGrids/0/size': 'VariableID:2' } : {};
        const read = () => structuredClone([node.effects, node.grids, node.boundVariables]);
        const mine = read();
        for (const time of ['that run', 'the next']) {
          const said = await send('tag');
          for (const field of ['effects', 'layoutGrids']) assert.match(said, new RegExp(`"${field}" was changed in Figma`), time);
          assert.deepEqual(read(), mine, time);
        }
      } finally {
        await fake.close();
      }
    }
  });

  for (const target of ['set', 'artboard'])
    it(`stays as it is in FigCraft, and is noted on that run and on the next: ${target}`, async () => {
      for (const [what, file, hand, change, read] of IN_FIGCRAFT) {
        const tell = `${hand} by hand, ${file} in the file`;
        const fake = await startFakeFigcraft();
        const collection = { id: 'VariableCollectionId:1', name: 'Demo', modes: [{ id: 'VariableCollectionId:1/mode1', name: 'light' }] };
        const values = { [collection.modes[0].id]: { type: 'number', value: 16 } };
        fake.tabs[0].collections.push(collection);
        fake.tabs[0].variables.push({
          id: 'VariableID:1',
          name: 'space/md',
          collection: collection.id,
          resolvedType: 'number',
          description: '',
          values,
        });
        const send = (changed: string[]): Promise<string> =>
          sendFiles(fake, { 'badge.component.kdl': BADGE('Badge', 10), [fileOf(target)]: card(target, what, changed) });
        try {
          await send([]);
          const top = fake.tabs[0].pages[0].children!.find((layer) => layer.name === 'Card')!;
          const node = (target === 'set' ? top.children![0] : top).children![0];
          change(node);
          const mine = structuredClone(read(node));
          for (const time of ['that run', 'the next']) {
            assert.match(await send([file]), new RegExp(`"${hand}" was changed in Figma`), `${tell}, ${time}`);
            assert.deepEqual(read(node), mine, `${tell}, ${time}`);
          }
        } finally {
          await fake.close();
        }
      }
    });
});

describe('a property a person added to a set', () => {
  useFigmaMock();
  /** A set with a text wired to its property `Extra`, or without either. */
  const tag = (own?: string, layers = '    FRAME Box'): string =>
    `component Tag\nproperties {\n    VARIANT Tone calm\n${own === undefined ? '' : `    TEXT Extra default="${own}"\n`}}\nFRAME Tag layoutMode=VERTICAL {\n${layers}\n${
      own === undefined ? '' : '    TEXT Name characters=(property)Extra\n'
    }}\n`;

  it('stays theirs when the file declares one of its name: it is neither edited nor deleted', async () => {
    const mock = createFigmaMock().install();
    const { setId } = await runFile(mock, tag());
    const set = mock.node(setId!) as Node;
    set.addComponentProperty('Extra', 'TEXT', 'By hand');
    for (const text of [tag('One'), tag('One'), tag('Two'), tag()]) {
      const report = await runFile(mock, text, { allowBreaking: true });
      assert.match(report.notes.join('\n'), /a property "Extra" that Toghen did not add/);
      const held = Object.values(set.componentPropertyDefinitions as Record<string, Node>).find(({ type }) => type === 'TEXT');
      assert.equal(held?.defaultValue, 'By hand');
    }
  });

  it('stops the run before it writes when it is of another type than the one the file declares', async () => {
    const mock = createFigmaMock().install();
    const { setId } = await runFile(mock, tag());
    const set = mock.node(setId!) as Node;
    set.addComponentProperty('Extra', 'BOOLEAN', true);
    const before = mock.writes().length;
    const said = /a BOOLEAN property "Extra" that Toghen did not add, and the file declares a TEXT of that name/;
    assert.match((await runFile(mock, tag('One'), { dryRun: true })).warnings.join('\n'), said);
    await assert.rejects(runFile(mock, tag('One'), { allowBreaking: true }), said);
    assert.equal(mock.writes().length, before);
  });

  it('stays theirs in FigCraft', async () => {
    const fake = await startFakeFigcraft();
    const send = (text: string): Promise<string> => sendFiles(fake, { 'tag.component.kdl': text }, '--allow-breaking');
    try {
      await send(tag());
      const [set] = fake.tabs[0].pages[0].children!;
      set.children![0].componentPropertyDefinitions = { Extra: { type: 'text', default: 'By hand' } };
      for (const text of [tag('One'), tag('One'), tag('Two'), tag()]) {
        assert.match(await send(text), /a property "Extra" that Toghen did not add/);
        assert.equal(set.children![0].componentPropertyDefinitions!.Extra?.default, 'By hand');
      }
    } finally {
      await fake.close();
    }
  });

  it('is not one that Toghen added, or was to delete, in a run that stopped on the way', async () => {
    const mock = createFigmaMock().install();
    const { setId } = await runFile(mock, tag(undefined, '    FRAME Old'));
    const set = mock.node(setId!) as Node;
    const types = (): string[] => Object.values(set.componentPropertyDefinitions as Record<string, Node>).map(({ type }) => type);
    mock.failOn('createText', 1);
    await assert.rejects(runFile(mock, tag('One'), { allowBreaking: true }), /injected failure/);
    assert.deepEqual((await runFile(mock, tag('Two'), { allowBreaking: true })).notes, []);
    assert.deepEqual(types(), ['VARIANT', 'TEXT']);
    mock.failOn('node.deleteComponentProperty', 1);
    await assert.rejects(runFile(mock, tag(), { allowBreaking: true }), /injected failure/);
    assert.deepEqual((await runFile(mock, tag(), { allowBreaking: true })).notes, []);
    assert.deepEqual(types(), ['VARIANT']);
  });

  for (const target of ['set', 'artboard'])
    it(`is not one that Toghen added in FigCraft in a run that stopped on the way, and nor is a layer: ${target}`, async () => {
      const fake = await startFakeFigcraft();
      const file = (own?: string, layers?: string): Record<string, string> =>
        target === 'set'
          ? { 'tag.component.kdl': tag(own, layers) }
          : { 'tag.artboard.kdl': `artboard Tag\nFRAME Tag {\n${layers ?? '    FRAME Box'}\n}\n` };
      const send = (files: Record<string, string>): Promise<string> => sendFiles(fake, files, '--allow-breaking');
      try {
        await send(file(undefined, '    FRAME Old opacity=(literal)0.5'));
        const root = (): Held => {
          const [top] = fake.tabs[0].pages[0].children!;
          return target === 'set' ? top.children![0] : top;
        };
        fake.refuse = 'edit.delete';
        await assert.rejects(send(file('One')), /refused edit\.delete/);
        fake.refuse = undefined;
        assert.doesNotMatch(await send(file('Two')), /left as it is/);
        assert.deepEqual(
          root().children!.map(({ name }) => name),
          target === 'set' ? ['Box', 'Name'] : ['Box'],
        );
        await send(file());
        assert.deepEqual(Object.keys(root().componentPropertyDefinitions ?? {}), []);
        assert.match(await send(file()), /Tag: 0 steps/);
      } finally {
        await fake.close();
      }
    });
});

describe('a layout a person took off or changed', () => {
  useFigmaMock();

  const card = (target: 'set' | 'artboard', holder: string, inside: string, after = ''): string =>
    `${target === 'set' ? 'component Card\nproperties {\n    VARIANT Size s l\n}' : 'artboard Card'}
FRAME Card layoutMode=VERTICAL {
    FRAME Box ${holder} {
        ${inside}
        FRAME A width=(literal)10${after}
    }
}
`;
  const GRID = 'layoutMode=GRID';
  const tracks = (rows: number) => `gridRowSizes { ${'FLEX; '.repeat(rows)}}\n        gridColumnSizes { FLEX; }`;
  const cell = (row: number) => ` { grid row=${row} column=0; }`;
  const grid = (target: 'set' | 'artboard', more = '') => card(target, GRID, `${tracks(2)}${more}`, cell(0));
  const newCell = `\n        FRAME B width=(literal)10${cell(1)}`;
  const flow = (target: 'set' | 'artboard', fields = '', more = '') => card(target, `layoutMode=HORIZONTAL${fields}`, more);
  const filled = 'FRAME B layoutSizingHorizontal=FILL';

  for (const target of ['set', 'artboard'] as const) {
    const file = `card.${target === 'set' ? 'component' : 'artboard'}.kdl`;
    const at = target === 'set' ? 'member "Size=s"' : 'artboard "Card"';
    const cases: Array<[what: string, before: string, after: string, hand: (box: Node, held?: Held) => void, line: string | undefined]> = [
      [
        'the grid is off, and the file adds a layer in a cell',
        grid(target),
        grid(target, newCell),
        (box) => (box.layoutMode = 'NONE'),
        'and the file puts "B" in its grid',
      ],
      [
        'the flow is off, and the file adds a layer that fills it',
        flow(target),
        flow(target, '', filled),
        (box) => (box.layoutMode = 'NONE'),
        'and the file gives "B" layoutSizingHorizontal=FILL',
      ],
      [
        'the flow is off, and the file gives the frame a padding',
        flow(target),
        flow(target, ' paddingLeft=(literal)4'),
        (box) => (box.layoutMode = 'NONE'),
        'and the file gives it paddingLeft',
      ],
      [
        'the flow goes the other way, and the file adds a layer that fills it',
        flow(target),
        flow(target, '', filled),
        (box) => (box.layoutMode = 'VERTICAL'),
        undefined,
      ],
      [
        'a row is gone, and the file puts a layer in it',
        grid(target),
        grid(target, newCell),
        (box) => (box.gridRowCount = 1),
        'and the file puts "B" in its grid',
      ],
      [
        'a layout is on, and the file adds a layer with a place of its own',
        card(target, 'layoutMode=NONE', ''),
        card(target, 'layoutMode=NONE', 'FRAME B x=(literal)30 width=(literal)10'),
        (box) => (box.layoutMode = 'HORIZONTAL'),
        'and the file gives "B" x',
      ],
      [
        'a layout is on, and the file changes a layer that stands where the file puts it',
        card(target, 'layoutMode=NONE', '', ' x=(literal)0 y=(literal)0 { constraints horizontal=MAX vertical=MIN; }'),
        card(target, 'layoutMode=NONE', '', ' opacity=(literal)0.5 x=(literal)0 y=(literal)0 { constraints horizontal=MAX vertical=MIN; }'),
        (box) => (box.layoutMode = 'HORIZONTAL'),
        undefined,
      ],
      [
        'the grid is off, and the file changes a width',
        grid(target),
        grid(target).replace(')10', ')12'),
        (box) => (box.layoutMode = 'NONE'),
        undefined,
      ],
    ];
    for (const [what, before, after, hand, line] of cases)
      it(`${line ? 'stops the run before it writes' : 'is kept, and the run goes on'}: ${what}, ${target}`, async () => {
        const mock = createFigmaMock().install();
        const { setId } = await runFile(mock, before, {}, file);
        const root = target === 'set' ? (mock.node(setId!) as Node).children[0] : (mock.node(setId!) as Node);
        const box = byAddress(root).get('Box')!;
        hand(box);
        const mode = box.layoutMode;
        const writes = mock.writes().length;
        const dry = await runFile(mock, after, { dryRun: true }, file);
        const refusals = dry.warnings.filter((warning) => /pass --overwrite-drift to write the file's layout/.test(warning));
        assert.equal(refusals.length, line ? 1 : 0, refusals.join('\n'));
        if (!line) {
          await runFile(mock, after, {}, file);
          assert.equal(box.layoutMode, mode);
          assert.deepEqual(planned(await runFile(mock, after, {}, file)), []);
          return;
        }
        assert.ok(refusals[0].startsWith(`${at}, layer "Box": its `) && refusals[0].includes(line), refusals[0]);
        await assert.rejects(runFile(mock, after, {}, file), (error: Error) => error.message.includes(refusals[0]));
        assert.equal(mock.writes().length, writes);

        await runFile(mock, after, { overwriteDrift: true }, file);
        assert.deepEqual(planned(await runFile(mock, after, {}, file)), []);
      });
  }

  it('is kept, and an instance in it that takes another value stays where the layout has it', async () => {
    const fake = await startFakeFigcraft();
    const files = (label: string) => ({
      'badge.component.kdl':
        'component Badge\nproperties {\n    TEXT Label default=One\n}\nFRAME Badge {\n    TEXT Text characters=(property)Label\n}\n',
      'card.component.kdl': `component Card\nFRAME Card layoutMode=NONE {\n    INSTANCE A component=Badge x=(literal)0 y=(literal)0 {\n        set Label=${label}\n    }\n}\n`,
    });
    try {
      await sendFiles(fake, files('Two'));
      fake.tabs[0].pages[0].children!.find((node) => node.name === 'Card')!.children![0].layout = { mode: 'horizontal' };
      assert.match(await sendFiles(fake, files('Three')), /Card: 2 steps · 0 created · 1 updated · 0 deleted · 1 drifted/);
    } finally {
      await fake.close();
    }
  });

  it('stops the run in FigCraft, which would leave the layer in no cell and write it again each time', async () => {
    const fake = await startFakeFigcraft();
    try {
      await sendFiles(fake, { 'card.component.kdl': grid('set') });
      const box = fake.tabs[0].pages[0].children![0].children![0].children![0];
      box.layout!.mode = undefined;
      const after = { 'card.component.kdl': grid('set', newCell) };
      const labels = fake.labels.length;
      await assert.rejects(sendFiles(fake, after), /its layoutMode was changed by hand and is kept, and the file puts "B" in its grid/);
      assert.deepEqual(
        fake.labels.slice(labels).filter((label) => label !== 'Read'),
        [],
      );
      await sendFiles(fake, after, '--overwrite-drift');
      assert.equal(box.layout!.mode, 'grid');
      assert.match(await sendFiles(fake, after), /Card: 0 steps/);
    } finally {
      await fake.close();
    }
  });
});
