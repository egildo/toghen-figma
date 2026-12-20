/**
 * A style field that follows the variable Toghen bound is not a local edit when that variable takes another value: the
 * style is written with the variable the token now names. A field edited by hand still is one.
 *
 * Synthetic tokens in the W3C structured shapes. The mock's styles do not follow a variable, so each test sets the value
 * the style would show.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFigmaMock, useFigmaMock, type FigmaMockHandle } from './support/figmaMock.js';
import { LOAD_DOCUMENT } from '../main/handlers/loadDocument.js';
import { oneFile } from './support/oneFile.js';
import { PLAN_VARIABLE_SYNC } from '../main/handlers/planVariableSync.js';
import { EXECUTE_VARIABLE_SYNC } from '../main/handlers/executeVariableSync.js';
import { PLAN_STYLE_SYNC } from '../main/handlers/planStyleSync.js';
import { EXECUTE_STYLE_SYNC } from '../main/handlers/executeStyleSync.js';
import { getState } from '../main/runtimeState.js';

const px = (value: number) => ({ value, unit: 'px' });

/** A scale whose `large` can move, and a heading and a shadow that name a step of it. */
const documentOf = (large: number, step: string) =>
  JSON.stringify({
    version: '2025-11-01',
    name: 'Demo',
    sets: {
      base: {
        sources: [
          {
            size: { $type: 'dimension', large: { $value: px(large) }, huge: { $value: px(32) } },
            text: {
              heading: {
                $type: 'typography',
                $value: { fontFamily: 'Inter', fontSize: `{size.${step}}`, fontWeight: 400, lineHeight: 1.5 },
              },
            },
            lift: {
              $type: 'shadow',
              $value: { color: '#00000066', offsetX: px(0), offsetY: `{size.${step}}`, blur: px(8), spread: px(0) },
            },
          },
        ],
      },
    },
    resolutionOrder: [{ $ref: '#/sets/base' }],
  });

async function variables(json: string): Promise<void> {
  await LOAD_DOCUMENT(oneFile(json));
  await PLAN_VARIABLE_SYNC({});
  await EXECUTE_VARIABLE_SYNC();
}

/** What the style plan says of each of the two tokens, after the variable pass. */
async function planned(): Promise<Record<string, string>> {
  await PLAN_STYLE_SYNC({});
  return Object.fromEntries(
    getState().lastPlan!.flatMap((op) =>
      op.kind === 'UPDATE_STYLE'
        ? [[op.tokenPath, `update ${(op.changes ?? []).join(', ')}`]]
        : op.kind === 'SKIP' && op.path
          ? [[op.path, String(op.cause)]]
          : [],
    ),
  );
}

type Shadow = { offset: { x: number; y: number }; radius: number };

describe('a style that follows a variable whose value changed', () => {
  useFigmaMock();

  /** Both styles on `large` at 32, then `large` made 24 and both tokens moved to the new `huge`. */
  async function rescaled(): Promise<FigmaMockHandle> {
    const mock = createFigmaMock().install();
    await variables(documentOf(32, 'large'));
    await PLAN_STYLE_SYNC({});
    await EXECUTE_STYLE_SYNC();
    await variables(documentOf(24, 'huge'));
    mock.styles('TEXT')[0].fontSize = 24;
    const effect = mock.styles('EFFECT')[0];
    effect.effects = (effect.effects as Shadow[]).map((shadow) => ({ ...shadow, offset: { ...shadow.offset, y: 24 } }));
    return mock;
  }

  it('is written with the variable its token now names', async () => {
    await rescaled();
    assert.deepEqual(await planned(), {
      'Demo.text.heading': 'update fontSize, fontSize binding',
      'Demo.lift': 'update effects',
    });
  });

  it('is still a local edit where another field, or the binding, was changed by hand', async () => {
    const mock = await rescaled();
    mock.styles('TEXT')[0].textCase = 'UPPER';
    const effect = mock.styles('EFFECT')[0];
    effect.effects = (effect.effects as Shadow[]).map((shadow) => ({ ...shadow, radius: 40 }));
    assert.deepEqual(await planned(), { 'Demo.text.heading': 'drifted', 'Demo.lift': 'drifted' });

    const unbound = await rescaled();
    (unbound.styles('TEXT')[0] as unknown as TextStyle).setBoundVariable('fontSize', null);
    assert.equal((await planned())['Demo.text.heading'], 'drifted');
  });
});
