/**
 * Whatever a file becomes, one run gives what a clean build of it gives, and a second run plans nothing. The files are
 * made up, a layer at a time, and the edits drawn from a fixed seed. `SEEDS=500` draws more of them than the gate does.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeFigcraft, type FakeFigcraft } from '../support/fakeFigcraft.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from '../support/figmaMock.js';
import { connect } from '../../cli/figcraft.js';
import { noWrites, sceneOf, type FcNode } from '../../cli/figcraftScene.js';
import { reportedOf } from '../../main/components/receipt.js';
import { fieldNames } from '../../shared/components/diff.js';
import { readComponentFile } from '../../shared/components/index.js';
import { byAddress, planned, runFile, sendFiles } from './support.js';

// The nodes a test reads are the mock's, through the API the engine used.
type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any

type Target = 'set' | 'artboard';
type Kind = 'FRAME' | 'SLOT' | 'TEXT' | 'INSTANCE';
/** A layer of the made-up file: its fields as they are written, `when` among them, and the cell a grid gives it. */
interface Made {
  kind: Kind;
  name: string;
  fields: Record<string, string>;
  children: Made[];
  cell?: string;
}
interface Card {
  root: Made;
  tones: string[];
  /** What declares each property, by its name: the file has those its layers use. */
  properties: Record<string, string>;
}

/** Numbers below `n`, the same for one seed (mulberry32). */
const numbers = (seed: number): ((n: number) => number) => {
  let state = seed;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
};

const NUMBER = ['(literal)4', '(literal)9', '"{space.md}"'];
const SIZING = ['FIXED', 'HUG', 'FILL'];
const ANY: Record<string, string[]> = {
  opacity: ['(literal)0.5', '(literal)0.25'],
  visible: ['#true', '#false', '"{on}"', '(property)Shown'],
  layoutSizingHorizontal: SIZING,
  layoutSizingVertical: SIZING,
  width: ['(literal)40', '(literal)80', '"{space.md}"'],
  minHeight: ['(literal)10', '"{space.md}"', '#null'],
};
const HOLDER: Record<string, string[]> = {
  ...ANY,
  layoutMode: ['HORIZONTAL', 'VERTICAL'],
  cornerRadius: NUMBER,
  topLeftRadius: NUMBER,
  strokeWeight: NUMBER,
  strokeTopWeight: NUMBER,
  strokeAlign: ['INSIDE'],
  paddingLeft: NUMBER,
  itemSpacing: NUMBER,
  modes: ['Scale=small', 'Scale=default', 'Scale=small State=hover', 'State=hover'],
};
const FIELDS: Record<Kind, Record<string, string[]>> = {
  FRAME: { ...HOLDER, layoutMode: ['HORIZONTAL', 'VERTICAL', 'GRID', 'GRID'] },
  SLOT: HOLDER,
  TEXT: { ...ANY, characters: ['"One"', '"Two"', '(property)Title'], textAlignHorizontal: ['LEFT', 'CENTER'], fontSize: NUMBER },
  INSTANCE: {
    ...ANY,
    component: ['Badge', 'Chip', '(property)Icon'],
    'set Label': ['"One"', '"Two"'],
    'set Kind': ['plain', 'tag'],
  },
};
const PROPERTIES: Record<string, string[]> = {
  Shown: ['BOOLEAN Shown default=#true', 'BOOLEAN Shown default=#false'],
  Title: ['TEXT Title default="A"', 'TEXT Title default="B"'],
  Icon: ['INSTANCE_SWAP Icon default=Badge', 'INSTANCE_SWAP Icon default=Chip'],
};
const SLOTS = ['', ' description="What it holds."', ' minChildren=1', ' description="Another." maxChildren=3'];

