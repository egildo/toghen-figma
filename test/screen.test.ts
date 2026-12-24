/**
 * The screen's pure parts, run in Node: what each element draws from a state, what the result surface shows, and
 * where the Sync pane takes its drift note from. The page is the small shim of `support/screen.ts`, so nothing is
 * laid out; what is checked is the markup and the state. The look is the preview's to check.
 *
 * The design system is synthetic: one collection, `ds`, with a light mode and a few colour tokens.
 */

import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { draw, fire, make, mount, screen, sent, words } from './support/screen.js';
import type { StepSummary } from '../shared/components/steps.js';

let state: any;
let sync: any;
let tokens: any;
let results: any;
let clock: (iso: string) => string;

before(async () => {
  state = await screen('state.js');
  await screen('components/status-bar.js');
  await screen('components/popover.js');
  sync = await screen('components/pane-sync.js');
  tokens = await screen('components/pane-tokens.js');
  results = await screen('components/results.js');
  clock = (await screen('format.js')).formatClock;
  await screen('main.js');
});

const at = (time: string) => `2026-11-23T${time}:00.000Z`;
const mode = (agrees: boolean) => ({
  mode: 'ds / light',
  present: true,
  documentValue: '#111111',
  figmaValue: agrees ? '#111111' : '#222222',
  agrees,
});
const report = (path: string, tokenState: string, extra = {}) => ({
  path,
  type: 'color',
  state: tokenState,
  modes: [mode(tokenState !== 'drifted')],
  ...extra,
});
const loaded = (patch: object) => ({
  ...state.getState(),
  documentLoaded: true,
  documentName: 'ds',
  syncState: { hasRecord: true, documentTokenCount: 3, coveredCount: 3, partialCount: 0 },
  ...patch,
});
/** The Tokens pane's look: two drifted variables. */
const lookedAt = (time: string, drifted: number) => ({
  checkedAt: at(time),
  collectionName: 'ds',
  counts: { drifted },
  tokens: Array.from({ length: drifted }, (_, n) => report(`ds.color.c${n}`, 'drifted')),
});
const planOf = (planType: string, drifted: number) => ({ planType, operations: [], summary: { drifted } });
/** A message from the main thread, as the window hears it. */
const receive = (type: string, payload: object = {}) =>
  (globalThis as any).window.onmessage({ data: { pluginMessage: { type, payload } } });
const syncLineOf = (html: string) => words(html).match(/In this Figma file.*?(?= Sync Variables)/)?.[0] ?? '';

describe('a letter being composed, by a dead key or an input method, is left alone', () => {
  /** A field whose markup holds what the state says was typed. */
  const fieldOf = async () => {
    const { TgElement } = await screen('components/base.js');
    // The class itself: `make` replaces `patch`, which is what is tested here.
    class Field extends TgElement {
      update(typed: string) {
        this.patch(`<input value="${typed}">`);
      }
    }
    const field: any = new Field();
    field.isConnected = true;
    field.connectedCallback();
    field.state = '';
    return field;
  };

  it('redraws nothing until the composition ends, then what the state says', async () => {
    const field = await fieldOf();
    fire(field, 'compositionstart', 'input');
    field.state = '\u00b4';
    assert.equal(field.innerHTML, '<input value="">', 'the input the letter is being composed into stays');
    field.state = '\u00e9';
    fire(field, 'compositionend', 'input');
    await new Promise((drawn) => setTimeout(drawn));
    assert.equal(field.innerHTML, '<input value="\u00e9">');
    field.state = '\u00e9t';
    assert.equal(field.innerHTML, '<input value="\u00e9t">');
  });

  it('keeps the letter where the browser types it after the end, as Firefox does', async () => {
    const field = await fieldOf();
    fire(field, 'compositionstart', 'input');
    field.state = '\u00b4';
    fire(field, 'compositionend', 'input');
    assert.equal(field.innerHTML, '<input value="">', 'the input still to hear of the letter stays');
    field.state = '\u00e9';
    assert.equal(field.innerHTML, '<input value="\u00e9">');
  });
});

describe('text in an attribute is escaped for an attribute', () => {
  const hostile = 'a" onmouseover="alert(1)" x="';

  it("the status bar's error tooltip", () => {
    const html = draw('tg-status-bar', { ...state.getState(), status: 'error', errorMessage: `${hostile}.json is not an overrides map` });
    // No tag gains a handler: the quote stays inside the title.
    assert.doesNotMatch(html, /<[^>]*\son\w+="/);
    assert.match(html, /title="a&quot; onmouseover=&quot;alert\(1\)&quot; x=&quot;\.json is not an overrides map"/);
  });

  it("the popover's label is the words, and its markup escapes them once", () => {
    const popover = make('tg-popover');
    const inspection = {
      checkedAt: at('10:00'),
      collectionName: 'ds',
      counts: { drifted: 1 },
      tokens: [{ ...report('ds.color.a&b', 'drifted'), modes: [{ ...mode(false), mode: 'ds / dark & dim' }] }],
    };
    popover.update({ ...loaded({ inspection }), activePanel: 'tokens', popover: { path: 'ds.color.a&b', x: 0, y: 0, panel: 'tokens' } });
    assert.equal(popover.getAttribute('aria-label'), 'Drifted in dark & dim: color.a&b');
    assert.match(popover.html, /Drifted in dark &amp; dim</);
  });
});

describe('the drift note claims only what a check covering those tokens found (R11)', () => {
  it('a style plan that found none does not clear the variables the Tokens pane found drifted', () => {
    const s = loaded({ inspection: lookedAt('10:00', 2), plan: planOf('style_sync', 0), planAt: at('10:05') });
    const drift = sync.driftKnownFrom(s);
    assert.equal(drift.count, 2);
    assert.match(drift.source, /^inspected /);
    const line = syncLineOf(draw('tg-pane-sync', s));
    assert.match(line, /2 drifted \(inspected [^)]+\)/);
    assert.doesNotMatch(line, /no drift/);
  });

  it('a style plan and a look that both found drift are both counted, and both named', () => {
    const drift = sync.driftKnownFrom(loaded({ inspection: lookedAt('10:00', 2), plan: planOf('style_sync', 1), planAt: at('10:05') }));
    assert.equal(drift.count, 3);
    assert.match(drift.source, /^inspected .+, planned /);
  });

  it('a style plan alone clears only the styles, and says so', () => {
    const s = loaded({ plan: planOf('style_sync', 0), planAt: at('10:05') });
    const line = syncLineOf(draw('tg-pane-sync', s));
    assert.match(line, /no drift in styles \(planned [^)]+\)/);
  });

  it('a variable plan and the look check the same tokens, so the more recent one answers', () => {
    const newer = sync.driftKnownFrom(loaded({ inspection: lookedAt('10:00', 2), plan: planOf('variable_sync', 0), planAt: at('10:05') }));
    assert.equal(newer.count, 0);
    assert.match(newer.source, /^planned /);
    const line = syncLineOf(draw('tg-pane-sync', loaded({ inspection: lookedAt('10:00', 0) })));
    assert.match(line, /no drift \(inspected [^)]+\)/);
    assert.doesNotMatch(line, /in styles/);
  });

  it('nothing looked: no note at all', () => {
    assert.equal(sync.driftKnownFrom(loaded({})), null);
  });
});

