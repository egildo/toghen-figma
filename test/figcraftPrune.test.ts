/**
 * `--prune` for tokens, and a style renamed by hand, from the command line: `sync` and `variables` against the fake
 * FigCraft. What no token has any more is listed first and removed last, after the components, and only when every
 * step before it succeeded. A synthetic document in the W3C structured shapes.
 */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { main, type Io } from '../cli/main.js';
import { startFakeFigcraft, type FakeFigcraft } from './support/fakeFigcraft.js';

const color = (...components: number[]) => ({ $type: 'color', $value: { colorSpace: 'srgb', components } });
const text = (fontSize: number) => ({
  $type: 'typography',
  $value: {
    fontFamily: ['Inter', 'sans-serif'],
    fontSize: { value: fontSize, unit: 'px' },
    fontWeight: 400,
    lineHeight: 1.5,
    letterSpacing: { value: 0, unit: 'px' },
  },
});
const document = (tokens: Record<string, unknown>) =>
  JSON.stringify({
    version: '2025-11-01',
    name: 'Demo',
    sets: { base: { sources: [tokens] } },
    resolutionOrder: [{ $ref: '#/sets/base' }],
  });
const note = (style: string, more = '') =>
  `component Note\nFRAME Note layoutMode=VERTICAL {\n    fills "{surface}"\n    TEXT Body characters=(literal)"Note" textStyle="{${style}}"\n${more}}\n`;

const BEFORE = document({ surface: color(0.9, 0.9, 0.9), pad: color(0.1, 0.1, 0.1), body: text(16), lead: text(20) });
const AFTER = document({ surface: color(0.9, 0.9, 0.9), body: text(16) });