const PARTS = (name: string): string => `component ${name}
properties {
    VARIANT Kind plain tag
    TEXT Label default="${name}"
}
guard tag { is (input)Kind tag }
FRAME ${name} layoutMode=HORIZONTAL {
    TEXT Label characters=(property)Label
    when tag opacity=(literal)0.8
}
`;
const BEFORE: Record<string, string> = { 'badge.component.kdl': PARTS('Badge'), 'chip.component.kdl': PARTS('Chip') };
const fileOf = (target: Target): string => (target === 'set' ? 'card.component.kdl' : 'card.artboard.kdl');

const under = (layer: Made): Made[] => layer.children.flatMap((child) => [child, ...under(child)]);

function textOf(card: Card, target: Target): string {
  const write = (layer: Made, depth: number): string => {
    const pad = '    '.repeat(depth);
    const nodes = Object.entries(layer.fields).filter(([field]) => /^(set |modes|when)/.test(field));
    const line = Object.entries(layer.fields).flatMap(([field, value]) => (/^(set |modes|when)/.test(field) ? [] : [` ${field}=${value}`]));
    const inside = [
      ...nodes.map(([field, value]) => (field.startsWith('set ') ? `${field}=${value}` : `${field} ${value}`)),
      ...(layer.cell ? [layer.cell] : []),
      ...(layer.fields.layoutMode === 'GRID' ? ['gridRowSizes { FLEX; FLEX; FLEX; }', 'gridColumnSizes { FLEX; FLEX; FLEX; }'] : []),
    ].map((text) => `${pad}    ${text}\n`);
    return `${pad}${layer.kind} ${layer.name}${line.join('')} {\n${inside.join('')}${layer.children.map((child) => write(child, depth + 1)).join('')}${pad}}\n`;
  };
  const layers = write(card.root, 0);
  if (target === 'artboard') return `artboard Card\n${layers}`;
  const properties = Object.entries(card.properties).filter(([name, declared]) =>
    declared.startsWith('SLOT')
      ? layers.includes(`SLOT ${name} `) || layers.includes(`SLOT ${name}\n`)
      : layers.includes(`(property)${name}`),
  );
  return `component Card\nproperties {\n    VARIANT Tone ${card.tones.join(' ')}\n${properties.map(([, declared]) => `    ${declared}\n`).join('')}}\n${
    card.tones.includes('loud') ? 'guard loud { is (input)Tone loud }\n' : ''
  }${layers}`;
}

