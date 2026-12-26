/**
 * The modes a layer stands in, as a file and the components it shows say them: what a token on it is read in, where no
 * variable of the target follows them (`resolve.ts`), and what a limit is held against in FigCraft (`refuses`). A mode a
 * person pins by hand is not read.
 */

import { parseCombination } from '../../shared/components/diff.js';
import type { Layer, Modes, Property, SetField, Value } from '../../shared/components/model.js';
import { componentOf, slotNodesOf } from './apply.js';
import type { Resolved } from './resolve.js';

type Found = Pick<Resolved, 'component' | 'pinsOf'>;

/** The variant an instance layer shows, or its component where that is no set; undefined while the file has none. */
export function variantOf(layer: Layer, resolved: Found, properties: readonly Property[]): ComponentNode | undefined {
  try {
    const usual = componentOf({ resolved, spec: { properties } }, layer.fields.component as Value | undefined, layer.address);
    const set = (layer.fields.set as SetField | undefined) ?? {};
    const name = (parseCombination(usual.name) ?? []).map(([axis, value]) => `${axis}=${set[axis]?.value ?? value}`).join(', ');
    const variants = usual.parent?.type === 'COMPONENT_SET' ? (usual.parent.children as ComponentNode[]) : [];
    return variants.find((variant) => variant.name === name) ?? usual;
  } catch (_notHereYet) {
    return undefined;
  }
}

/**
 * The modes a layer stands in, given those around it: an instance takes its component's pins, and its own win. `slot`:
 * those a layer in that slot of it stands in, where what holds the slot may pin its own. Undefined is not known.
 */
export function modesAt(
  layer: Layer,
  around: Modes | undefined,
  resolved: Found,
  properties: readonly Property[],
  slot?: string,
): Modes | undefined {
  const pins = [around];
  const main = layer.kind === 'INSTANCE' ? variantOf(layer, resolved, properties) : undefined;
  if (layer.kind === 'INSTANCE') pins.push(main && resolved.pinsOf(main));
  pins.push((layer.fields.modes as Modes | undefined) ?? {});
  const holders: Array<Modes | undefined> = [];
  let node: BaseNode | null | undefined = slot === undefined || !main ? undefined : slotNodesOf(main).find(({ name }) => name === slot);
  for (; node && node.type !== 'COMPONENT'; node = node.parent) holders.unshift(resolved.pinsOf(node as SceneNode));
  pins.push(...holders);
  return pins.includes(undefined) ? undefined : Object.assign({}, ...pins);
}
