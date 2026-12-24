import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from '../support/figmaMock.js';
import { run } from '../../main/components/run.js';
import { FIELDS } from '../../shared/components/fields.js';
import { desiredFromText, runFile } from './support.js';

// The nodes a test reads are the mock's, through the API the engine used.
type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const figmaOf = (): any => (globalThis as { figma?: unknown }).figma; // eslint-disable-line @typescript-eslint/no-explicit-any
const topLevel = (): Node[] => figmaOf().currentPage.children;

/** A synthetic component: two values on one axis, each member a frame holding a frame. */
const nested = (values = 'quiet loud'): string => `component Probe
properties {
    VARIANT kind ${values}
}
FRAME Probe layoutMode=VERTICAL {
    FRAME Inner layoutMode=VERTICAL
}
`;

/** The same with nothing under the root, so a member is only appended to its set. */
const bare = (values: string): string => `component Probe
properties {
    VARIANT kind ${values}
}
FRAME Probe layoutMode=VERTICAL
`;

describe('a step that fails removes what it created: a new set', () => {
  useFigmaMock();

  const failing = async (api: string, nth: number) => {
    const mock = createFigmaMock().install();
    mock.failOn(api, nth);
    await assert.rejects(run(desiredFromText(nested())), /injected failure/);
    return mock;
  };

  it('leaves no node when the layer of the first member fails: the member being built is removed', async () => {
    await failing('createFrame', 1);
    assert.deepEqual(topLevel(), []);
  });

  it('leaves no node when the second member fails: the first, built already, is removed', async () => {
    await failing('createComponent', 2);
    assert.deepEqual(topLevel(), []);
  });

  it('leaves no node when combining fails: every member built is removed', async () => {
    await failing('combineAsVariants', 1);
    assert.deepEqual(topLevel(), []);
  });

  it('leaves no node when the set is made and its layout fails: the set and its members are removed', async () => {
    const mock = await failing('node.resizeWithoutConstraints', 2);
    assert.deepEqual(topLevel(), []);
    assert.equal(mock.calls('combineAsVariants').length, 1, 'the set had been made');
  });

  it('does not mask the failure with the removal of what was made', async () => {
    const mock = createFigmaMock().install();
    mock.failOn('createFrame', 1, 'Figma said no');
    await assert.rejects(run(desiredFromText(nested())), /^Error: Figma said no$/);
  });

  it('leaves what was on the page alone', async () => {
    const mock = createFigmaMock().withComponent('Mark').install();
    mock.failOn('createComponent', 2);
    await assert.rejects(run(desiredFromText(nested())), /injected failure/);
    assert.deepEqual(
      topLevel().map((node) => node.name),
      ['Mark'],
    );
  });
});

describe('a step that fails removes what it created: new members of a set that exists', () => {
  useFigmaMock();

  const built = async (text: string) => {
    const mock = createFigmaMock().install();
    const first = await run(desiredFromText(text));
    return { mock, set: mock.node(first.setId!) as Node };
  };

  it('removes the members already made when a later one fails to be made', async () => {
    const { mock, set } = await built(nested('quiet'));
    mock.failOn('createComponent', 2);
    await assert.rejects(run(desiredFromText(nested('quiet loud calm'))), /injected failure/);
    assert.deepEqual(topLevel(), [set], 'only the set is on the page');
    assert.deepEqual(
      (set.children as Node[]).map((member) => member.name),
      ['kind=quiet'],
    );
  });

  it('removes the member being built when its layer fails', async () => {
    const { mock, set } = await built(nested('quiet'));
    mock.failOn('createFrame', 1);
    await assert.rejects(run(desiredFromText(nested('quiet loud'))), /injected failure/);
    assert.deepEqual(topLevel(), [set]);
    assert.equal(set.children.length, 1);
  });

  it('removes the members already appended to the set when a later append fails', async () => {
    const { mock, set } = await built(bare('quiet'));
    // Nothing is built under a root, so the appends are the only appendChild calls the step makes.
    mock.failOn('node.appendChild', 2);
    await assert.rejects(run(desiredFromText(bare('quiet loud calm'))), /injected failure/);
    assert.deepEqual(topLevel(), [set]);
    assert.deepEqual(
      (set.children as Node[]).map((member) => member.name),
      ['kind=quiet'],
      'the one appended is out of the set again, and the set reads',
    );
    assert.deepEqual(Object.keys(set.componentPropertyDefinitions), ['kind']);
  });
});

