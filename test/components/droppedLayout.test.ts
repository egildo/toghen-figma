/**
 * A file that drops `layoutMode` from a frame that has a layout. The layout would stay and go on placing what it holds,
 * so the run stops before it writes, naming the layer and the two ways on.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeFigcraft } from '../support/fakeFigcraft.js';
import { createFigmaMock, useFigmaMock } from '../support/figmaMock.js';
import { byAddress, planned, runFile, sendFiles } from './support.js';

// The nodes a test reads are the mock's, through the API the engine used.
type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any

type Target = 'set' | 'artboard';
const fileOf = (target: Target): string => `card.${target === 'set' ? 'component' : 'artboard'}.kdl`;
const head = (target: Target): string => (target === 'set' ? 'component Card\nproperties {\n    VARIANT Size s l\n}\n' : 'artboard Card\n');
const card = (target: Target, root: string, box: string, inside = ''): string =>
  `${head(target)}FRAME Card ${root} {\n    FRAME Box ${box} {\n${inside}    }\n}\n`;
const tracks = '        gridRowSizes { FLEX; }\n        gridColumnSizes { FLEX; }\n';
const dot = (place: string): string => `        FRAME Dot width=(literal)10 height=(literal)10 ${place}\n`;

describe('a file that drops the layoutMode of a frame that has a layout', () => {
  useFigmaMock();

  for (const target of ['set', 'artboard'] as const) {
    const at = target === 'set' ? 'member "Size=s"' : 'artboard "Card"';
    const placed = dot('x=(literal)30 y=(literal)4');
    const cases: Array<[mode: string, layer: string, before: string, after: string, off: string]> = [
      [
        'HORIZONTAL',
        'Box',
        card(target, 'layoutMode=VERTICAL', 'layoutMode=HORIZONTAL', dot('')),
        card(target, 'layoutMode=VERTICAL', '', placed),
        card(target, 'layoutMode=VERTICAL', 'layoutMode=NONE', placed),
      ],
      [
        'GRID',
        'Box',
        card(target, 'layoutMode=VERTICAL', 'layoutMode=GRID', tracks + dot('{ grid row=0 column=0; }')),
        card(target, 'layoutMode=VERTICAL', '', placed),
        card(target, 'layoutMode=VERTICAL', 'layoutMode=NONE', placed),
      ],
      ['VERTICAL', 'Card', card(target, 'layoutMode=VERTICAL', ''), card(target, '', ''), card(target, 'layoutMode=NONE', '')],
    ];
    for (const [mode, layer, before, after, off] of cases)
      it(`stops the run before it writes: ${mode} on "${layer}", ${target}`, async () => {
        const mock = createFigmaMock().install();
        const { setId } = await runFile(mock, before, {}, fileOf(target));
        const writes = mock.writes().length;
        const line = `${at}, layer "${layer}": the file no longer gives it a layoutMode, and its layout, ${mode}, would stay; write layoutMode=NONE to turn it off, or layoutMode=${mode} to keep it`;
        for (const options of [{}, { overwriteDrift: true }]) {
          const dry = await runFile(mock, after, { ...options, dryRun: true }, fileOf(target));
          assert.deepEqual(
            dry.warnings.filter((warning) => warning.startsWith(at) && warning.includes('layoutMode=NONE')),
            [line],
          );
          await assert.rejects(runFile(mock, after, options, fileOf(target)), (error: Error) => error.message.includes(line));
        }
        assert.equal(mock.writes().length, writes);

        assert.deepEqual(planned(await runFile(mock, before, {}, fileOf(target))), []);
        await runFile(mock, off, {}, fileOf(target));
        const top = mock.node(setId!) as Node;
        assert.equal(byAddress(target === 'set' ? top.children[0] : top).get(layer)!.layoutMode, 'NONE');
        assert.deepEqual(planned(await runFile(mock, off, {}, fileOf(target))), []);
      });

    it(`leaves a layout a person turned on where the file never said one, until the file places a layer in it: ${target}`, async () => {
      const mock = createFigmaMock().install();
      const { setId } = await runFile(mock, card(target, 'layoutMode=VERTICAL', '', dot('')), {}, fileOf(target));
      const top = mock.node(setId!) as Node;
      const box = byAddress(target === 'set' ? top.children[0] : top).get('Box')!;
      box.layoutMode = 'HORIZONTAL';
      await runFile(mock, card(target, 'layoutMode=VERTICAL', 'opacity=(literal)0.5', dot('')), {}, fileOf(target));
      assert.deepEqual([box.layoutMode, box.opacity], ['HORIZONTAL', 0.5]);
      await assert.rejects(
        runFile(mock, card(target, 'layoutMode=VERTICAL', 'opacity=(literal)0.5', placed), {}, fileOf(target)),
        (error: Error) =>
          error.message.includes(
            `${at}, layer "Box": the file gives it no layoutMode, it has a layout, HORIZONTAL, and the file gives "Dot" x, and gives "Dot" y; write layoutMode=NONE to turn it off, or layoutMode=HORIZONTAL to keep it`,
          ),
      );
    });
  }

  it('turns the frame to another kind, or has no layout to drop, and the run goes on', async () => {
    for (const [before, after] of [
      ['FRAME Box layoutMode=HORIZONTAL', 'TEXT Box characters="Go"'],
      ['FRAME Box layoutMode=NONE', 'FRAME Box'],
    ]) {
      const mock = createFigmaMock().install();
      const file = (layer: string): string => `${head('set')}FRAME Card layoutMode=VERTICAL {\n    ${layer}\n}\n`;
      await runFile(mock, file(before));
      await runFile(mock, file(after), { allowBreaking: true });
      assert.deepEqual(planned(await runFile(mock, file(after))), []);
    }
  });

  it('stops the run in FigCraft, with nothing written', async () => {
    const fake = await startFakeFigcraft();
    try {
      const file = (box: string, place: string) => ({ 'card.component.kdl': card('set', 'layoutMode=VERTICAL', box, dot(place)) });
      await sendFiles(fake, file('layoutMode=HORIZONTAL', ''));
      const labels = fake.labels.length;
      await assert.rejects(
        sendFiles(fake, file('', 'x=(literal)30 y=(literal)4')),
        /layer "Box": the file no longer gives it a layoutMode, and its layout, HORIZONTAL, would stay/,
      );
      assert.deepEqual(
        fake.labels.slice(labels).filter((label) => label !== 'Read'),
        [],
      );
      await sendFiles(fake, file('layoutMode=NONE', 'x=(literal)30 y=(literal)4'));
      assert.match(await sendFiles(fake, file('layoutMode=NONE', 'x=(literal)30 y=(literal)4')), /Card: 0 steps/);
    } finally {
      await fake.close();
    }
  });
});
