import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installFigma } from './support/partialApi.js';
import { LOAD_CONVENTIONS } from '../main/handlers/loadConventions.js';
import { PLAN_SCAFFOLD } from '../main/handlers/planScaffold.js';
import { EXECUTE_SCAFFOLD } from '../main/handlers/executeScaffold.js';
import { getState, resetState } from '../main/runtimeState.js';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from './support/figmaMock.js';
import type { OperationSummary } from '../shared/operations.js';
import type { Response } from '../shared/protocol.js';

function frame(name: string): SceneNode {
  return {
    id: `node_${name}`,
    name,
    type: 'FRAME',
    children: [],
    boundVariables: {},
  } as unknown as SceneNode;
}

function setupFigmaMock() {
  const messages: Array<any> = [];
  const selected = [frame('Button/Primary')];

  installFigma({
    ui: {
      postMessage: (message: any) => messages.push(message),
    },
    currentPage: {
      selection: selected,
      children: selected,
    },
    root: {
      children: [{ children: selected, loadAsync: async () => {} }],
    },
    variables: {
      getLocalVariables: () => [],
      getLocalVariableCollections: () => [],
      getLocalVariablesAsync: async () => [],
      getLocalVariableCollectionsAsync: async () => [],
    },
  });

  return messages;
}

describe('PLAN_SCAFFOLD', () => {
  beforeEach(() => {
    resetState();
  });

  it('returns INVALID_CONVENTIONS when conventions are not loaded', async () => {
    const messages = setupFigmaMock();
    await PLAN_SCAFFOLD({ query: '**', scope: 'selection' });

    assert.equal(messages.at(-1)?.type, 'ERROR');
    assert.equal(messages.at(-1)?.payload.code, 'INVALID_CONVENTIONS');
  });

  it('builds scaffold plan with create + bind operations', async () => {
    const messages = setupFigmaMock();

    await LOAD_CONVENTIONS({
      json: JSON.stringify([
        {
          id: 'padding-left',
          pattern: '{component}/paddingLeft',
          property: 'paddingLeft',
          nodeTypes: ['FRAME'],
          variableType: 'FLOAT',
        },
      ]),
    });

    await PLAN_SCAFFOLD({ query: 'Button/*', scope: 'selection' });

    const last = messages.at(-1);
    assert.equal(last?.type, 'PLAN_READY');
    assert.equal(last?.payload.planType, 'scaffold');
    assert.ok(last?.payload.operations.some((op: any) => op.kind === 'CREATE_COLLECTION'));
    assert.ok(last?.payload.operations.some((op: any) => op.kind === 'CREATE_VARIABLE'));
    assert.ok(last?.payload.operations.some((op: any) => op.kind === 'BIND_VARIABLE'));
  });
});

describe('EXECUTE_SCAFFOLD', () => {
  useFigmaMock();
  beforeEach(() => resetState());

  const padding = (id: string, property: string) => ({
    id,
    pattern: '{component}/padding',
    property,
    nodeTypes: ['FRAME'],
    variableType: 'FLOAT',
  });

  /** Selects a frame of each name, then plans and executes: what was planned, and what came of it. */
  async function scaffold(mock: FigmaMockHandle, names: string[], conventions: object[]) {
    const frames = names.map((name) => {
      const card = figma.createFrame();
      card.name = name;
      card.layoutMode = 'VERTICAL';
      return card;
    });
    figma.currentPage.selection = frames;
    await LOAD_CONVENTIONS({ json: JSON.stringify(conventions) });
    const run = async () => {
      await PLAN_SCAFFOLD({ query: '**', scope: 'selection' });
      const planned = (getState().lastPlan ?? []).map((op) => op.kind);
      await EXECUTE_SCAFFOLD();
      const done = mock
        .calls('ui.postMessage')
        .map((call) => call.args[0] as Response)
        .filter((message) => message.type === 'OPERATION_COMPLETE')
        .at(-1)!;
      return { planned, summary: done.payload as OperationSummary };
    };
    return { frames, run };
  }

  it('makes a variable two layers of one name share once, and binds both in the same run', async () => {
    const mock = createFigmaMock().withCollection('Demo', ['default']).install();
    const { frames, run } = await scaffold(mock, ['Card', 'Card'], [padding('left', 'paddingLeft')]);

    const { planned, summary } = await run();
    assert.deepEqual(planned, ['CREATE_VARIABLE', 'BIND_VARIABLE', 'BIND_VARIABLE']);
    assert.deepEqual([summary.applied, summary.skipped, summary.failed], [3, 0, 0]);
    const [variable] = await figma.variables.getLocalVariablesAsync();
    for (const card of frames) assert.equal(card.boundVariables?.paddingLeft?.id, variable.id);

    assert.deepEqual((await run()).planned, []);
  });

  it('makes a variable two conventions of one layer share once', async () => {
    const mock = createFigmaMock().withCollection('Demo', ['default']).install();
    const { run } = await scaffold(mock, ['Card'], [padding('left', 'paddingLeft'), padding('right', 'paddingRight')]);

    const { planned, summary } = await run();
    assert.deepEqual(planned, ['CREATE_VARIABLE', 'BIND_VARIABLE', 'BIND_VARIABLE']);
    assert.equal(summary.failed, 0);
  });
});