describe("the Sync pane's commands say what they make", () => {
  it('the styles a style sync makes, a gradient as a paint style among them', () => {
    assert.match(words(draw('tg-pane-sync', loaded({}))), /Styles ?text, effect, paint/);
  });
});

describe("a collection's dot reads every state the Tokens pane reads, the same way (R16)", () => {
  const collectionDot = (tokenState: string) => {
    const s = loaded({
      inspection: { checkedAt: at('10:00'), collectionName: 'ds', counts: {}, tokens: [report('ds.color.a', tokenState)] },
      docCollections: [{ name: 'ds', modes: ['light'], variableCount: 1 }],
      figmaCollections: [{ id: '1', name: 'ds', modes: [], variableCount: 1 }],
    });
    const table = draw('tg-pane-sync', s).match(/<table class="tg-table collections">.*?<\/table>/)?.[0] ?? '';
    const dot = table.match(/<tg-dot(?: data-state="([a-z]+)")?/)?.[1] ?? 'none';
    return { dot, pane: tokens.tokenModel({ ...s, tokenGraph: null }).byPath.get('ds.color.a').dot };
  };

  for (const tokenState of ['current', 'drifted', 'outdated', 'absent', 'blocked', 'adopted', 'not_inspected']) {
    it(tokenState, () => {
      const { dot, pane } = collectionDot(tokenState);
      assert.equal(dot, pane);
    });
  }

  it('an adopted token is not "looked, and agrees"', () => {
    assert.equal(collectionDot('adopted').dot, 'unread');
  });
});

describe('drift upstream is found whatever order the document lists its tokens in', () => {
  // `a` points at `b` in one context and at `c` in another, and `b` at `a` in a third: no context holds a cycle, the graph does.
  const references: Record<string, string[]> = { a: ['b', 'c'], b: ['a'], c: [] };
  const upstreamIn = (order: string[]) => {
    const graph = {
      modes: ['light'],
      tokens: order.map((name) => ({
        path: `ds.${name}`,
        type: 'color',
        valueByMode: { light: '#111111' },
        references: references[name].map((to) => `ds.${to}`),
        referencedBy: order.filter((from) => references[from].includes(name)).map((from) => `ds.${from}`),
      })),
    };
    const reports = order.map((name) => report(`ds.${name}`, name === 'c' ? 'drifted' : 'current'));
    const { byPath } = tokens.tokenModel({ tokenGraph: graph, inspection: { tokens: reports } });
    return ['a', 'b', 'c'].map((name) => [byPath.get(`ds.${name}`).dot, byPath.get(`ds.${name}`).upstreamOf]);
  };

  for (const order of [
    ['a', 'b', 'c'],
    ['b', 'a', 'c'],
  ])
    it(`${order.join(', ')}: each names the token on the way to the drift`, () => {
      assert.deepEqual(upstreamIn(order), [
        ['upstream', 'ds.c'],
        ['upstream', 'ds.a'],
        ['drifted', undefined],
      ]);
    });
});

describe('Cancel leaves the screen busy until the run says it is over', () => {
  it('stays running, with Execute off, until OPERATION_COMPLETE', () => {
    const surface = make('tg-results');
    surface.setup();
    const build = {
      componentResult: { name: 'Badge', report: { dryRun: true, steps: [], notes: [], warnings: [], pending: [] } },
      resultsExecute: { type: 'EXECUTE_BUILD', payload: { name: 'Badge' } },
    };
    state.setState({ ...loaded({ plan: planOf('variable_sync', 0) }), ...build, status: 'running' });
    sent.length = 0;

    fire(surface, 'click', '[data-action="cancel"]');
    assert.deepEqual(
      sent.map((command) => command.type),
      ['CANCEL_OPERATION'],
    );
    assert.equal(state.getState().status, 'running');
    assert.equal(results.resultView(state.getState()).footer.execute.disabled, true);
    assert.match(draw('tg-pane-sync', state.getState()), /data-action="execute-variables" disabled/);

    receive('OPERATION_COMPLETE', { applied: 1, skipped: 0, failed: 0, cancelled: 3, results: [] });
    assert.equal(state.getState().status, 'complete');
  });
});

describe('the status bar says "error" only while there is one to say (R11)', () => {
  it('a command that clears the message clears the status', () => {
    state.setState({ ...loaded({}), activePanel: 'tokens' });
    receive('ERROR', { message: 'The page could not be read', commandType: 'COUNT_BOUND_LAYERS' });
    assert.equal(state.getState().status, 'error');
    receive('CORRESPONDENCE', lookedAt('10:00', 0));
    assert.equal(state.getState().errorMessage, null);
    assert.equal(state.getState().status, 'idle');
  });

  it('and a command that is running stays running', () => {
    state.setState({ status: 'running', errorMessage: null });
    state.setState({ errorMessage: null });
    assert.equal(state.getState().status, 'running');
  });
});