/** One edit of the card, which may leave a file that is refused: the caller draws again. */
function edit(card: Card, target: Target, below: (n: number) => number): void {
  const pick = <T>(from: readonly T[]): T => from[below(from.length)];
  const layers = under(card.root);
  const holders = [card.root, ...layers].filter(({ kind }) => kind === 'FRAME' || kind === 'SLOT');
  const parentOf = (layer: Made): Made => holders.find(({ children }) => children.includes(layer))!;
  const setField = (layer: Made): void => {
    const field = pick(Object.keys(FIELDS[layer.kind]));
    layer.fields[field] = pick(FIELDS[layer.kind][field]);
  };
  const put = (layer: Made, parent: Made): void => void parent.children.splice(below(parent.children.length + 1), 0, layer);
  const kinds: Kind[] = target === 'set' ? ['FRAME', 'FRAME', 'SLOT', 'TEXT', 'INSTANCE'] : ['FRAME', 'FRAME', 'TEXT', 'INSTANCE'];
  const dress = (layer: Made): void => {
    layer.fields = {};
    if (layer.kind === 'TEXT') layer.fields.characters = '"One"';
    if (layer.kind === 'INSTANCE') layer.fields.component = pick(['Badge', 'Chip']);
    for (let count = below(4); count > 0; count--) setField(layer);
  };
  const layer = layers.length > 0 ? pick(layers) : undefined;
  switch (below(10)) {
    case 0:
    case 1: {
      const free = [...'ABCDEFGH'].filter((name) => !layers.some((held) => held.name === name));
      if (free.length === 0) break;
      const made: Made = { kind: pick(kinds), name: pick(free), fields: {}, children: [] };
      dress(made);
      put(made, pick(holders));
      break;
    }
    case 2:
      if (layer) parentOf(layer).children.splice(parentOf(layer).children.indexOf(layer), 1);
      break;
    case 3:
    case 4: {
      if (!layer) break;
      const parent = pick(holders.filter((holder) => holder !== layer && !under(layer).includes(holder)));
      parentOf(layer).children.splice(parentOf(layer).children.indexOf(layer), 1);
      put(layer, parent);
      break;
    }
    case 5:
      if (!layer) break;
      layer.kind = pick(kinds);
      if (layer.kind === 'TEXT' || layer.kind === 'INSTANCE') layer.children = [];
      dress(layer);
      break;
    case 6: {
      const changed = pick([card.root, ...layers]);
      const dropped = pick(Object.keys(changed.fields).filter((field) => field !== 'component' && field !== 'characters'));
      if (dropped !== undefined) delete changed.fields[dropped];
      break;
    }
    case 7:
      if (target !== 'set') break;
      card.tones = pick([['calm'], ['calm', 'loud'], ['calm', 'hush'], ['calm', 'hush', 'loud']]);
      for (const name of Object.keys(PROPERTIES)) if (below(2) === 0) card.properties[name] = pick(PROPERTIES[name]);
      if (layer && card.tones.includes('loud')) layer.fields['when loud'] = pick(['opacity=(literal)0.9', 'visible=#false']);
      break;
    default:
      if (layer) setField(layer);
  }
  if (!card.tones.includes('loud')) for (const each of under(card.root)) delete each.fields['when loud'];
  for (const each of under(card.root))
    if (each.kind === 'SLOT' && (!(each.name in card.properties) || below(8) === 0))
      card.properties[each.name] = `SLOT ${each.name}${pick(SLOTS)}`;
  // Each child of a grid is in cells of its own, and mostly where it was.
  const span = (): number => (below(4) === 0 ? 2 : 1);
  for (const holder of [card.root, ...under(card.root)]) {
    const taken = new Set<string>();
    for (const child of holder.children) {
      if (holder.fields.layoutMode !== 'GRID') delete child.cell;
      else {
        const cellsAt = (cell: string): string[] => {
          const [row, column, rowSpan = 1, columnSpan = 1] = [...cell.matchAll(/=(\d)/g)].map(([, digit]) => Number(digit));
          return Array.from(
            { length: rowSpan * columnSpan },
            (_, at) => `${row + Math.floor(at / columnSpan)}/${column + (at % columnSpan)}`,
          );
        };
        const fits = (cell: string | undefined): boolean =>
          cell !== undefined && cellsAt(cell).every((at) => !taken.has(at) && !at.includes('3') && !at.includes('4'));
        if (!fits(child.cell) || below(4) === 0) {
          child.cell = undefined;
          for (let tries = 0; !fits(child.cell) && tries < 60; tries++)
            child.cell = `grid row=${below(3)} column=${below(3)} rowSpan=${span()} columnSpan=${span()}`;
        }
        if (child.cell) for (const at of cellsAt(child.cell)) taken.add(at);
      }
    }
  }
}

const readable = (text: string): boolean => readComponentFile(text).problems.every(({ severity }) => severity !== 'error');

/** The versions of one file: each a few edits of the one before, and none refused. */
function* versions(target: Target, seed: number, count: number): Generator<string> {
  const below = numbers(seed);
  let card: Card = {
    root: { kind: 'FRAME', name: 'Card', fields: { layoutMode: 'VERTICAL' }, children: [] },
    tones: ['calm'],
    properties: Object.fromEntries(Object.entries(PROPERTIES).map(([name, [first]]) => [name, first])),
  };
  let laid = new Set<string>();
  for (let made = 0; made < count; made++) {
    for (let edits = 1 + below(5); edits > 0; ) {
      const next = structuredClone(card);
      edit(next, target, below);
      if (!readable(textOf(next, target))) continue;
      card = next;
      edits--;
    }
    // A layout is turned off in words: a file that only drops one is refused (`droppedLayout.test.ts`).
    const frames = [card.root, ...under(card.root)].filter(({ kind }) => kind === 'FRAME' || kind === 'SLOT');
    for (const { name, fields } of frames) if (laid.has(name)) fields.layoutMode ??= 'NONE';
    laid = new Set(frames.filter(({ fields }) => (fields.layoutMode ?? 'NONE') !== 'NONE').map(({ name }) => name));
    yield textOf(card, target);
  }
}

