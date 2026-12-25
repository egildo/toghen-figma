/**
 * A library that is only enabled in the file, nothing of it taken yet: a sync of the library's own tokens stops before
 * it writes, a sync of another document does not, and a library that cannot be read is said to be unknown. Against the
 * Figma stand-in and, end to end, the fake FigCraft. Synthetic documents in the W3C structured shapes.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { main, type Io } from '../cli/main.js';
import { runOperations } from '../main/engines/batchRunner.js';
import { VariableSyncEngine } from '../main/engines/variableSyncEngine.js';
import { saveLock } from '../main/utils/lockStore.js';
import { figmaCollectionNameFor } from '../main/utils/resolverModes.js';
import { defaultTokenTypeMap } from '../shared/tokenTypeMap.js';
import { startFakeFigcraft, type FakeFigcraft } from './support/fakeFigcraft.js';
import { createFigmaMock, useFigmaMock, type MockLibrary } from './support/figmaMock.js';

const srgb = (...components: number[]) => ({ colorSpace: 'srgb', components });
/** `gap` in the base collection, and one colour that `theme` changes. */
const documentOf = (name: string, colour: string, contexts = ['light', 'dark']) =>
  ({
    version: '2025-11-01',
    name,
    sets: {
      base: {
        sources: [{ gap: { $type: 'dimension', $value: { value: 8, unit: 'px' } }, [colour]: { $type: 'color', $value: srgb(1, 1, 1) } }],
      },
    },
    modifiers: {
      theme: {
        default: 'light',
        contexts: Object.fromEntries(
          contexts.map((context, n) => [context, [n === 0 ? {} : { [colour]: { $value: srgb(0, 0, n / 10) } }]]),
        ),
      },
    },
    resolutionOrder: [{ $ref: '#/sets/base' }, { $ref: '#/modifiers/theme' }],
  }) as unknown as ResolverDocument;

const STOP = (library: string, held: string) =>
  `This file has enabled the library "${library}", which already has ${held}. A sync would make them here a second time, and a ` +
  `component that uses the library would find each name twice. To write these variables into the library, name it with --library; to use ` +
  `the library's, run the components command with --use; to give this file a set of its own, disable the library in it first.`;

describe('a library only enabled, in Figma', () => {
  useFigmaMock();

  const kit = (more: Partial<MockLibrary> = {}): MockLibrary => ({
    name: 'Kit',
    collections: [
      { name: 'Kit', key: 'k1', variables: [{ name: 'gap', key: 'v1', resolvedType: 'FLOAT' }] },
      { name: 'theme', key: 'k2', variables: [{ name: 'surface', key: 'v2', resolvedType: 'COLOR' }] },
    ],
    ...more,
  });
  const plan = async (document: ResolverDocument) => {
    const resolver = new Resolver(document);
    return (await new VariableSyncEngine().buildPlan(resolver, figmaCollectionNameFor(resolver), defaultTokenTypeMap)).operations;
  };
  const warnings = async (document: ResolverDocument) =>
    (await plan(document)).flatMap((op) => (op.kind === 'WARNING' ? [op.message] : []));

  it('stops the plan of its own tokens, with nothing else in it', async () => {
    createFigmaMock().withLibrary(kit()).install();
    assert.deepEqual(await plan(documentOf('Kit', 'surface')), [
      { kind: 'WARNING', message: STOP('Kit', '"Kit/gap", "theme/surface"'), stops: true },
    ]);
  });

  it('does not stop a document whose names it does not hold, though a collection has the same name, nor where it is not enabled', async () => {
    const mock = createFigmaMock().withLibrary(kit()).install();
    assert.deepEqual(await warnings(documentOf('App', 'canvas')), []);
    assert.deepEqual(
      mock.calls('teamLibrary.getVariablesInLibraryCollectionAsync').map((call) => call.args[0]),
      ['k2'],
      'a collection of another name is not read',
    );

    createFigmaMock()
      .withLibrary(kit({ enabled: false }))
      .install();
    assert.deepEqual(await warnings(documentOf('Kit', 'surface')), []);
  });

  it('does not stop a file that has a set of its own, by its stamps or under a document renamed since', async () => {
    createFigmaMock().install();
    await runOperations(await plan(documentOf('Kit', 'surface')), { onProgress: () => {} });
    const listed = async () => [
      { name: 'Kit', key: 'k1', libraryName: 'Kit' },
      { name: 'theme', key: 'k2', libraryName: 'Kit' },
    ];
    const names: Record<string, string> = { k1: 'gap', k2: 'surface' };
    (figma as { teamLibrary: unknown }).teamLibrary = {
      getAvailableLibraryVariableCollectionsAsync: listed,
      getVariablesInLibraryCollectionAsync: async (key: string) => [{ name: names[key] }],
    };
    assert.deepEqual(await warnings(documentOf('Kit', 'surface', ['light', 'dark', 'dim'])), []);
    const stopped = (await plan(documentOf('Renamed', 'surface'))).filter((op) => op.kind === 'WARNING' && op.stops);
    assert.deepEqual(stopped, []);
  });

  it('says a library it cannot read is unknown, and goes on; its lock entry answers for it where there is one', async () => {
    const mock = createFigmaMock().withLibrary(kit()).install();
    const api = (figma as unknown as { teamLibrary: Record<string, unknown> }).teamLibrary;
    const { getAvailableLibraryVariableCollectionsAsync } = api;
    (figma as { teamLibrary: unknown }).teamLibrary = {
      getAvailableLibraryVariableCollectionsAsync,
      getVariablesInLibraryCollectionAsync: async () => {
        throw new Error('no network');
      },
    };
    assert.deepEqual(await warnings(documentOf('Kit', 'surface')), [
      'The enabled library "Kit" could not be read, so whether it already has these variables is not known; if so, this sync makes a second set of them: no network',
    ]);

    saveLock({ libraries: { Kit: { by: 'discovery', components: {}, styles: {}, variables: { 'theme/surface': 'v2' } } } });
    assert.deepEqual(await warnings(documentOf('Kit', 'surface')), [STOP('Kit', '"theme/surface"')]);

    (figma as { teamLibrary: unknown }).teamLibrary = {
      getAvailableLibraryVariableCollectionsAsync: async () => {
        throw new Error('not allowed');
      },
    };
    assert.match(
      (await warnings(documentOf('Kit', 'surface')))[0],
      /^The libraries enabled in this file could not be read, .*: not allowed$/,
    );
    assert.equal(mock.variables().length, 0);
  });
});

