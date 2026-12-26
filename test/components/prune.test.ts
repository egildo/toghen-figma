/**
 * `--prune`: the files are the whole system, so a set or an artboard Toghen made that none of them declares has no source.
 * It is breaking, as a stray is: listed by a dry run, stopping a real run, and removed at the end of one allowed to break.
 * A person's copy of it stays and loses its stamp; a page it leaves empty stays (specs, *Removing what has no source*).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from '../support/figmaMock.js';
import { run } from '../../main/components/run.js';
import { CHECK_COMPONENTS, FINISH_COMPONENTS, RUN_COMPONENT } from '../../main/handlers/runComponent.js';
import type { Response } from '../../shared/protocol.js';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { getStamp, updateStamp } from '../../main/components/stamp.js';
import { setState } from '../../main/runtimeState.js';
import { desiredFromText, planned, runFile } from './support.js';

type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Payload<T extends Response['type']> = Extract<Response, { type: T }>['payload'];

const figmaOf = (): any => (globalThis as { figma?: unknown }).figma; // eslint-disable-line @typescript-eslint/no-explicit-any

const component = (name: string): string => `component ${name}
properties {
    VARIANT kind quiet loud
}
FRAME ${name} layoutMode=VERTICAL
`;
const KEPT = { fileName: 'kept.component.kdl', text: component('Kept') };
const GONE = component('Gone');
const BOARD = `artboard Board
FRAME Board layoutMode=VERTICAL {
    FRAME Inner layoutMode=VERTICAL
}
`;

const sent = (mock: FigmaMockHandle): Response[] => mock.calls('ui.postMessage').map((call) => call.args[0] as Response);
const lastOf = <T extends Response['type']>(mock: FigmaMockHandle, type: T): Payload<T> => {
  const found = sent(mock)
    .filter((message) => message.type === type)
    .at(-1);
  assert.ok(found, `no ${type} was posted`);
  return found.payload as Payload<T>;
};
const page = (name: string): Node => (figmaOf().root.children as Node[]).find((candidate) => candidate.name === name);
const line = (kind: string, name: string, id: string, on: string): string =>
  `the ${kind} "${name}" (${id}) on page "${on}" has no source: no file in the run declares ${kind === 'set' ? 'component' : 'artboard'} "${name}"; it is removed with --allow-breaking.`;

/** Kept on Page 1, Gone alone on its own page: the file a run with only Kept's file finds Gone in. */
async function built(): Promise<{ mock: FigmaMockHandle; kept: string; gone: string }> {
  const mock = createFigmaMock().withPage('Page 1').withPage('Old').install();
  const kept = (await run(desiredFromText(KEPT.text))).setId!;
  const gone = (await run(desiredFromText(GONE), { page: 'Old' })).setId!;
  return { mock, kept, gone };
}