describe('--prune for tokens', () => {
  let fake: FakeFigcraft;
  beforeEach(async () => {
    fake = await startFakeFigcraft();
  });
  afterEach(() => fake.close());

  async function command(name: 'sync' | 'variables', tokens: string, component: string, ...flags: string[]) {
    const from = fake.labels.length;
    let stdout = '';
    let stderr = '';
    const io: Io = {
      cwd: '/',
      readFile: (path) => (path.endsWith('.json') ? tokens : component),
      stdout: (line) => (stdout += line),
      stderr: (line) => (stderr += line),
      pairingFile: '/never-written',
    };
    const files = name === 'sync' ? ['note.component.kdl'] : [];
    const code = await main([name, 'tokens.json', ...files, '--figcraft', String(fake.port), ...flags], io);
    return { code, stdout, stderr, wrote: fake.labels.slice(from).filter((label) => label !== 'Read') };
  }
  const sync = (tokens: string, component: string, ...flags: string[]) => command('sync', tokens, component, ...flags);
  const names = () => [...fake.tabs[0].variables, ...fake.tabs[0].styles].map((held) => held.name).sort();
  const built = async () => {
    const first = await sync(BEFORE, note('lead'));
    assert.equal(first.code, 0, first.stdout + first.stderr);
  };
  const ROWS = [
    '  breaking: "pad" in "Demo" has no token any more; it is removed at the end of the run.',
    '  breaking: The text style "lead" has no token any more; it is removed at the end of the run.',
  ];

  it('says how many are left over without it, and removes nothing', async () => {
    await built();
    const plain = await sync(AFTER, note('body'), '--allow-breaking');
    assert.equal(plain.code, 0, plain.stderr);
    assert.match(plain.stdout, /note: 1 variable is left over: no token of the document has it any more; --prune lists it/);
    assert.match(plain.stdout, /note: 1 style is left over/);
    assert.deepEqual(names(), ['body', 'lead', 'pad', 'surface']);
  });

  it('lists each in a dry run, which exits 1 and writes nothing', async () => {
    await built();
    const dry = await sync(AFTER, note('body'), '--prune', '--dry-run');
    assert.equal(dry.code, 1);
    for (const row of ROWS) assert.ok(dry.stdout.includes(`${row}\n`), dry.stdout);
    assert.match(dry.stderr, /one variable and one style have no token; a run with --prune and --allow-breaking removes them\.\n$/);
    assert.deepEqual(dry.wrote, []);
  });

  it('lists each and writes nothing where breaking is not allowed, the styles too', async () => {
    await built();
    const refused = await sync(AFTER, note('body'), '--prune');
    assert.equal(refused.code, 1);
    for (const row of ROWS) assert.ok(refused.stdout.includes(`${row}\n`), refused.stdout);
    assert.match(
      refused.stderr,
      /The sync will not run: 2 steps would lose something in Figma, and nothing was written; pass --allow-breaking/,
    );
    assert.deepEqual(refused.wrote, []);
  });

  it('writes nothing where only a style is left over', async () => {
    await built();
    const refused = await sync(
      document({ surface: color(0.5, 0.5, 0.5), pad: color(0.1, 0.1, 0.1), body: text(16) }),
      note('body'),
      '--prune',
    );
    assert.equal(refused.code, 1);
    assert.ok(refused.stdout.includes(`${ROWS[1]}\n`));
    assert.deepEqual(refused.wrote, []);
  });

  it('removes them after the components, which have let go of them, and the next run has nothing to say', async () => {
    await built();
    const done = await sync(AFTER, note('body'), '--prune', '--allow-breaking');
    assert.equal(done.code, 0, done.stdout + done.stderr);
    assert.doesNotMatch(done.stdout, /changed in Figma|drifted/);
    assert.ok(done.stdout.endsWith('removed the style "lead"\nremoved the variable "pad" of "Demo"\n'), done.stdout);
    assert.ok(done.stdout.indexOf('Note: ') < done.stdout.indexOf('removed the style'));
    assert.deepEqual(names(), ['body', 'surface']);
    const record = fake.tabs[0].pages.find((page) => page.pluginData?.toghen)!.pluginData!.toghen;
    assert.equal(Object.keys(JSON.parse(record).stamps).filter((id) => /^(S|VariableID):/.test(id)).length, 2);

    const again = await sync(AFTER, note('body'), '--prune', '--allow-breaking');
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /Note: 0 steps/);
    assert.doesNotMatch(again.stdout, /left over|no token|removed/);
    assert.deepEqual(again.wrote, []);
  });

  it('leaves them all where a component failed, and says so', async () => {
    await built();
    fake.refuse = 'node.set';
    const failed = await sync(AFTER, note('body', '    FRAME Extra {\n        fills "{surface}"\n    }\n'), '--prune', '--allow-breaking');
    assert.equal(failed.code, 1, failed.stdout);
    assert.match(failed.stderr, /one variable and one style with no token were not removed: the run did not complete\.\n$/);
    assert.deepEqual(names(), ['body', 'lead', 'pad', 'surface']);
  });

  it('is taken by variables too, which syncs tokens alone', async () => {
    assert.equal((await command('variables', BEFORE, '')).code, 0);
    const done = await command('variables', AFTER, '', '--prune', '--allow-breaking');
    assert.equal(done.code, 0, done.stderr);
    assert.deepEqual(names(), ['body', 'surface']);
  });

  it('removes them from the library alone with --library, before it is published, and leaves the target its own', async () => {
    // The target holds variables and styles of the same document, from a sync of its own.
    assert.equal((await command('variables', BEFORE, '')).code, 0);
    const library = ['--library', '/kit.figcraft'];
    const kit = () => fake.tabs.find((tab) => tab.path === '/kit.figcraft')!;
    const held = (tab: (typeof fake.tabs)[number]) => [...tab.variables, ...tab.styles].filter(({ id }) => /^(S|VariableID):/.test(id));
    const namesIn = (tab: (typeof fake.tabs)[number]) => held(tab).map(({ name }) => name as string);
    const first = await sync(BEFORE, note('lead'), ...library);
    assert.equal(first.code, 0, first.stdout + first.stderr);
    fake.active = 0;

    const dry = await sync(AFTER, note('body'), '--prune', '--dry-run', ...library);
    assert.equal(dry.code, 1);
    assert.deepEqual(namesIn(kit()).sort(), ['body', 'lead', 'pad', 'surface'], 'a dry run removes nothing');
    fake.active = 0;

    const done = await sync(AFTER, note('body'), '--prune', '--allow-breaking', ...library);
    assert.equal(done.code, 0, done.stdout + done.stderr);
    assert.ok(done.stdout.indexOf('removed the variable "pad" of "Demo"') < done.stdout.indexOf('as version 2'), done.stdout);
    assert.deepEqual(namesIn(kit()).sort(), ['body', 'surface']);
    assert.deepEqual(namesIn(fake.tabs[0]).sort(), ['body', 'lead', 'pad', 'surface']);
    assert.match(done.stdout, /The lock in "Untitled" holds "kit" .*: 1 component · 1 style · 1 variable\./);
  });

  it('finds a style renamed by hand for a component that names it, in a dry run and a real one', async () => {
    await built();
    const lead = fake.tabs[0].styles.find((style) => style.name === 'lead')!;
    lead.name = 'Intro';

    const dry = await sync(BEFORE, note('lead'), '--dry-run');
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stdout, /Style plan: .* · 1 renames/);
    assert.match(
      dry.stdout,
      /\n {2}warning: Demo\.lead — The style of "Demo\.lead" was renamed "Intro" in Figma; it is named "lead" again\.\n/,
    );
    assert.deepEqual([lead.name, dry.wrote], ['Intro', []]);

    const real = await sync(BEFORE, note('lead'));
    assert.equal(real.code, 0, real.stderr);
    assert.match(real.stdout, /warning: Demo\.lead — The style of "Demo\.lead" was renamed "Intro" in Figma; it is named "lead" again\./);
    assert.match(real.stdout, /Note: 0 steps/);
    assert.equal(fake.tabs[0].styles.find((style) => style.id === lead.id)!.name, 'lead');
  });

  it("leaves another document's set alone, and with no document says why it deletes none", async () => {
    const other = BEFORE.replace('"Demo"', '"Other"');
    const card = 'component Card\nFRAME Card layoutMode=VERTICAL\n';
    await built();
    assert.equal((await sync(other, card)).code, 0);
    const sets = () =>
      fake.tabs[0].pages.flatMap((page) => page.children ?? []).flatMap(({ type, name }) => (type === 'COMPONENT_SET' ? [name] : []));
    assert.deepEqual(sets().sort(), ['Card', 'Note']);

    const plain = await sync(other, card, '--dry-run');
    assert.doesNotMatch(plain.stdout, /declared by no file/);
    const pruned = await sync(other, card, '--prune', '--allow-breaking');
    assert.equal(pruned.code, 0, pruned.stdout + pruned.stderr);
    assert.deepEqual(sets().sort(), ['Card', 'Note']);

    let said = '';
    const io: Io = {
      cwd: '/',
      readFile: () => card,
      stdout: (line) => (said += line),
      stderr: (line) => (said += line),
      pairingFile: '/never-written',
    };
    const code = await main(['components', 'card.component.kdl', '--figcraft', String(fake.port), '--prune', '--allow-breaking'], io);
    assert.equal(code, 0, said);
    assert.match(
      said,
      /^warning: 1 set is declared by no file of this run and is left alone: "Note"; it was built from the token document "Demo"/m,
    );
    assert.deepEqual(sets().sort(), ['Card', 'Note']);

    // What that command builds records none, though this process still holds "Other": any run may list it.
    io.readFile = () => 'component Loose\nFRAME Loose layoutMode=VERTICAL\n';
    assert.equal(await main(['components', 'loose.component.kdl', '--figcraft', String(fake.port)], io), 0, said);
    assert.match((await sync(BEFORE, note('lead'), '--prune', '--dry-run')).stdout, /breaking: the set "Loose"/);
  });

  it('says which sets another document built, dry and real, with the same exit code, and once', async () => {
    const other = BEFORE.replace('"Demo"', '"Other"');
    const card = 'component Card\nFRAME Card layoutMode=VERTICAL\n';
    const TAKEN =
      'warning: 1 set is built from the token document "Demo": "Card"; this run takes it, and it counts as built from this run\'s ' +
      'document from now on. If both documents are built into this file, each run takes it back.\n';
    assert.equal((await sync(BEFORE, card)).code, 0);
    assert.ok(!(await sync(BEFORE, card, '--dry-run')).stdout.includes('is built from'));
    for (const flags of [['--dry-run'], ['--dry-run', '--skip-unchanged'], ['--skip-unchanged']]) {
      const run = await sync(other, card, ...flags);
      assert.equal(run.code, 0, run.stderr);
      assert.equal(run.stdout.split(TAKEN).length, 2, `${flags}: ${run.stdout}`);
    }
    const again = await sync(other, card, '--skip-unchanged');
    assert.match(again.stdout, /Card: unchanged/);
    assert.ok(!again.stdout.includes('is built from'), again.stdout);
  });
});