describe('a library only enabled, in FigCraft', () => {
  let fake: FakeFigcraft;
  beforeEach(async () => {
    fake = await startFakeFigcraft(['app']);
  });
  afterEach(() => fake.close());

  async function variables(document: ResolverDocument, ...flags: string[]) {
    const from = fake.labels.length;
    let stdout = '';
    let stderr = '';
    const io: Io = {
      cwd: '/',
      readFile: () => JSON.stringify(document),
      stdout: (line) => (stdout += line),
      stderr: (line) => (stderr += line),
      pairingFile: '/never-written',
    };
    const code = await main(['variables', 'ds.json', '--figcraft', String(fake.port), ...flags], io);
    return { code, stdout, stderr, wrote: fake.labels.slice(from).filter((label) => label !== 'Read') };
  }
  const enable = async () => {
    const built = await variables(documentOf('Kit', 'surface'), '--library', '/kit.figcraft');
    assert.equal(built.code, 0, built.stdout + built.stderr);
    fake.active = 0;
    assert.equal(fake.tabs[0].variables.length, 0, 'enabled, and nothing of it copied in');
  };

  it('stops a sync of its tokens, a dry run included, before anything is written', async () => {
    await enable();
    for (const flags of [['--dry-run'], []]) {
      const stopped = await variables(documentOf('Kit', 'surface'), ...flags);
      assert.equal(stopped.code, 1);
      assert.match(stopped.stdout, /warning: This file has enabled the library ".*", which already has "Kit\/gap", "theme\/surface"\. /);
      assert.equal(stopped.stderr, 'Variable sync stopped, so nothing was written and no style or component was run.\n');
      assert.deepEqual(stopped.wrote, []);
    }
    assert.deepEqual(fake.tabs[0].collections, []);

    const again = await variables(documentOf('Kit', 'surface'), '--library', '/kit.figcraft');
    assert.equal(again.code, 0, 'with --library the same tokens go into the library');
  });

  it('lets a sync of another document through, and its second run', async () => {
    await enable();
    const first = await variables(documentOf('App', 'canvas'));
    assert.deepEqual([first.code, first.stderr], [0, '']);
    assert.doesNotMatch(first.stdout, /library/);
    assert.deepEqual((await variables(documentOf('App', 'canvas'))).wrote, []);
  });

  it('answers from the lock for a library whose file is gone, and says it is unknown where the lock has none of the names', async () => {
    await enable();
    fake.disk.delete('/kit.figcraft');
    assert.equal((await variables(documentOf('Kit', 'surface'), '--dry-run')).code, 1);

    const other = await variables(documentOf('App', 'canvas'));
    assert.equal(other.code, 0, other.stderr);
    assert.match(other.stdout, /warning: The enabled library ".*" could not be read, .*: \/kit\.figcraft: No such file/);
    assert.doesNotMatch((await variables(documentOf('App', 'canvas'))).stdout, /could not be read/, 'said until the file has its set');
  });
});