describe('what was counted or opened on the file as it was goes when the file moves (R11)', () => {
  const counted = { variableName: 'color/c0', ids: ['1:1', '1:2'], pageName: 'First' };
  const drifted = () => {
    const look = lookedAt('10:00', 1);
    return { ...look, tokens: [{ ...look.tokens[0], variableName: 'color/c0' }] };
  };
  /** The screen on `activePanel`, a drifted token's popover open and its layers counted. */
  const stage = (activePanel: string, patch = {}) => {
    state.setState({
      ...loaded({ inspection: drifted() }),
      status: 'idle',
      activePanel,
      pageId: '0:1',
      selectionReading: false,
      boundLayers: { 'color/c0': counted },
      popover: { path: 'ds.color.c0', x: 0, y: 0, panel: activePanel },
      ...patch,
    });
    sent.length = 0;
  };
  const asked = (type: string) => sent.filter((command) => command.type === type).length;
  const run = (dryRun: boolean) => ({
    component: 'Badge',
    report: { dryRun, steps: [], created: [], updated: [], deleted: [], notes: [], breaking: [], warnings: [], pending: [] },
  });
  const done = { applied: 1, skipped: 0, failed: 0, cancelled: 0, results: [] };

  const moves: [string, string, () => object][] = [
    ['another document', 'DOCUMENT_LOADED', () => ({ name: 'other', tokenCount: 1, modifiers: {}, modes: ['default'] })],
    ['a new look', 'CORRESPONDENCE', drifted],
    ['a run', 'OPERATION_COMPLETE', () => done],
    ['a component run that wrote', 'COMPONENT_RUN', () => run(false)],
    ['a change of page', 'SELECTION_CHANGED', () => ({ ids: [], names: [], count: 0, pageId: '0:2' })],
  ];
  for (const [what, type, payload] of moves)
    it(`${what} closes the popover`, () => {
      stage('sync');
      receive(type, payload());
      assert.equal(state.getState().popover, null);
    });

  for (const [what, type, payload] of moves.slice(1))
    it(`${what} clears the layer counts`, () => {
      stage('sync');
      receive(type, payload());
      assert.deepEqual(state.getState().boundLayers, {});
    });

  it('a dry run and a selection on the same page leave both', () => {
    stage('sync');
    receive('COMPONENT_RUN', run(true));
    receive('SELECTION_CHANGED', { ids: ['1:1'], names: ['Card'], count: 1, pageId: '0:1' });
    assert.deepEqual(state.getState().boundLayers, { 'color/c0': counted });
    assert.notEqual(state.getState().popover, null);
  });

  it('a build from the screen that wrote has the Apply pane read its layers again', () => {
    stage('apply');
    receive('COMPONENT_RUN', run(true));
    assert.equal(asked('READ_SELECTION_BINDINGS'), 0);
    receive('COMPONENT_RUN', run(false));
    assert.equal(asked('READ_SELECTION_BINDINGS'), 1);
  });

  it('a run of files from the command line has it read once, at the end, which clears the counts if it removed any', async () => {
    const { sendFromCommandLine } = await screen('commandBus.js');
    stage('apply');
    // Each file waits for the answer to the one before, so a read asked between two of them would be answered between them.
    for (const _file of ['badge', 'tag']) {
      sendFromCommandLine({ type: 'RUN_COMPONENT', payload: {} });
      receive('COMPONENT_RUN', run(false));
      state.setState({ selectionReading: false });
    }
    assert.equal(asked('READ_SELECTION_BINDINGS'), 0);
    state.setState({ boundLayers: { 'color/c0': counted } });
    sendFromCommandLine({ type: 'FINISH_COMPONENTS', payload: {} });
    receive('COMPONENTS_FINISHED', { removed: ['removed "kind=loud" (1:1)'], moved: [], notes: [] });
    assert.equal(asked('READ_SELECTION_BINDINGS'), 1);
    assert.deepEqual(state.getState().boundLayers, {});
  });

  it('a change of page has the Apply pane read the page again, when that is its scope', () => {
    stage('apply', { selectionScope: 'page' });
    receive('SELECTION_CHANGED', { ids: ['1:1'], names: ['Card'], count: 1, pageId: '0:1' });
    assert.equal(asked('READ_SELECTION_BINDINGS'), 0);
    receive('SELECTION_CHANGED', { ids: [], names: [], count: 0, pageId: '0:2' });
    assert.equal(asked('READ_SELECTION_BINDINGS'), 1);
    state.setState({ selectionScope: 'selection' });
  });

  it('a count that failed says so, and is not asked again until the next look', () => {
    stage('tokens', { boundLayers: { 'color/c0': null }, inspectOpenPath: 'ds.color.c0', tokensTrail: ['ds', 'ds.color'] });
    receive('ERROR', { message: 'The page could not be read', commandType: 'COUNT_BOUND_LAYERS' });
    assert.match(words(draw('tg-pane-tokens', state.getState())), /bound to could not count/);
    assert.match(words(draw('tg-popover', state.getState())), /could not count/);
    assert.notEqual(state.getState().boundLayers['color/c0'], undefined);
    receive('CORRESPONDENCE', drifted());
    assert.deepEqual(state.getState().boundLayers, {});
  });
});

