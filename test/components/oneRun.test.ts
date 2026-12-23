/**
 * One run gives the file, and a second run plans nothing: whatever changed between two versions of a file, in a set and
 * on an artboard. The files are made up, and the changes drawn from a fixed seed.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { main, type Io } from '../../cli/main.js';
import { startFakeFigcraft, type FakeFigcraft, type Layer as Held } from '../support/fakeFigcraft.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from '../support/figmaMock.js';
import { diffArtboard } from '../../shared/components/diff.js';
import type { Layer } from '../../shared/components/model.js';
import type { CompactReport } from '../../shared/components/index.js';
import { byAddress, runFile } from './support.js';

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

const write = (mock: FigmaMockHandle, target: Target, layers: string): Promise<CompactReport & { setId?: string }> =>
  runFile(mock, card(target, layers), { allowBreaking: true }, target === 'set' ? 'card.component.kdl' : 'card.artboard.kdl');

const rootOf = (mock: FigmaMockHandle, target: Target, id: string): Node => {
  const top = mock.node(id) as Node;
  return target === 'set' ? top.children[0] : top;
};

/** The same file into a fake FigCraft: what the run said. */
async function send(fake: FakeFigcraft, target: Target, layers: string, properties?: string): Promise<string> {
  let said = '';
  const io: Io = {
    cwd: '/nowhere',
    readFile: () => card(target, layers, properties),
    stdout: (text) => (said += text),
    stderr: (text) => (said += text),
    pairingFile: '/nowhere/never-written',
  };
  const file = target === 'set' ? 'card.component.kdl' : 'card.artboard.kdl';
  assert.equal(await main(['components', file, '--figcraft', String(fake.port), '--allow-breaking'], io), 0, said);
  return said;
}
const heldRoot = (fake: FakeFigcraft): Held => {
  const top = fake.tabs[0].pages[0].children![0];
  return top.type === 'COMPONENT_SET' ? top.children![0] : top;
};

/** What a run planned to write: laying the set out again is planned every time. */
const planned = (report: CompactReport): string[] =>
  report.steps.flatMap((step) => (step.kind === 'RELAYOUT' ? [] : [`${step.kind} ${step.address ?? ''}`]));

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