describe('--prune: what no file declares', () => {
  useFigmaMock();

  it('is listed only when the files are said to be the whole system', async () => {
    const { mock, gone } = await built();
    await CHECK_COMPONENTS({ files: [KEPT], dryRun: true });
    assert.equal(lastOf(mock, 'COMPONENTS_CHECKED').orphans, undefined);
    await CHECK_COMPONENTS({ files: [KEPT], dryRun: true, prune: true });
    assert.deepEqual(lastOf(mock, 'COMPONENTS_CHECKED').orphans, [line('set', 'Gone', gone, 'Old')]);
  });

  it('is listed by a dry run and removed by none', async () => {
    const { mock, gone } = await built();
    await CHECK_COMPONENTS({ files: [KEPT], dryRun: true, prune: true });
    await RUN_COMPONENT({ ...KEPT, options: { dryRun: true } });
    await FINISH_COMPONENTS({ dryRun: true });
    assert.deepEqual(lastOf(mock, 'COMPONENTS_FINISHED').removed, []);
    assert.ok(mock.node(gone));
  });

  it('stops a real run without --allow-breaking before anything is written', async () => {
    const { mock, gone } = await built();
    const writes = mock.writes().length;
    await CHECK_COMPONENTS({ files: [KEPT], dryRun: false, prune: true });
    const error = lastOf(mock, 'ERROR');
    assert.deepEqual(error.problems, [line('set', 'Gone', gone, 'Old')]);
    assert.equal(mock.writes().length, writes, 'nothing was written');
  });

  it('is removed at the end of a run allowed to break; its copy stays without a stamp, and its emptied page stays', async () => {
    const { mock, kept, gone } = await built();
    const copy = (mock.node(gone) as Node).clone();
    page('Page 1').appendChild(copy);
    await CHECK_COMPONENTS({ files: [KEPT], dryRun: false, allowBreaking: true, prune: true });
    const listed = lastOf(mock, 'COMPONENTS_CHECKED').orphans ?? [];
    assert.equal(listed.length, 1);
    assert.match(listed[0], /keeps no stamp\.$/);
    await RUN_COMPONENT({ ...KEPT, options: { allowBreaking: true } });
    assert.ok(mock.node(gone), 'the removal waits for the end of the run');
    await FINISH_COMPONENTS({ allowBreaking: true });

    const finished = lastOf(mock, 'COMPONENTS_FINISHED');
    assert.equal(finished.removed.length, 1);
    assert.match(finished.removed[0], new RegExp(`^removed the set "Gone" \\(${gone}\\) from page "Old"; its copy`));
    assert.ok(finished.notes.includes('page "Old" holds nothing now; it is left as it is'));
    assert.ok(!mock.node(gone));
    assert.ok(page('Old'), 'the page stays');
    assert.ok(mock.node(kept), 'what the files declare stays');
    assert.equal(copy.getSharedPluginData('toghen', 'stamp'), '');
  });

  it('takes an artboard no file declares, and leaves one a file declares', async () => {
    const mock = createFigmaMock().withPage('Page 1').install();
    const board = (await runFile(mock, BOARD, {}, 'board.artboard.kdl')).setId!;
    await CHECK_COMPONENTS({ files: [KEPT], dryRun: true, prune: true });
    assert.deepEqual(lastOf(mock, 'COMPONENTS_CHECKED').orphans, [line('artboard', 'Board', board, 'Page 1')]);
    await CHECK_COMPONENTS({ files: [KEPT, { fileName: 'board.artboard.kdl', text: BOARD }], dryRun: true, prune: true });
    assert.equal(lastOf(mock, 'COMPONENTS_CHECKED').orphans, undefined);
  });
});

describe('without --prune: what no file of the run declares is said, once, in a note', () => {
  useFigmaMock();

  const noteOf = async (mock: FigmaMockHandle, files: Array<{ fileName: string; text: string }>, options = {}) => {
    await CHECK_COMPONENTS({ files, dryRun: true, ...options });
    return lastOf(mock, 'COMPONENTS_CHECKED').undeclared;
  };
  const rest = (them: string): string =>
    `if these files are the whole system, --prune lists ${them}, and with --allow-breaking removes ${them}.`;

  it('names one set, in a dry run and a real one, and removes nothing', async () => {
    const { mock, gone } = await built();
    const said = `1 set is declared by no file of this run: "Gone"; ${rest('it')}`;
    assert.equal(await noteOf(mock, [KEPT]), said);
    assert.equal(await noteOf(mock, [KEPT], { dryRun: false }), said);
    assert.equal(await noteOf(mock, [KEPT], { dryRun: false, allowBreaking: true }), said);
    await FINISH_COMPONENTS({ allowBreaking: true });
    assert.ok(mock.node(gone));
  });

  it('is silent with --prune, whose listing says it, and where the files declare everything', async () => {
    const { mock } = await built();
    assert.equal(await noteOf(mock, [KEPT], { prune: true }), undefined);
    assert.equal(await noteOf(mock, [KEPT, { fileName: 'gone.component.kdl', text: GONE }]), undefined);
  });

  it("names no copy of a person's and no set or frame Toghen did not make", async () => {
    const { mock, kept } = await built();
    page('Page 1').appendChild((mock.node(kept) as Node).clone());
    figmaOf().createFrame().name = 'Mine';
    assert.equal(await noteOf(mock, [KEPT, { fileName: 'gone.component.kdl', text: GONE }]), undefined);
  });

  it('counts sets and artboards apart, and names ten at most', async () => {
    const { mock } = await built();
    await runFile(mock, BOARD, {}, 'board.artboard.kdl');
    assert.equal(await noteOf(mock, [KEPT]), `1 set and 1 artboard are declared by no file of this run: "Gone", "Board"; ${rest('them')}`);
    const more = Array.from({ length: 9 }, (_, at) => `More${at}`);
    for (const name of more) await run(desiredFromText(component(name)));
    const ten = ['Gone', ...more].map((name) => `"${name}"`);
    const note = (await noteOf(mock, [KEPT])) ?? '';
    assert.ok(note.startsWith('10 sets and 1 artboard are declared by no file of this run: '), note);
    assert.ok(note.endsWith(` and 1 more; ${rest('them')}`), note);
    for (const name of ten) assert.ok(note.includes(name), `${name} in ${note}`);
    assert.ok(!note.includes('"Board"'), note);
  });
});