/** A synthetic artboard: a frame holding two frames, each with a padding. */
const sheet = (padding = 4): string => `artboard Sheet

FRAME Sheet layoutMode=VERTICAL {
    FRAME First layoutMode=VERTICAL paddingLeft=(literal)${padding}
    FRAME Second layoutMode=VERTICAL paddingLeft=(literal)${padding}
}
`;

describe('a step that fails removes what it created: a new artboard', () => {
  useFigmaMock();

  it('leaves no node when a layer of the artboard fails: the frame and what is in it are removed', async () => {
    const mock = createFigmaMock().install();
    mock.failOn('createFrame', 3);
    await assert.rejects(runFile(mock, sheet(), {}, 'sheet.artboard.kdl'), /injected failure/);
    assert.deepEqual(topLevel(), []);
  });

  it('leaves what was on the page alone', async () => {
    const mock = createFigmaMock().withComponent('Mark').install();
    mock.failOn('createFrame', 2);
    await assert.rejects(runFile(mock, sheet(), {}, 'sheet.artboard.kdl'), /injected failure/);
    assert.deepEqual(
      topLevel().map((node) => node.name),
      ['Mark'],
    );
  });
});

/** Every field of every layer, as Figma holds it. */
const drawn = (node: Node): unknown => ({
  type: node.type,
  name: node.name,
  ...Object.fromEntries(
    Object.keys(FIELDS).flatMap((field) => (field in node && field !== 'grid' ? [[field, String(JSON.stringify(node[field]))]] : [])),
  ),
  children: ('children' in node ? node.children : []).map(drawn),
});

describe('a step that fails removes what it created: a layer added or replaced', () => {
  useFigmaMock();

  /** A layer of each kind, as the file has it, and what stood there before: nothing, or a layer of another kind. */
  const LAYERS = {
    FRAME: 'FRAME Box layoutMode=HORIZONTAL paddingLeft=(literal)4 opacity=(literal)0.5 cornerRadius=(literal)2 topLeftRadius=(literal)3',
    LINE: 'LINE Box width=(literal)20 strokeWeight=(literal)2 opacity=(literal)0.5',
    TEXT: 'TEXT Box characters="Name" fontSize=(literal)14 textAutoResize=HEIGHT opacity=(literal)0.5',
  };
  const file = (target: string, box: string): string =>
    `${target === 'set' ? 'component Sheet\nproperties {\n    VARIANT kind quiet\n}' : 'artboard Sheet'}
FRAME Sheet layoutMode=VERTICAL {
    FRAME First
    ${box}
    FRAME Last
}
`;
  const write = (mock: FigmaMockHandle, target: string, box: string) =>
    runFile(mock, file(target, box), { allowBreaking: true }, `sheet.${target === 'set' ? 'component' : 'artboard'}.kdl`);

  for (const target of ['set', 'artboard'])
    for (const [kind, box] of Object.entries(LAYERS))
      for (const before of ['', kind === 'FRAME' ? 'LINE Box' : 'FRAME Box'])
        it(`whatever write of a ${kind} fails${before ? `, in place of a ${before.split(' ')[0]}` : ''}, the next run finishes it as built new: ${target}`, async () => {
          const clean = createFigmaMock().install();
          const wanted = drawn(clean.node((await write(clean, target, box)).setId!));
          const start = async () => {
            const mock = createFigmaMock().install();
            return { mock, id: (await write(mock, target, before)).setId! };
          };
          const { mock: whole } = await start();
          const built = whole.writes().length;
          await write(whole, target, box);
          const writes = whole
            .writes()
            .slice(built)
            .map(({ api }) => api);
          for (const [at, api] of writes.entries()) {
            const { mock, id } = await start();
            const nth = writes.slice(0, at + 1).filter((other) => other === api).length;
            mock.failOn(api, nth);
            await assert.rejects(write(mock, target, box), /injected failure/, `${api} ${nth}`);
            await write(mock, target, box);
            assert.deepEqual(drawn(mock.node(id)), wanted, `${api} ${nth}`);
          }
        });
});