describe('a file edited at random', () => {
  useFigmaMock();
  const start = async (): Promise<FigmaMockHandle> => {
    const mock = createFigmaMock()
      .withCollection('Demo', ['light'])
      .withCollection('Scale', ['default', 'small'])
      .withCollection('State', ['rest', 'hover'])
      .withVariable('Demo', 'space/md', 'FLOAT', { light: 16 })
      .withVariable('Demo', 'on', 'BOOLEAN', { light: true })
      .install();
    for (const [name, text] of Object.entries(BEFORE)) await runFile(mock, text, {}, name);
    return mock;
  };
  /** What a target holds of what the file says, by name and not by id: each layer's place and declared fields, and the set's properties. */
  const heldBy = async (
    nodeOf: (id: string) => Node,
    id: string,
    names: Map<string, string>,
    text: string,
    target: Target,
  ): Promise<unknown> => {
    const named = (value: unknown): unknown =>
      JSON.parse(
        JSON.stringify(value, (_, part) => (typeof part === 'symbol' ? 'mixed' : part)).replace(/"([^"]*)"/g, (_, key) => {
          const node = nodeOf(key);
          return JSON.stringify(names.get(key) ?? (node ? `${node.parent.name}/${node.name}` : key.split('#')[0]));
        }),
      );
    const top = nodeOf(id);
    const out: Record<string, unknown> = {};
    for (const { name, tree } of readComponentFile(text).members) {
      const root = target === 'set' ? top.children.find((child: Node) => child.name === name) : top;
      const nodes = byAddress(root);
      const read = async (layer: typeof tree): Promise<void> => {
        const node = nodes.get(layer.address);
        out[`${name} ${layer.address}`] = [
          node.type,
          node.name,
          node === root ? [] : [node.parent.name, node.parent.children.indexOf(node), node.parent.children.length],
          named(await reportedOf(node, fieldNames(layer))),
        ];
        for (const child of layer.children) await read(child);
      };
      await read(tree);
    }
    if (target === 'set')
      out.properties = Object.entries(top.componentPropertyDefinitions as Record<string, Node>)
        // unmeasured: what becomes of the property createSlot() makes on a member of a set that has the slot already; the mock leaves it there
        .filter(([key]) => !/^Slot( \d+)?#/.test(key))
        .map(([key, { type, defaultValue, variantOptions, description, slotSettings }]) => [
          key.split('#')[0],
          type,
          named(defaultValue ?? null),
          [...(variantOptions ?? [])].sort(),
          description || '',
          slotSettings ?? {},
        ])
        .sort(([one], [other]) => (one < other ? -1 : 1));
    return out;
  };
  const inMock = async (mock: FigmaMockHandle, id: string, text: string, target: Target): Promise<unknown> => {
    mock.use();
    const collections = await figma.variables.getLocalVariableCollectionsAsync();
    const names = new Map([
      ...(await figma.variables.getLocalVariablesAsync()).map(({ id, name }): [string, string] => [id, name]),
      ...collections.map(({ id, name }): [string, string] => [id, name]),
      ...collections.flatMap(({ modes }) => modes).map(({ modeId, name }): [string, string] => [modeId, name]),
    ]);
    return heldBy((key) => mock.node(key), id, names, text, target);
  };
  const inFigcraft = async (fake: FakeFigcraft, text: string, target: Target): Promise<unknown> => {
    const control = await connect(fake.port);
    try {
      const read = async (id: number): Promise<FcNode> => {
        const node = (await control.call('engine.execute', { command: 'node.get', params: { id } })) as FcNode;
        return { ...node, children: await Promise.all((node.children ?? []).map((child) => read(child.id))) };
      };
      const page = await read(fake.tabs[0].pages[0].id);
      const scene = sceneOf([page], noWrites());
      const top = page.children!.find(({ name }) => name === 'Card')!;
      return await heldBy((key) => scene.byId(key), String(top.id), new Map(), text, target);
    } finally {
      control.close();
    }
  };

  for (const target of ['set', 'artboard'] as const) {
    it(`is in one run what a clean build of it is, and a second run plans nothing: ${target}`, async () => {
      for (let seed = 1; seed <= Number(process.env.SEEDS ?? 40); seed++) {
        const mock = await start();
        let before = '';
        for (const text of versions(target, seed, 6)) {
          const say = `seed ${seed}\n${before}\n-- became --\n${text}`;
          mock.use();
          const { setId, notes } = await runFile(mock, text, { allowBreaking: true }, fileOf(target)).catch((error: Error) => {
            throw new Error(`${say}\n${error.message}`);
          });
          assert.ok(
            !notes.some((note) => /changed in Figma|did not (add|make)/.test(note) && !/property "Slot( \d+)?"/.test(note)),
            `${say}\n${notes.join('\n')}`,
          );
          const held = await inMock(mock, setId!, text, target);
          assert.deepEqual(planned(await runFile(mock, text, { allowBreaking: true }, fileOf(target))), [], say);
          const clean = await start();
          const built = await runFile(clean, text, {}, fileOf(target));
          assert.deepEqual(held, await inMock(clean, built.setId!, text, target), say);
          before = text;
        }
      }
    });

    it(`is in FigCraft in one run what a clean build of it is, and a second run plans nothing: ${target}`, async () => {
      const open = async () => {
        const fake = await startFakeFigcraft();
        fake.tabs[0].collections.push(
          ...Object.entries({ Demo: ['light'], Scale: ['default', 'small'], State: ['rest', 'hover'] }).map(([name, modes], at) => ({
            id: `VariableCollectionId:${at + 1}`,
            name,
            modes: modes.map((mode) => ({ id: `VariableCollectionId:${at + 1}/${mode}`, name: mode })),
          })),
        );
        const values = (value: unknown) => ({ 'VariableCollectionId:1/light': value });
        fake.tabs[0].variables.push(
          {
            id: 'VariableID:1',
            name: 'space/md',
            collection: 'VariableCollectionId:1',
            resolvedType: 'number',
            description: '',
            values: values({ type: 'number', value: 16 }),
          },
          {
            id: 'VariableID:2',
            name: 'on',
            collection: 'VariableCollectionId:1',
            resolvedType: 'boolean',
            description: '',
            values: values({ type: 'boolean', value: true }),
          },
        );
        return fake;
      };
      for (let seed = 1; seed <= Number(process.env.SEEDS ?? 8); seed++) {
        const fake = await open();
        try {
          let before = '';
          for (const text of versions(target, seed, 5)) {
            const say = `seed ${seed}\n${before}\n-- became --\n${text}`;
            const files = { ...BEFORE, [fileOf(target)]: text };
            const said = await sendFiles(fake, files, '--allow-breaking').catch((error: Error) => {
              throw new Error(`${say}\n${error.message}`);
            });
            assert.doesNotMatch(said, /changed in Figma|did not (add|make)/, say);
            const again = await sendFiles(fake, files);
            assert.match(again, /Card: 0 steps/, `${say}\n${again}`);
            const clean = await open();
            try {
              await sendFiles(clean, files);
              assert.deepEqual(await inFigcraft(fake, text, target), await inFigcraft(clean, text, target), say);
            } finally {
              await clean.close();
            }
            before = text;
          }
        } finally {
          await fake.close();
        }
      }
    });
  }
});