describe('--prune of token files named by their folder', () => {
  let fake: FakeFigcraft;
  beforeEach(async () => {
    fake = await startFakeFigcraft();
  });
  afterEach(() => fake.close());

  const TOKENS = JSON.stringify({ surface: color(0.9, 0.9, 0.9) });
  const CARD = 'component Card\nFRAME Card layoutMode=VERTICAL\n';
  const at = async (argv: string[], entry = TOKENS) => {
    const from = fake.labels.length;
    let stdout = '';
    let stderr = '';
    const io: Io = {
      cwd: '/repo',
      readFile: (path) => (path.endsWith('.json') ? entry : CARD),
      stdout: (line) => (stdout += line),
      stderr: (line) => (stderr += line),
      pairingFile: '/never-written',
    };
    const code = await main([...argv, '--figcraft', String(fake.port)], io);
    return { code, stdout, stderr, asked: fake.labels.length - from };
  };
  const ONE = ['design/tokens/a.tokens.json'];
  const TWO = [...ONE, 'design/tokens/b.tokens.json'];
  const CARDS = ['card.component.kdl'];
  const PRUNE = ['--prune', '--allow-breaking'];
  const COMMANDS: [string, string[]][] = [
    ['variables, one file', ['variables', ...ONE]],
    ['variables, two files', ['variables', ...TWO]],
    ['sync', ['sync', ...TWO, ...CARDS]],
    ['components', ['components', ...CARDS, '--resolver', ...ONE]],
  ];
  const STOPPED =
    '--prune with --allow-breaking needs --name here, and nothing was written: the token files were given with no --name, so the name in use, ' +
    '"tokens", is only that of their folder. Another system whose folder has the same name would count as the same one, and what it built ' +
    'would be removed too. To keep the name in use, pass --name "tokens".\n';
  const NOTE =
    'note: a run with --prune and --allow-breaking will need --name "tokens": the token files were given with no --name, ' +
    'so the name in use is only that of their folder.\n';

  for (const [what, argv] of COMMANDS)
    it(`${what}: the real removal stops before it reaches the file, and runs with that name`, async () => {
      assert.deepEqual(await at([...argv, ...PRUNE]), { code: 1, stdout: '', stderr: STOPPED, asked: 0 });
      const named = await at([...argv, ...PRUNE, '--name', 'tokens']);
      assert.equal(named.code, 0, named.stdout + named.stderr);
      assert.ok(named.asked > 0);
    });

  it('a dry run of it says so in a line and exits as before', async () => {
    for (const [what, argv] of COMMANDS)
      for (const flags of [['--prune'], PRUNE]) {
        const dry = await at([...argv, ...flags, '--dry-run']);
        assert.deepEqual([dry.code, dry.stdout.split(NOTE).length], [0, 2], `${what}: ${dry.stdout}${dry.stderr}`);
        assert.ok(!(await at([...argv, ...flags, '--dry-run', '--name', 'tokens'])).stdout.includes('will need --name'));
      }
  });

  it('every other run is as before: no --allow-breaking, no --prune, no tokens, a resolver document', async () => {
    const sync = ['sync', ...TWO, ...CARDS];
    for (const run of [
      await at([...sync, '--prune']),
      await at([...sync, '--allow-breaking']),
      await at(['components', ...CARDS, ...PRUNE]),
      await at(['variables', 'design/tokens/kit.json', ...PRUNE], document({ surface: color(0.9, 0.9, 0.9) })),
      await at(['variables', 'design/tokens/kit.json', '--prune', '--dry-run'], document({ surface: color(0.9, 0.9, 0.9) })),
    ]) {
      assert.equal(run.code, 0, run.stdout + run.stderr);
      assert.doesNotMatch(run.stdout + run.stderr, /--name/);
    }
  });
});