describe('a step that fails removes what it created: a layer that holds others, or a slot', () => {
  useFigmaMock();

  const file = (layers: string): string => `component Sheet
properties {
    VARIANT kind quiet
${layers.includes('SLOT') ? '    SLOT Box\n' : ''}}
FRAME Sheet layoutMode=VERTICAL {
${layers}
}
`;
  const inside = ' {\n        FRAME First\n        FRAME Last\n    }';
  const CHANGES: Array<[what: string, before: string, after: string]> = [
    ['a slot is added', '    FRAME First', '    FRAME First\n    SLOT Box'],
    ['a frame becomes a slot', `    FRAME Box${inside}`, `    SLOT Box${inside}`],
    ['a slot becomes a frame', `    SLOT Box${inside}`, `    FRAME Box${inside}`],
    [
      'a frame becomes a text beside what it held',
      `    FRAME Box${inside}`,
      '    TEXT Box characters="t"\n    FRAME First\n    FRAME Last',
    ],
  ];
  const tree = (node: Node): unknown => [node.type, node.name, ('children' in node ? node.children : []).map(tree)];
  const idsOf = (node: Node): string[] =>
    node.children.flatMap((child: Node) => [
      ...(/First|Last/.test(child.name) ? [child.id] : []),
      ...('children' in child ? idsOf(child) : []),
    ]);

  for (const [what, before, after] of CHANGES)
    it(`whatever write fails, the next run finishes it with the layers it held: ${what}`, async () => {
      const write = (mock: FigmaMockHandle, layers: string) => runFile(mock, file(layers), { allowBreaking: true }, 'sheet.component.kdl');
      const start = async () => {
        const mock = createFigmaMock().install();
        return { mock, set: mock.node((await write(mock, before)).setId!) as Node };
      };
      const { mock: whole, set: wanted } = await start();
      const built = whole.writes().length;
      await write(whole, after);
      const writes = whole
        .writes()
        .slice(built)
        .map(({ api }) => api);
      for (const [at, api] of writes.entries()) {
        const { mock, set } = await start();
        const held = idsOf(set.children[0]).sort();
        const nth = writes.slice(0, at + 1).filter((other) => other === api).length;
        mock.failOn(api, nth);
        await assert.rejects(write(mock, after), /injected failure/, `${api} ${nth}`);
        const { notes } = await write(mock, after);
        assert.deepEqual(tree(set.children[0]), tree(wanted.children[0]), `${api} ${nth}`);
        assert.deepEqual(idsOf(set.children[0]).sort(), held, `${api} ${nth}`);
        // A property whose set could not be stamped is not known for Toghen's.
        if (api !== 'node.setSharedPluginData') assert.deepEqual(notes, [], `${api} ${nth}`);
      }
    });
});