describe('two token documents in one file', () => {
  useFigmaMock();

  /** Loads the document of this name, as a run with it does; `undefined` for none. */
  const load = (name: string | undefined): void =>
    setState({
      resolver:
        name === undefined
          ? null
          : new Resolver({
              version: '2025-11-01',
              name,
              sets: { base: { sources: [{ gap: { $type: 'number', $value: 1 } }] } },
              resolutionOrder: [{ $ref: '#/sets/base' }],
            } as unknown as ResolverDocument),
    });
  const documentOf = (mock: FigmaMockHandle, id: string) => getStamp(mock.node(id) as Node)?.document;
  const check = async (mock: FigmaMockHandle, files: Array<{ fileName: string; text: string }>, options = {}) => {
    await CHECK_COMPONENTS({ files, dryRun: true, ...options });
    return lastOf(mock, 'COMPONENTS_CHECKED');
  };

  /** Kept built from "Kit"; Gone and the artboard Board from "Other". */
  async function two() {
    const mock = createFigmaMock().withPage('Page 1').install();
    load('Kit');
    const kept = (await run(desiredFromText(KEPT.text))).setId!;
    load('Other');
    const gone = (await run(desiredFromText(GONE))).setId!;
    const board = (await runFile(mock, BOARD, {}, 'board.artboard.kdl')).setId!;
    return { mock, kept, gone, board };
  }

  it('each set and artboard records its own, by the name its variables are stamped with', async () => {
    const { mock, kept, gone, board } = await two();
    assert.deepEqual(
      [kept, gone, board].map((id) => documentOf(mock, id)),
      ['Kit', 'Other', 'Other'],
    );
    load('Kit 2.0');
    await run(desiredFromText(KEPT.text));
    assert.equal(documentOf(mock, kept), 'Kit 2-0', 'a dot is a hyphen, as in a token path');
  });

  it("neither the note nor --prune names or removes the other's", async () => {
    const { mock, kept, gone, board } = await two();
    load('Kit');
    assert.equal((await check(mock, [KEPT])).undeclared, undefined);
    assert.equal((await check(mock, [KEPT], { prune: true })).orphans, undefined);
    await CHECK_COMPONENTS({ files: [KEPT], dryRun: false, allowBreaking: true, prune: true });
    await FINISH_COMPONENTS({ allowBreaking: true });
    assert.deepEqual(lastOf(mock, 'COMPONENTS_FINISHED').removed, []);
    assert.ok([kept, gone, board].every((id) => mock.node(id)));

    // Its own is still listed and removed.
    load('Other');
    const other = { fileName: 'board.artboard.kdl', text: BOARD };
    assert.deepEqual((await check(mock, [other], { prune: true })).orphans, [line('set', 'Gone', gone, 'Page 1')]);
    await CHECK_COMPONENTS({ files: [other], dryRun: false, allowBreaking: true, prune: true });
    await FINISH_COMPONENTS({ allowBreaking: true });
    assert.deepEqual(
      [kept, gone, board].map((id) => !!mock.node(id)),
      [true, false, true],
    );
  });

  it('one without the record is treated as before until its next build, which records it and plans nothing', async () => {
    const mock = createFigmaMock().withPage('Page 1').install();
    const kept = (await run(desiredFromText(KEPT.text))).setId!;
    const gone = (await run(desiredFromText(GONE))).setId!;
    assert.equal(documentOf(mock, gone), undefined, 'a run with no document records none');
    load('Kit');
    assert.deepEqual((await check(mock, [KEPT], { prune: true })).orphans, [line('set', 'Gone', gone, 'Page 1')]);

    const built = await runFile(mock, KEPT.text);
    assert.deepEqual(planned(built), []);
    assert.equal(documentOf(mock, kept), 'Kit');
    // A set laid out again is written on every run; its stamp is not.
    const stamped = () => mock.writes().filter(({ api }) => api.includes('PluginData')).length;
    const writes = stamped();
    assert.ok(writes > 0);
    await runFile(mock, KEPT.text);
    assert.equal(stamped(), writes, 'recorded once');
  });

  it('skipUnchanged reads one whose record is missing or another, once', async () => {
    const mock = createFigmaMock().withPage('Page 1').install();
    const kept = (await run(desiredFromText(KEPT.text))).setId!;
    load('Kit');
    const skip = async (options = {}) => (await run(desiredFromText(KEPT.text), { skipUnchanged: true, ...options })).unchanged === true;
    assert.equal(await skip({ dryRun: true }), false);
    assert.equal(await skip(), false);
    assert.equal(documentOf(mock, kept), 'Kit');
    assert.equal(await skip(), true);
    load(undefined);
    assert.equal(await skip(), true, 'a run with no document has nothing to record');
  });

  it('a run with no document deletes no recorded one, and says why', async () => {
    const { mock, kept, gone, board } = await two();
    updateStamp(mock.node(kept) as Node, {});
    const said =
      '1 set and 1 artboard are declared by no file of this run and are left alone: "Gone", "Board"; they were built from the token ' +
      'document "Other", and this run has no token document, so it cannot tell that they are its own; ' +
      'pass --resolver with that document to list or remove them.';
    // The plugin may hold a document from an earlier load: a command given none says so.
    for (const held of [undefined, 'Other']) {
      load(held);
      const without = held === undefined ? {} : { noDocument: true as const };
      const listed = await check(mock, [KEPT], { prune: true, ...without });
      assert.deepEqual([listed.orphans, listed.kept], [undefined, said]);
      assert.equal((await check(mock, [KEPT], without)).undeclared, undefined, 'the note promises no removal');
      await CHECK_COMPONENTS({ files: [KEPT], dryRun: false, allowBreaking: true, prune: true, ...without });
      await RUN_COMPONENT({ ...KEPT, options: { ...without } });
      await FINISH_COMPONENTS({ allowBreaking: true });
      assert.ok([kept, gone, board].every((id) => mock.node(id)));
      assert.equal(documentOf(mock, kept), 'Kit', 'nor does it change the record');
    }
  });

  const takes = (what: string, names: string, other: string, [it, counts]: [string, string]): string =>
    `${what} built from the token document "${other}": ${names}; this run takes ${it}, and ${counts} as built from this run's document from now on. ` +
    `If both documents are built into this file, each run takes ${it} back.`;
  const BUILDS = [
    { fileName: 'gone.component.kdl', text: GONE },
    { fileName: 'board.artboard.kdl', text: BOARD },
  ];

  it('a run that takes what others built says so, once for each other document, until it is its own', async () => {
    const { mock } = await two();
    load('Third');
    const said = [
      takes('1 set is', '"Kept"', 'Kit', ['it', 'it counts']),
      takes('1 set and 1 artboard are', '"Gone", "Board"', 'Other', ['them', 'they count']),
    ];
    for (const options of [{}, { dryRun: false }, { dryRun: false, prune: true, allowBreaking: true }])
      assert.deepEqual((await check(mock, [KEPT, ...BUILDS], options)).taken, said);
    // Only what the run declares: the rest is not its to take.
    assert.deepEqual((await check(mock, [KEPT])).taken, said.slice(0, 1));

    await run(desiredFromText(KEPT.text));
    assert.equal((await check(mock, [KEPT])).taken, undefined, 'it is its own now');
    load('Kit');
    assert.deepEqual((await check(mock, [KEPT])).taken, [takes('1 set is', '"Kept"', 'Third', ['it', 'it counts'])], 'and taken back');
  });

  it("says nothing with no document, with none recorded, for the same one, or of a person's copy", async () => {
    const { mock, kept } = await two();
    load('Other');
    assert.equal((await check(mock, BUILDS)).taken, undefined, 'the same');
    assert.equal((await check(mock, [KEPT], { noDocument: true })).taken, undefined, 'none loaded for the run');
    load(undefined);
    assert.equal((await check(mock, [KEPT, ...BUILDS])).taken, undefined, 'none loaded');

    load('Third');
    await run(desiredFromText(KEPT.text));
    load('Kit');
    const copy = (mock.node(kept) as Node).clone();
    page('Page 1').appendChild(copy);
    await run(desiredFromText(KEPT.text));
    assert.equal(getStamp(copy)?.document, 'Third');
    assert.equal((await check(mock, [KEPT])).taken, undefined, 'a copy');

    const fresh = createFigmaMock().withPage('Page 1').install();
    load(undefined);
    await run(desiredFromText(KEPT.text));
    load('Kit');
    assert.equal((await check(fresh, [KEPT])).taken, undefined, 'none recorded');
  });
});
