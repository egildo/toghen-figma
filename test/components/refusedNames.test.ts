/**
 * A component file that names a token the sync skips.
 *
 * Two tokens can have one name in Figma: `s.a.b` and `s."a/b"` are both `s/a/b`. The sync writes the first and skips
 * the second, by name. A component file that names the second must not be built with the first one's variable or style,
 * so the check refuses it. Synthetic tokens in the W3C structured shapes.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Resolver, type ResolverDocument } from '@toghen/lib';
import { checkComponents } from '../../main/components/file.js';
import { LOAD_DOCUMENT } from '../../main/handlers/loadDocument.js';
import { EXECUTE_STYLE_SYNC } from '../../main/handlers/executeStyleSync.js';
import { EXECUTE_VARIABLE_SYNC } from '../../main/handlers/executeVariableSync.js';
import { PLAN_STYLE_SYNC } from '../../main/handlers/planStyleSync.js';
import { PLAN_VARIABLE_SYNC } from '../../main/handlers/planVariableSync.js';
import { resetState } from '../../main/runtimeState.js';
import { createFigmaMock, useFigmaMock } from '../support/figmaMock.js';
import { oneFile } from '../support/oneFile.js';
import { runFile } from './support.js';

const px = (value: number) => ({ $type: 'dimension', $value: { value, unit: 'px' } });
const shadow = (blur: number) => ({
  $type: 'shadow',
  $value: {
    color: { colorSpace: 'srgb', components: [0, 0, 0] },
    offsetX: { value: 0, unit: 'px' },
    offsetY: { value: 1, unit: 'px' },
    blur: { value: blur, unit: 'px' },
    spread: { value: 0, unit: 'px' },
  },
});

const DOCUMENT = {
  version: '2025-11-01',
  name: 'Demo',
  sets: {
    base: {
      sources: [{ s: { 'a/b': px(2), a: { b: px(20) }, c: px(4) }, fx: { 'a/b': shadow(2), a: { b: shadow(20) }, c: shadow(4) } }],
    },
  },
  resolutionOrder: [{ $ref: '#/sets/base' }],
};

const card = (fields: string) => `component Card\nFRAME Card layoutMode=HORIZONTAL ${fields} {\n}\n`;

const errors = (fields: string) =>
  checkComponents([{ fileName: 'card.kdl', text: card(fields) }], { names: true }, new Resolver(DOCUMENT as unknown as ResolverDocument))
    .errors;

describe('a component file that names the second token of one Figma name', () => {
  it('is refused where the token is a variable, naming both', () => {
    const [error, ...rest] = errors('itemSpacing="{s.a.b}"');
    assert.deepEqual(rest, []);
    assert.match(error ?? '', /^card\.kdl:2:\d+ token \{s\.a\.b\}.* is skipped by the sync: .*s\/a\/b/);
  });

  it('is refused where the token is a style', () => {
    const [error, ...rest] = errors('effectStyle="{fx.a.b}"');
    assert.deepEqual(rest, []);
    assert.match(error ?? '', /^card\.kdl:2:\d+ effect style \{fx\.a\.b\}.* is skipped by the sync: .*fx\/a\/b/);
  });

  it('is accepted for the first token of the name, and for a name nobody shares', () => {
    assert.deepEqual(errors('itemSpacing="{s.c}" effectStyle="{fx.c}"'), []);
    assert.deepEqual(errors('itemSpacing="{s.a/b}" effectStyle="{fx.a/b}"'), []);
  });
});

/** The plugin builds a template with no check of its names first, so the lookup says it too. */
describe('a build with no check before it', () => {
  useFigmaMock();
  beforeEach(() => resetState());

  const synced = async () => {
    const mock = createFigmaMock().install();
    await LOAD_DOCUMENT(oneFile(JSON.stringify(DOCUMENT), 'demo.resolver.json'));
    await PLAN_VARIABLE_SYNC({});
    await EXECUTE_VARIABLE_SYNC();
    await PLAN_STYLE_SYNC({});
    await EXECUTE_STYLE_SYNC();
    return mock;
  };

  it('stops at a variable the sync made for the other token of the name', async () => {
    const mock = await synced();
    await assert.rejects(runFile(mock, card('itemSpacing="{s.a.b}"')), /token \{s\.a\.b\}.*"s\/a\/b" was made for \{s\.a\/b\}/s);
  });

  it('stops at a style the sync made for the other token of the name', async () => {
    const mock = await synced();
    await assert.rejects(runFile(mock, card('effectStyle="{fx.a.b}"')), /effect style \{fx\.a\.b\}.*"fx\/a\/b" was made for \{fx\.a\/b\}/s);
  });

  it('binds the first token of the name', async () => {
    const mock = await synced();
    assert.ok((await runFile(mock, card('itemSpacing="{s.a/b}" effectStyle="{fx.a/b}"'))).setId);
  });
});