describe('an update that fails partway stamps what it wrote', () => {
  useFigmaMock();

  /** Three members, each with a padding on its inner frame. */
  const padded = (padding: number): string => `component Probe
properties {
    VARIANT kind quiet loud calm
}
FRAME Probe layoutMode=VERTICAL {
    FRAME Inner layoutMode=VERTICAL paddingLeft=(literal)${padding}
}
`;
  const paddings = (set: Node): number[] => (set.children as Node[]).map((member) => member.children[0].paddingLeft);

  it('a set: the next run reads its writes as its own and finishes them, and none is skipped as unchanged', async () => {
    const mock = createFigmaMock().install();
    const set = mock.node((await run(desiredFromText(padded(4)))).setId!) as Node;
    // Each member's patch writes the padding, then the name: the third write is the second member's padding.
    mock.failOn('node.set', 3);
    await assert.rejects(run(desiredFromText(padded(8))), /injected failure/);
    assert.deepEqual(paddings(set), [8, 4, 4], 'the run stopped after the first member');

    const back = await run(desiredFromText(padded(4)), { dryRun: true, skipUnchanged: true });
    assert.equal(back.unchanged, undefined, 'the fingerprint of the run before the failed one is gone');

    const again = await run(desiredFromText(padded(8)), { dryRun: true });
    assert.deepEqual(
      again.steps.filter((step) => step.kind === 'LEAVE'),
      [],
      'what the failed run wrote is not taken for a hand edit',
    );
    assert.equal(again.steps.filter((step) => step.kind === 'PATCH_LAYER').length, 2);

    await run(desiredFromText(padded(8)));
    assert.deepEqual(paddings(set), [8, 8, 8]);
    assert.equal((await run(desiredFromText(padded(8)), { dryRun: true, skipUnchanged: true })).unchanged, true);
  });

  it('an artboard: the next run reads its writes as its own and finishes them, and it is not skipped as unchanged', async () => {
    const mock = createFigmaMock().install();
    const frame = mock.node((await runFile(mock, sheet(4), {}, 'sheet.artboard.kdl')).setId!) as Node;
    const padding = (): number[] => (frame.children as Node[]).map((layer) => layer.paddingLeft);
    // Each layer's patch writes the padding, then the name: the third write is the second layer's padding.
    mock.failOn('node.set', 3);
    await assert.rejects(runFile(mock, sheet(8), {}, 'sheet.artboard.kdl'), /injected failure/);
    assert.deepEqual(padding(), [8, 4], 'the run stopped after the first layer');

    const back = await runFile(mock, sheet(4), { dryRun: true, skipUnchanged: true }, 'sheet.artboard.kdl');
    assert.equal(back.unchanged, undefined, 'the fingerprint of the run before the failed one is gone');

    const again = await runFile(mock, sheet(8), { dryRun: true }, 'sheet.artboard.kdl');
    assert.deepEqual(
      again.steps.filter((step) => step.kind === 'LEAVE'),
      [],
      'what the failed run wrote is not taken for a hand edit',
    );
    assert.deepEqual(
      again.steps.filter((step) => step.kind === 'PATCH_LAYER').map((step) => step.address),
      ['Second'],
    );

    await runFile(mock, sheet(8), {}, 'sheet.artboard.kdl');
    assert.deepEqual(padding(), [8, 8]);
  });

  const PATCHES: Array<[what: string, before: string, after: string, hand?: (box: Node) => void]> = [
    ['a side is given its first weight', '', 'height=(literal)80 opacity=(literal)0.5 strokeBottomWeight=(literal)2'],
    ['a corner is given its own radius', 'cornerRadius=(literal)8', 'cornerRadius=(literal)8 topLeftRadius=(literal)2'],
    ['a height changes beside a width that hugs', 'height=(literal)40', 'height=(literal)50 opacity=(literal)0.5'],
    [
      'a radius changes beside a corner a person changed',
      'cornerRadius=(literal)8 topLeftRadius=(literal)2',
      'cornerRadius=(literal)10 topLeftRadius=(literal)2 opacity=(literal)0.5',
      (box) => {
        box.topLeftRadius = 21;
      },
    ],
  ];
  for (const target of ['set', 'artboard'])
    for (const [what, before, after, hand] of PATCHES)
      it(`whatever write of a layer fails, the next run finishes it, and says no more than one run would: ${what}, ${target}`, async () => {
        const file = (
          fields: string,
        ): string => `${target === 'set' ? 'component Sheet\nproperties {\n    VARIANT kind quiet\n}' : 'artboard Sheet'}
FRAME Sheet layoutMode=VERTICAL {
    FRAME Box layoutMode=HORIZONTAL layoutSizingHorizontal=HUG ${fields} {
        strokes (literal)"#000000"
    }
}
`;
        const write = (mock: FigmaMockHandle, fields: string) =>
          runFile(mock, file(fields), {}, `sheet.${target === 'set' ? 'component' : 'artboard'}.kdl`);
        const start = async () => {
          const mock = createFigmaMock().install();
          const top = mock.node((await write(mock, before)).setId!) as Node;
          const box = (target === 'set' ? top.children[0] : top).children[0];
          hand?.(box);
          return { mock, box };
        };
        const { mock: whole, box: wanted } = await start();
        const built = whole.writes().length;
        const { notes } = await write(whole, after);
        const writes = whole
          .writes()
          .slice(built)
          .map(({ api }) => api);
        for (const [at, api] of writes.entries()) {
          // A write whose stamp Figma did not take cannot be told from an edit by hand.
          if (api === 'node.setSharedPluginData') continue;
          const { mock, box } = await start();
          const nth = writes.slice(0, at + 1).filter((other) => other === api).length;
          mock.failOn(api, nth);
          await assert.rejects(write(mock, after), /injected failure/, `${api} ${nth}`);
          assert.deepEqual((await write(mock, after)).notes, notes, `${api} ${nth}`);
          assert.deepEqual(drawn(box), drawn(wanted), `${api} ${nth}`);
        }
      });
});