describe('the picture of the tokens survives a run, and says when it was taken (R15)', () => {
  const done = { applied: 1, skipped: 0, failed: 0, cancelled: 0, results: [] };
  const looks = () => sent.filter((command) => command.type === 'INSPECT_CORRESPONDENCE').length;
  /** The screen on `activePanel`, holding a picture taken at 10:00. */
  const stage = (activePanel: string) => {
    const inspection = lookedAt('10:00', 2);
    state.setState({
      ...loaded({ inspection, tokenGraph: { modes: ['light'], tokens: [] } }),
      status: 'running',
      activePanel,
      inspecting: false,
      selectionReading: false,
      popover: null,
    });
    sent.length = 0;
    return inspection;
  };

  it('a run behind another pane keeps it, and neither the run nor opening Tokens looks again', async () => {
    const inspection = stage('sync');
    receive('OPERATION_COMPLETE', done);
    assert.equal(state.getState().inspection, inspection);
    // What opening the pane does: it comes in front, and looks if it has nothing to show.
    state.setState({ activePanel: 'tokens' });
    (await screen('inspect.js')).inspectIfShowing();
    assert.equal(looks(), 0);
    assert.match(words(draw('tg-pane-tokens', state.getState())), new RegExp(`looked ${clock(at('10:00'))}`));
  });

  it('with Tokens in front a run has it look once, and the old picture stays until the answer', () => {
    const inspection = stage('tokens');
    receive('OPERATION_COMPLETE', done);
    assert.equal(looks(), 1);
    assert.equal(state.getState().inspection, inspection);
    receive('CORRESPONDENCE', lookedAt('10:05', 0));
    assert.equal(state.getState().inspection.checkedAt, at('10:05'));
  });

  it('another document clears it', () => {
    stage('sync');
    receive('DOCUMENT_LOADED', { name: 'other', tokenCount: 1, modifiers: {}, modes: ['default'] });
    assert.equal(state.getState().inspection, null);
  });

  describe('the document that is already loaded, loaded again', () => {
    const again = (changed: string[]) =>
      receive('DOCUMENT_LOADED', { name: 'ds', tokenCount: 2, modifiers: {}, modes: ['light'], changed });
    const graph = (value: string) => ({
      modes: ['light'],
      tokens: ['ds.color.c0', 'ds.color.c1'].map((path) => ({
        path,
        type: 'color',
        valueByMode: { light: value },
        references: [],
        referencedBy: [],
      })),
    });

    it('unchanged, keeps the picture with its time, and what is open in it', () => {
      const inspection = stage('sync');
      state.setState({ tokensTrail: ['ds', 'ds.color'], inspectOpenPath: 'ds.color.c0' });
      again([]);
      assert.equal(state.getState().inspection, inspection);
      assert.equal(state.getState().inspectOpenPath, 'ds.color.c0');
      assert.deepEqual(state.getState().tokensTrail, ['ds', 'ds.color']);
      assert.equal(looks(), 0);
    });

    it('takes a token that changed out of it, so no old value stands beside the new one', () => {
      stage('sync');
      state.setState({ tokensTrail: ['ds', 'ds.color'], inspectOpenPath: 'ds.color.c0' });
      again(['ds.color.c0']);
      receive('TOKEN_GRAPH', graph('#333333'));
      const { inspection } = state.getState();
      assert.equal(inspection.checkedAt, at('10:00'));
      assert.deepEqual(
        inspection.tokens.map((token: any) => token.path),
        ['ds.color.c1'],
      );
      assert.equal(inspection.counts.drifted, 1);
      const pane = words(draw('tg-pane-tokens', state.getState()));
      assert.match(pane, /#333333 not looked/);
      assert.match(pane, /1 not inspected/);
      assert.doesNotMatch(pane, /#111111/);
      assert.match(pane, /bound to not looked/, 'nobody has looked for its variable, so none is said to be missing (R11)');
    });

    it('a token a whole look has no answer for, a folded part, has no variable, and is not said to be unlooked at', () => {
      const inspection = stage('sync');
      state.setState({
        inspection: { ...inspection, tokens: inspection.tokens.slice(1) },
        tokensTrail: ['ds', 'ds.color'],
        inspectOpenPath: 'ds.color.c0',
        tokenGraph: graph('#333333'),
      });
      const none = /bound to no variable to be bound to/;
      assert.match(words(draw('tg-pane-tokens', state.getState())), none);
      // One the look did answer for, such as a style's token, has none whatever else has left the picture.
      state.setState({ inspection: { ...inspection, tokens: inspection.tokens.slice(0, 1), partial: true } });
      assert.match(words(draw('tg-pane-tokens', state.getState())), none);
    });

    it('and the Differences filter does not say that nothing differs', () => {
      stage('sync');
      const [kept, gone] = lookedAt('10:00', 2).tokens;
      state.setState({
        inspection: { ...lookedAt('10:00', 1), tokens: [{ ...kept, state: 'current', modes: [mode(true)] }, gone] },
        inspectOnlyDifferences: true,
      });
      again(['ds.color.c1']);
      receive('TOKEN_GRAPH', graph('#333333'));
      const pane = words(draw('tg-pane-tokens', state.getState()));
      state.setState({ inspectOnlyDifferences: false });
      assert.match(pane, /Nothing differs among the tokens inspected\./);
    });

    it('and gives no all-clear for what is no longer in it (R11, R16)', () => {
      stage('sync');
      const [kept, gone] = lookedAt('10:00', 2).tokens;
      state.setState({
        inspection: { ...lookedAt('10:00', 1), tokens: [{ ...kept, state: 'current', modes: [mode(true)] }, gone] },
        docCollections: [{ name: 'ds', modes: ['light'], variableCount: 2 }],
      });
      receive('DOCUMENT_LOADED', {
        name: 'ds',
        tokenCount: 2,
        modifiers: {},
        modes: ['light'],
        collections: [{ name: 'ds', modes: ['light'], variableCount: 2 }],
        changed: ['ds.color.c1'],
      });
      receive('FIGMA_COLLECTIONS', [{ id: '1', name: 'ds', modes: [], variableCount: 2 }]);
      const html = draw('tg-pane-sync', state.getState());
      assert.doesNotMatch(words(html), /no drift/);
      assert.match(html.match(/<table class="tg-table collections">.*?<\/table>/)?.[0] ?? '', /data-state="unread"/);
      again([]);
      assert.doesNotMatch(words(draw('tg-pane-sync', state.getState())), /no drift/, 'nor after one more load');
    });

    it('clears it when nothing in it is left', () => {
      stage('sync');
      again(['ds.color.c0', 'ds.color.c1']);
      assert.equal(state.getState().inspection, null);
    });

    it('looks again with Tokens in front, and the picture stays until the answer', () => {
      const inspection = stage('tokens');
      again([]);
      assert.equal(looks(), 1);
      assert.equal(state.getState().inspection, inspection);
      state.setState({ inspecting: false });
    });
  });

  it("Sync says its time beside the collections' own", () => {
    const s = loaded({ inspection: lookedAt('10:00', 2), collectionsAt: at('10:05') });
    const time = `looked ${clock(at('10:05'))} · tokens inspected ${clock(at('10:00'))}`;
    assert.ok(words(draw('tg-pane-sync', s)).includes(time));
    assert.ok(!words(draw('tg-pane-sync', { ...s, inspection: null })).includes('tokens inspected'));
  });

  it('Apply says it beside the counts', () => {
    const selectionBindings = {
      scope: 'selection',
      readAt: at('10:05'),
      nodes: [{ id: '1:1', name: 'Card', kind: 'FRAME', fields: [], properties: [] }],
    };
    const s = loaded({ inspection: lookedAt('10:00', 2), selectionScope: 'selection', selectionBindings });
    assert.ok(words(draw('tg-pane-apply', s)).includes(`tokens inspected ${clock(at('10:00'))}`));
    assert.ok(!words(draw('tg-pane-apply', { ...s, inspection: null })).includes('tokens inspected'));
  });

  it('and so does the popover of a dot in it', () => {
    const s = loaded({ inspection: lookedAt('10:00', 1), activePanel: 'tokens' });
    const popover = draw('tg-popover', { ...s, popover: { path: 'ds.color.c0', x: 0, y: 0, panel: 'tokens' } });
    assert.ok(words(popover).includes(`Looked ${clock(at('10:00'))}`));
  });
});

describe('a link into Tokens shows what it names, whatever was searched there', () => {
  /** In front on `activePanel`, with a search standing in Tokens that hides every colour. */
  const stage = (activePanel: string, patch = {}) => {
    state.setState({
      ...loaded({ inspection: lookedAt('10:00', 2) }),
      activePanel,
      inspecting: false,
      tokenGraph: { modes: ['light'], tokens: [] },
      tokensQuery: 'space',
      inspectOnlyDifferences: false,
      inspectOpenPath: null,
      boundLayers: {},
      popover: null,
      ...patch,
    });
    sent.length = 0;
  };
  const drawn = () => draw('tg-pane-tokens', state.getState());

  it("Apply's link, which also has the pane look", () => {
    stage('apply', { inspection: null });
    fire(mount('tg-pane-apply'), 'click', '[data-goto]', { dataset: { goto: 'ds.color.c0' } });
    assert.deepEqual(
      sent.map((command) => command.type),
      ['INSPECT_CORRESPONDENCE'],
    );
    receive('CORRESPONDENCE', lookedAt('10:00', 2));
    assert.match(drawn(), /data-open-token="ds\.color\.c0" aria-selected="true"/);
  });

  it("the popover's Open in Tokens", () => {
    stage('sync', { popover: { path: 'ds.color.c0', x: 0, y: 0, panel: 'sync' } });
    fire(mount('tg-popover'), 'click', '[data-action="open-in-tokens"]');
    assert.equal(state.getState().popover, null);
    assert.match(drawn(), /data-open-token="ds\.color\.c0" aria-selected="true"/);
  });

  it('a link in Tokens, which leaves a search that shows its token', () => {
    stage('tokens', { tokensQuery: 'color' });
    fire(mount('tg-pane-tokens'), 'click', '[data-goto]', { dataset: { goto: 'ds.color.c1' } });
    assert.equal(state.getState().tokensQuery, 'color');
    assert.match(drawn(), /data-open-token="ds\.color\.c1" aria-selected="true"/);
  });

  it("the Sync pane's count of drifted tokens", () => {
    stage('sync');
    fire(mount('tg-pane-sync'), 'click', '[data-action="open-drift"]');
    assert.match(drawn(), /data-open-token="ds\.color\.c0"/);
  });

  it('and an empty browser says which of the two filters emptied it (R11)', () => {
    const emptied = (patch: object) => {
      stage('tokens', patch);
      return words(drawn().match(/<p class="empty-line">.*?<\/p>/)?.[0] ?? '');
    };
    assert.equal(emptied({ inspectOnlyDifferences: true }), 'No token matches.');
    assert.equal(emptied({ inspectOnlyDifferences: true, inspection: lookedAt('10:00', 0), tokensQuery: '' }), 'Nothing differs.');
    assert.match(emptied({ inspectOnlyDifferences: true, inspection: null }), /^Nothing has been compared yet\./);
  });
});

describe("Export's context pickers show the context the export takes (R10)", () => {
  const document = (contexts: string[], preset: string) => ({
    name: 'ds',
    tokenCount: 1,
    modes: contexts,
    modifiers: { theme: contexts },
    modifierDefaults: { theme: preset },
  });
  /** What the picker holds as drawn: `data-controlled` keeps a redraw from putting back what the last document's held. */
  const picked = () => {
    const picker =
      draw('tg-pane-sync', state.getState()).match(/<select id="export-theme"[^>]* data-controlled[^>]*>.*?<\/select>/)?.[0] ?? '';
    return picker.match(/<option value="([^"]*)" selected>/)?.[1];
  };

  it("starts at the default, keeps a pick, and starts again at the next document's default", () => {
    receive('DOCUMENT_LOADED', document(['light', 'dark'], 'light'));
    assert.equal(picked(), 'light');
    fire(mount('tg-pane-sync'), 'change', '[data-export-modifier]', { dataset: { exportModifier: 'theme' }, value: 'dark' });
    assert.equal(picked(), 'dark');

    receive('DOCUMENT_LOADED', document(['day', 'night'], 'day'));
    assert.equal(picked(), 'day');
    receive('DOCUMENT_LOADED', document(['day', 'night'], 'night'));
    assert.equal(picked(), 'night');
  });
});

describe("Apply's Execute runs the plan the settings on screen would ask for, and no other (R10)", () => {
  const on = (action: string) => {
    const button = draw('tg-pane-apply', state.getState()).match(new RegExp(`<button[^>]* data-action="${action}"[^>]*>`))?.[0];
    assert.ok(button, `no button ${action}`);
    return !button.includes(' disabled');
  };
  /** Presses Plan as a person does, and answers it. */
  const plan = (action: string, planType: string) => {
    fire(mount('tg-pane-apply'), 'click', `[data-action="${action}"]`);
    receive('PLAN_READY', planOf(planType, 0));
  };
  const settings = {
    activePanel: 'apply',
    status: 'idle',
    plan: null,
    planAsked: null,
    pendingBind: null,
    selectionScope: 'selection',
    applyTokens: 'space.sm',
    applyField: '',
    applyKinds: ['frames', 'instances', 'components'],
    conventionsLoaded: true,
    tokenGraph: {
      modes: ['light'],
      tokens: ['ds.space.sm', 'ds.space.md'].map((path) => ({
        path,
        type: 'dimension',
        valueByMode: { light: '4px' },
        references: [],
        referencedBy: [],
      })),
    },
  };

  const before = (change: object) => Object.fromEntries(Object.keys(change).map((key) => [key, (settings as any)[key]]));
  for (const [what, change] of Object.entries({
    token: { applyTokens: 'space.md' },
    field: { applyField: 'width' },
    scope: { selectionScope: 'file' },
    kinds: { applyKinds: ['frames'] },
  }))
    it(`the ${what} changed since Plan turns it off, and changed back turns it on`, () => {
      state.setState({ ...loaded({}), ...settings });
      plan('plan-apply', 'apply');
      assert.equal(on('execute-apply'), true);
      state.setState(change);
      assert.equal(on('execute-apply'), false);
      state.setState(before(change));
      assert.equal(on('execute-apply'), true);
    });

  for (const [planAction, executeAction, planType] of [
    ['plan-bind', 'execute-bind', 'apply_bindings'],
    ['plan-scaffold', 'execute-scaffold', 'scaffold'],
  ])
    it(`${executeAction}: another scope, or other conventions, turns it off`, () => {
      state.setState({ ...loaded({}), ...settings });
      plan(planAction, planType);
      assert.equal(on(executeAction), true);
      state.setState({ selectionScope: 'page' });
      assert.equal(on(executeAction), false);
      state.setState({ selectionScope: 'selection' });
      assert.equal(on(executeAction), true);
      receive('CONVENTIONS_LOADED', { count: 2 });
      assert.equal(on(executeAction), false);
    });

  it("Apply's own plan asks nothing of the conventions, so another file of them leaves its Execute on", () => {
    state.setState({ ...loaded({}), ...settings });
    plan('plan-apply', 'apply');
    receive('CONVENTIONS_LOADED', { count: 2 });
    assert.equal(on('execute-apply'), true);
  });

  it('a Plan that fails leaves Execute off, and not on for the plan before it', () => {
    state.setState({ ...loaded({}), ...settings });
    plan('plan-apply', 'apply');
    state.setState({ applyTokens: 'space.md' });
    fire(mount('tg-pane-apply'), 'click', '[data-action="plan-apply"]');
    receive('ERROR', { message: 'The page could not be read', commandType: 'PLAN_APPLY' });
    assert.equal(on('execute-apply'), false);
  });

  it("a one-click Bind's plan, of one layer, is not the one the conventions' Execute runs", () => {
    state.setState({ ...loaded({}), ...settings });
    fire(mount('tg-pane-apply'), 'click', '[data-bind-node]', { dataset: { bindNode: '1:1', bindProperty: 'paddingLeft' } });
    receive('PLAN_READY', planOf('apply_bindings', 0));
    receive('ERROR', { message: 'The layer is gone', commandType: 'EXECUTE_APPLY_BINDINGS' });
    assert.equal(on('execute-bind'), false);
  });

  it('a conventions file that does not load leaves its name off the one still loaded (R11)', () => {
    state.setState({ ...loaded({}), ...settings });
    const pane = mount('tg-pane-apply');
    const pick = (name: string) => {
      const input = pane.querySelector('#conventions-file');
      input.files = [{ name, text: '[]' }];
      fire(input, 'change', 'input');
    };
    pick('good.json');
    receive('CONVENTIONS_LOADED', { count: 12 });
    pick('bad.json');
    receive('ERROR', { message: 'Conventions file must be a JSON array.', commandType: 'LOAD_CONVENTIONS' });
    assert.match(words(draw('tg-pane-apply', state.getState())), /good\.json 12 patterns/);
  });
});

describe('a skip says the whole of why it was skipped (R4)', () => {
  const rowOf = (op: object) =>
    results.resultView({ resultsSource: 'variable_sync', plan: { planType: 'variable_sync', operations: [{ kind: 'SKIP', ...op }] } })
      .rows[0];

  it('a token that cannot be written is a problem, its sentence on the second line', () => {
    const reason = '"motion.enter" cannot be written in light: a variable holds one number, and this is a list of four';
    const row = rowOf({ path: 'motion.enter', reason, cause: 'cannot-write' });
    assert.deepEqual([row.message, row.detail, row.problem], [reason, '', 'warn']);
  });

  it('a layer Apply has no field for is not one, its sentence on the second line all the same', () => {
    const reason = 'a TEXT has no field radius';
    const row = rowOf({ path: 'Label · radius', reason });
    assert.deepEqual([row.message, row.detail, row.problem], [reason, '', undefined]);
  });

  it('what is unchanged stays one quiet line', () => {
    const row = rowOf({ path: 'color.ink', reason: 'unchanged', cause: 'unchanged' });
    assert.deepEqual([row.message, row.detail, row.quiet], [undefined, 'unchanged', true]);
  });
});

describe("a plan's rows and counts say each thing once (R14)", () => {
  const viewOf = (operations: object[], resultsFilter: string | null = null) =>
    results.resultView({ resultsSource: 'variable_sync', resultsFilter, plan: { planType: 'variable_sync', operations } });

  it('a drifted token counts as drifted, not as a skip too', () => {
    const skip = (reason: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({ kind: 'SKIP', path: `color.${reason}${i}`, reason, message: 'changed in Figma' }));
    const view = viewOf([...skip('unchanged', 2), ...skip('drifted', 4)]);
    const chips = view.chips.filter(Boolean);
    const counts = Object.fromEntries(chips.map((chip: any) => [chip.key, chip.n]));
    assert.deepEqual([counts.skip, counts.drifted], [2, 4]);
    assert.equal(
      chips.reduce((sum: number, chip: any) => sum + chip.n, 0),
      view.rows.length,
    );

    const plan = { planType: 'variable_sync', operations: [...skip('unchanged', 2), ...skip('drifted', 4)] };
    const shown = draw('tg-results', { ...state.getState(), componentResult: null, lastResult: null, plan, resultsFilter: 'skip' });
    assert.match(shown, /color\.unchanged1/);
    assert.doesNotMatch(shown, /color\.drifted/);
  });

  it('what a plan removes is one breaking row, though the plan holds the removal beside the row that says it', () => {
    const removals = [
      { kind: 'DELETE_STYLE', styleId: 'S:1', styleName: 'text/body', tokenPath: 'text.body' },
      { kind: 'DELETE_VARIABLE', variableId: 'V:1', variableName: 'pad', collectionName: 'ds' },
      { kind: 'DELETE_MODE', collectionId: 'C:1', collectionName: 'theme', modeId: '1:1', modeName: 'dim' },
    ];
    for (const removal of removals) {
      const view = viewOf([{ kind: 'BREAKING', message: 'it is removed' }, removal]);
      assert.equal(view.rows.length, 1, removal.kind);
      assert.equal(view.rows[0].message, 'it is removed');
      assert.equal(view.chips.find((chip: any) => chip?.key === 'breaking').n, 1);
    }
  });

  it('a style renamed by hand is one row, as a variable is, with the sentence on it (R4)', () => {
    const message = 'The style of "ds.text.body" was renamed "Copy" in Figma; it is named "text/body" again.';
    const view = viewOf([{ kind: 'RENAME_STYLE', styleId: 'S:1', name: 'text/body', path: 'text.body', message }]);
    assert.equal(view.rows.length, 1);
    const [row] = view.rows;
    assert.deepEqual([row.kind, row.filter, row.path, row.detail], ['UPDATE', 'update', 'text.body', 'renamed text/body']);
    assert.deepEqual([row.message, row.problem], [message, 'warn']);
  });

  it('a style that could not be deleted has a row of its own, as a variable has', () => {
    const operation = { kind: 'DELETE_STYLE', styleId: 'S:1', styleName: 'text/body', tokenPath: 'text.body' };
    const lastResult = { applied: 0, skipped: 0, failed: 1, results: [{ operation, status: 'failed', reason: 'refused' }] };
    const [row] = results.resultView({ resultsSource: 'style_sync', lastResult }).rows;
    assert.deepEqual([row.kind, row.path, row.detail, row.message], ['FAIL', 'text/body', 'style deleted', 'refused']);
  });
});

describe("a component run's rows and counts say all it did, once (R14)", () => {
  const STEPS: Record<StepSummary['kind'], Omit<StepSummary, 'kind'>> = {
    CREATE_SET: { members: 4 },
    CREATE_ARTBOARD: { member: 'Overview', layers: 7 },
    REFUSE_FOREIGN: { message: 'a set named "Badge" is not one Toghen made' },
    ADD_PROPERTY: { property: 'label' },
    EDIT_PROPERTY: { property: 'label', changes: ['defaultValue'] },
    DELETE_PROPERTY: { property: 'icon' },
    RENAME_AXIS: { from: 'kind', to: 'tone' },
    CREATE_MEMBER: { member: 'size=lg' },
    DELETE_MEMBER: { member: 'size=xs', breaks: 'the member "size=xs" is gone' },
    CREATE_LAYER: { member: 'size=sm', address: 'root/icon' },
    REPLACE_LAYER: { member: 'size=sm', address: 'root/icon', breaks: 'overrides on it are lost' },
    MOVE_LAYER: { member: 'size=sm', address: 'root/icon' },
    PATCH_LAYER: { member: 'size=sm', address: 'root', changes: ['fills'] },
    SWAP_COMPONENT: { member: 'size=sm', address: 'root/icon', message: 'swaps' },
    DELETE_LAYER: { member: 'size=sm', address: 'root/dot' },
    OVERWRITE: { member: 'size=sm', address: 'root', message: 'the fill set by hand is written over' },
    REMOVE_STRAY: { breaks: 'a member outside any set' },
    LEAVE: { message: 'a layer of yours, left alone' },
    RELAYOUT: {},
  };
  const steps = Object.entries(STEPS).map(([kind, step]) => ({ kind, ...step }) as StepSummary);
  const viewOf = (report: object) =>
    results.resultView({
      resultsSource: 'component',
      componentResult: {
        name: 'Badge',
        report: {
          dryRun: false,
          steps: [],
          created: [],
          updated: [],
          deleted: [],
          notes: [],
          breaking: [],
          warnings: [],
          pending: [],
          ...report,
        },
      },
    });

  it('every step gives one row, but the two the report tells as a note or a warning', () => {
    for (const step of steps)
      assert.equal(viewOf({ steps: [step] }).rows.length, ['LEAVE', 'OVERWRITE'].includes(step.kind) ? 0 : 1, step.kind);
  });

  it("and the chips' counts add up to the rows", () => {
    const view = viewOf({ steps, notes: ['left alone'], warnings: ['written over'], pending: ['{space.xl}'] });
    const counted = view.chips.filter(Boolean).reduce((sum: number, chip: { n: number }) => sum + chip.n, 0);
    assert.equal(counted, view.rows.length);
  });

  it("an artboard's new frame is counted with its layers", () => {
    const [row] = viewOf({ steps: [{ kind: 'CREATE_ARTBOARD', member: 'Overview', layers: 7 }] }).rows;
    assert.deepEqual([row.kind, row.path, row.detail], ['CREATE', 'Overview', 'artboard · 7 layers']);
  });

  it('a layer removed with what a person put in it is a breaking row that says so', () => {
    const breaks = 'artboard "Overview", layer "root/dot" is no longer in the file: it is removed, with whatever it holds';
    const [row] = viewOf({ steps: [{ kind: 'DELETE_LAYER', member: 'Overview', address: 'root/dot', breaks }] }).rows;
    assert.deepEqual([row.kind, row.filter, row.problem, row.message], ['BREAK', 'breaking', 'err', breaks]);
  });

  it('a build that wrote nothing says nothing was written (R11)', () => {
    const noteOf = (...kinds: string[]) => viewOf({ steps: steps.filter((step) => kinds.includes(step.kind)) }).note;
    assert.equal(noteOf(), 'nothing written');
    assert.equal(noteOf('LEAVE', 'OVERWRITE'), 'nothing written');
    assert.equal(noteOf('LEAVE', 'PATCH_LAYER'), 'written');
  });
});

describe("Build's overrides map keeps every edit, however soon the next one comes", () => {
  const lock = { libraries: {}, overrides: { a: '1', b: '2', c: '3' } };
  const stage = (held: object | null) => {
    state.setState({
      ...loaded({}),
      activePanel: 'build',
      status: 'idle',
      templates: { templates: [], lookedAt: at('10:00') },
      lock: held,
      overridesWaiting: 0,
    });
    sent.length = 0;
  };
  const maps = () => sent.filter((command) => command.type === 'SET_BUILD_OVERRIDES').map((command: any) => command.payload.overrides);
  /** Presses Add with the two fields holding `from` and `to`. */
  const add = (from: string, to: string) => {
    const pane = mount('tg-pane-build');
    pane.querySelector('#ov-from').value = from;
    pane.querySelector('#ov-to').value = to;
    fire(pane, 'click', '[data-action="override-add"]');
  };

  it('two removals with no answer between them, and an addition after', () => {
    stage(lock);
    const pane = mount('tg-pane-build');
    fire(pane, 'click', '[data-action="override-remove"]', { dataset: { key: 'a' } });
    fire(pane, 'click', '[data-action="override-remove"]', { dataset: { key: 'b' } });
    add('d', '4');
    assert.deepEqual(maps(), [{ b: '2', c: '3' }, { c: '3' }, { c: '3', d: '4' }]);
  });

  it('a third edit before the second answer, which starts from the second and not from the first', () => {
    stage(lock);
    const pane = mount('tg-pane-build');
    const remove = (key: string) => fire(pane, 'click', '[data-action="override-remove"]', { dataset: { key } });
    const answer = (overrides?: object) => receive('LOCK', { libraries: {}, ...(overrides ? { overrides } : {}) });
    const shown = () => state.getState().lock.overrides;
    remove('a');
    remove('b');
    answer({ b: '2', c: '3' });
    assert.deepEqual(shown(), { c: '3' });
    remove('c');
    assert.deepEqual(maps().at(-1), {});
    answer({ c: '3' });
    assert.deepEqual(shown(), {});
    // An emptied map is no map in the lock. Once the last edit is answered, the lock is what any answer says.
    answer();
    answer({ d: '4' });
    assert.deepEqual(shown(), { d: '4' });
  });

  it('nothing is added before the lock is read, which would send a map without what it holds', () => {
    stage(null);
    add('d', '4');
    assert.deepEqual(maps(), []);
    assert.match(draw('tg-pane-build', state.getState()), /data-action="override-add" disabled/);
    receive('LOCK', lock);
    assert.doesNotMatch(draw('tg-pane-build', state.getState()), /data-action="override-add" disabled/);
  });

  it('says how many it holds once the lock is read, and not before (R11)', () => {
    const note = () =>
      draw('tg-pane-build', state.getState()).match(/<span>Overrides map<\/span>(?:<span data-part="note">(.*?)<\/span>)?/)?.[1];
    stage(null);
    assert.equal(note(), undefined);
    receive('LOCK', { libraries: {} });
    assert.equal(note(), 'empty');
    receive('LOCK', lock);
    assert.equal(note(), '3 entries');
  });

  it('a map that could not be saved is read again', () => {
    stage(lock);
    add('d', '4');
    receive('ERROR', { message: 'The lock is too large to keep', commandType: 'SET_BUILD_OVERRIDES' });
    assert.deepEqual(
      sent.map((command) => command.type),
      ['SET_BUILD_OVERRIDES', 'GET_LOCK'],
    );
    receive('LOCK', lock);
    assert.deepEqual(state.getState().lock, lock);
  });
});

describe('the popover takes focus when it opens and gives it back when it closes', () => {
  it('to the dot that opened it', async () => {
    const { openPopover } = await screen('components/popover.js');
    const popover = make('tg-popover');
    popover.setup();
    const anchor = {
      isConnected: true,
      focused: false,
      focus: () => (anchor.focused = true),
      getBoundingClientRect: () => ({ left: 0, bottom: 0 }),
    };
    state.setState({ ...loaded({ inspection: lookedAt('10:00', 1) }), activePanel: 'tokens', boundLayers: {} });
    openPopover('ds.color.c0', anchor);
    popover.update(state.getState());
    assert.equal(popover.focused, true);
    assert.equal(popover.getAttribute('tabindex'), '-1');

    fire(popover, 'click', '[data-action="close"]');
    assert.equal(state.getState().popover, null);
    assert.equal(anchor.focused, true);
  });
});
