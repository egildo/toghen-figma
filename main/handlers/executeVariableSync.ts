import { SimpleAbortController } from '../utils/abortController.js';
import type { Resolver } from '@toghen/lib';
import type { Response } from '../../shared/protocol.js';
import { runOperations } from '../engines/batchRunner.js';
import { getState, setState } from '../runtimeState.js';
import type { Operation } from '../../shared/operations.js';
import type { TokenTypeConversionMap } from '../../shared/tokenTypeMap.js';
import { indexFigmaCollections } from '../utils/figmaCollectionIndex.js';
import { figmaCollectionNameFor, MAX_MODES } from '../utils/resolverModes.js';
import { standingOf } from '../utils/standing.js';
import { buildSum } from '../utils/sum.js';
import { buildSyncStatePayload } from '../utils/syncState.js';

function postToUi(message: Response): void {
  figma.ui.postMessage(message);
}

/**
 * Why a plan would ask Figma for more modes than a collection may hold, which it refuses halfway: a mode the modifier
 * no longer has is still there, and a plan made without `allowBreaking`, as the screen's are, does not delete it.
 */
async function tooManyModes(
  plan: readonly Operation[],
  resolver: Resolver,
  conversionMap: TokenTypeConversionMap,
): Promise<string | undefined> {
  const added = plan.filter((op) => op.kind === 'ADD_MODE');
  if (added.length === 0) return undefined;
  const index = await indexFigmaCollections();
  for (const { id, name, modes } of Object.values(index.byId)) {
    const adds = added.filter((op) => op.collectionId === id).length;
    const count = modes.length + adds - plan.filter((op) => op.kind === 'DELETE_MODE' && op.collectionId === id).length;
    if (adds === 0 || count <= MAX_MODES) continue;
    const gone = standingOf(buildSum(resolver, figmaCollectionNameFor(resolver), conversionMap), index).get(name)?.goneModes ?? [];
    const one = gone.length === 1;
    return (
      `Nothing was written: "${name}" would hold ${count} modes, and Figma allows ${MAX_MODES}. ` +
      `The mode${one ? '' : 's'} ${gone.map((mode) => `"${mode.name}"`).join(', ')} ${one ? 'has' : 'have'} to go first, which loses ${one ? 'its' : 'their'} values: ` +
      `run toghen-figma with --allow-breaking, or delete the mode${one ? '' : 's'} in Figma and plan again.`
    );
  }
  return undefined;
}

export async function EXECUTE_VARIABLE_SYNC(): Promise<void> {
  const state = getState();

  if (!state.resolver) {
    postToUi({
      type: 'ERROR',
      payload: {
        message: 'Load a resolver document before executing sync.',
        code: 'NO_RESOLVER',
        commandType: 'EXECUTE_VARIABLE_SYNC',
      },
    });
    return;
  }

  if (!state.lastPlan || state.lastPlanType !== 'variable_sync') {
    postToUi({
      type: 'ERROR',
      payload: {
        message: 'Create a variable sync plan before executing.',
        code: 'NO_PLAN',
        commandType: 'EXECUTE_VARIABLE_SYNC',
      },
    });
    return;
  }

  const controller = new SimpleAbortController();
  setState({ activeOperation: controller });

  try {
    const refused = await tooManyModes(state.lastPlan, state.resolver, state.conversionMap);
    if (refused) throw new Error(refused);

    const summary = await runOperations(state.lastPlan, {
      signal: controller.signal,
      onProgress: (completed, total, currentLabel) => {
        postToUi({
          type: 'OPERATION_PROGRESS',
          payload: { completed, total, currentLabel },
        });
      },
    });

    // What the run applied is already stamped on each variable it wrote, from what Figma reported back, so a run
    // that stopped halfway resumes: the next plan holds exactly the modes that did not land.
    setState({
      activeOperation: null,
      lastPlan: null,
      lastPlanType: null,
    });

    postToUi({
      type: 'OPERATION_COMPLETE',
      payload: summary,
    });

    // The stamps just moved. A run that changes them and leaves the header
    // reading the old numbers is the defect this reporting exists to close.
    postToUi({
      type: 'SYNC_STATE',
      payload: await buildSyncStatePayload(state.resolver, state.conversionMap),
    });
  } catch (error) {
    setState({ activeOperation: null });
    postToUi({
      type: 'ERROR',
      payload: {
        message: error instanceof Error ? error.message : String(error),
        code: 'FIGMA_API_ERROR',
        commandType: 'EXECUTE_VARIABLE_SYNC',
      },
    });
  }
}
