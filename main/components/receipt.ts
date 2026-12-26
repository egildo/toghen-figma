/**
 * A layer's receipt: for each field Toghen owns on it, a hash of what Figma reports for it.
 *
 * Two readings in one shape. `reportedOf` reads a node: what Figma holds now, which right after a write is the
 * receipt and on a later run is compared with it (a hand edit shows as a difference). `expectedOf` reads the file:
 * what Figma would report once the file's value is written, compared with the receipt to tell whether the file moved.
 * Each field reads as the same plain data from both sides, so the two compare exactly: a bound field as its variable,
 * a wired field as its property's key, a number as float32, since that is how Figma keeps it.
 *
 * Specs, *Identity: what is ours*, says how the two comparisons decide what a run writes.
 */

import { fieldNames, type LayerSnapshot } from '../../shared/components/diff.js';
import { FIELDS } from '../../shared/components/fields.js';
import type {
  ComponentRef,
  Constraints,
  FieldValue,
  GridPlacement,
  Layer,
  LayoutGridRecord,
  SetField,
  Track,
  Value,
} from '../../shared/components/model.js';
import { BOUND_BY_PARTS, boundIdOf } from '../utils/boundVariables.js';
import {
  alphaOf,
  bindsAlpha,
  effectsOf,
  expectedText,
  f32,
  gradientPaint,
  layoutGridOf,
  literalBlur,
  reportedEffect,
  reportedGrid,
  reportField,
  reportedPaint,
  withAlias,
} from './fieldWriter.js';
import { flatMap } from '../utils/lists.js';
import type { Resolved } from './resolve.js';
import { receiptOf, stampOn, updateStamp, type BoundVariable } from './stamp.js';

/**
 * A layer Toghen wrote in this run, and the fields it wrote: every field it declares when `fields` is absent. `stopped` when
 * a write of it failed: a field its receipt never had may not have been reached, and is written again.
 */
export interface Written {
  node: SceneNode;
  layer: Layer;
  fields?: string[];
  stopped?: boolean;
}

/** A component as both sides name it: a variant by its set, since a `set` on an artboard's instance picks the variant. */
const componentId = (component: ComponentNode | null): string | null =>
  component === null ? null : component.parent?.type === 'COMPONENT_SET' ? component.parent.id : component.id;

const nameOf = (key: string): string => key.split('#')[0];

/**
 * What Figma reports now for each of these fields of a node, by the names `fieldNames` gives them. `declared` names every
 * field the file gives the layer: a field with parts is what its parts show, but for those that have a value of their own.
 */
export async function reportedOf(
  node: SceneNode,
  fields: string[],
  declared: readonly string[] = fields,
): Promise<Record<string, unknown>> {
  const read = node as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const bound = (node as unknown as { boundVariables?: Record<string, unknown> }).boundVariables ?? {};
  for (const field of fields) {
    if (field.startsWith('set ')) {
      const properties = (node as InstanceNode).componentProperties;
      const key = Object.keys(properties).find((candidate) => nameOf(candidate) === field.slice(4));
      // A property bound to a variable is reported on the instance's `boundVariables.componentProperties` (roster, *Instance and component*).
      const variable = key === undefined ? undefined : (bound.componentProperties as Record<string, VariableAlias> | undefined)?.[key]?.id;
      out[field] = key === undefined ? null : variable !== undefined ? { variable } : properties[key].value;
    } else if (FIELDS[field]?.wires !== undefined) {
      const wired = node.componentPropertyReferences?.[field === 'component' ? 'mainComponent' : (field as 'visible' | 'characters')];
      const variable = field === 'component' ? undefined : boundIdOf(bound, field);
      if (field === 'component')
        out[field] = wired !== undefined ? { property: wired } : componentId(await (node as InstanceNode).getMainComponentAsync());
      else out[field] = wired !== undefined ? { property: wired, shows: read[field] } : variable !== undefined ? { variable } : read[field];
    } else if (field === 'modes') {
      out[field] = node.explicitVariableModes;
    } else if (field === 'grid') {
      const cell = node as unknown as GridChildrenMixin;
      out[field] = {
        row: cell.gridRowAnchorIndex,
        column: cell.gridColumnAnchorIndex,
        rowSpan: cell.gridRowSpan,
        columnSpan: cell.gridColumnSpan,
      };
    } else if (FIELDS[field]?.value === 'tracks') {
      out[field] = (read[field] as GridTrackSize[]).map((track) => ({
        type: track.type,
        value: track.type === 'HUG' ? null : f32(track.value),
      }));
    } else if (field in BOUND_BY_PARTS && BOUND_BY_PARTS[field][0] in node) {
      const parts = BOUND_BY_PARTS[field].filter((part) => !declared.includes(part)).map((part) => reportField(node, part));
      out[field] = new Set(parts.map((part) => JSON.stringify(part))).size > 1 ? parts : (parts[0] ?? null);
    } else {
      out[field] = reportField(node, field);
    }
  }
  return out;
}

/** What a wired field reads from the set, by property name: the key the set holds the property under now, and its default, which the field shows. */
export interface Wiring {
  keys: Map<string, string>;
  defaults: Map<string, string | boolean>;
}

function expectedPaint(resolved: Resolved, paint: Value): unknown {
  // Unit 4: a gradient reads as the writer would leave it.
  const composite = paint.kind === 'token' ? resolved.composite(paint.path) : undefined;
  if (composite?.paint) return reportedPaint(gradientPaint(resolved, composite));
  // A bound paint by its variable only: its alpha is the variable's, in whatever mode the layer is in (ruling 8a)
  // in Figma; FigCraft reports the paint's own opacity (39a).
  if (paint.kind === 'token') return { variable: resolved.color(paint.path).id };
  const hex = String((paint as { value: string }).value);
  const channel = (at: number): number => parseInt(hex.slice(at, at + 2), 16) / 255;
  return { color: [channel(1), channel(3), channel(5)].map(f32), opacity: f32(hex.length === 9 ? channel(7) : 1) };
}

function expectedField(resolved: Resolved, wiring: Wiring, field: string, value: FieldValue): unknown {
  const scalar = value as Value;
  if (FIELDS[field]?.token?.bind?.call === 'paint') return (value as Value[]).map((paint) => expectedPaint(resolved, paint));
  if (FIELDS[field]?.token?.bind?.call === 'text') return expectedText(resolved, field, scalar);
  // Unit 4: effects and layout grids read as the writer would leave them, each bound part by its variable.
  if (FIELDS[field]?.value === 'effects') {
    const effects: Effect[] = [];
    for (const effect of value as Value[]) {
      if (effect.kind === 'token') effects.push(...effectsOf(resolved, resolved.composite(effect.path)!, withAlias));
      else effects.push(literalBlur(Number((effect as { value: number }).value)));
    }
    return effects.map(reportedEffect);
  }
  if (FIELDS[field]?.value === 'grids')
    return (value as LayoutGridRecord[]).map((record) => reportedGrid(layoutGridOf(resolved, record, withAlias, () => 0)));
  if (field === 'textStyle') return resolved.textStyle((value as { path: string }).path).id;
  if (field === 'effectStyle') return resolved.effectStyle((value as { path: string }).path).id;
  if (field === 'modes') {
    const pins: Record<string, string> = {};
    for (const [collection, mode] of Object.entries(value as Record<string, string>)) {
      const pin = resolved.mode(collection, mode);
      pins[pin.collection.id] = pin.modeId;
    }
    return pins;
  }
  if (field === 'grid') {
    const cell = value as GridPlacement;
    return { row: cell.row, column: cell.column, rowSpan: cell.rowSpan ?? 1, columnSpan: cell.columnSpan ?? 1 };
  }
  if (FIELDS[field]?.value === 'tracks')
    return (value as Track[]).map((track) => ({ type: track.type, value: track.type === 'HUG' ? null : f32(track.value) }));
  // A dash pattern as its lengths, a token's in the modes the layer stands in; constraints as Figma reports them.
  if (FIELDS[field]?.value === 'dashes') {
    const dashes = value as Value[];
    if (dashes[0]?.kind === 'token') return (resolved.valueOf(dashes[0].path)!.value as number[]).map(f32);
    return dashes.map((dash) => f32((dash as { value: number }).value));
  }
  if (FIELDS[field]?.value === 'constraints') return { ...(value as Constraints) };
  if (scalar.kind === 'property') {
    const property = wiring.keys.get(scalar.name) ?? null;
    const shows = wiring.defaults.get(scalar.name);
    return field === 'component' ? { property } : { property, shows: field === 'visible' ? Boolean(shows) : String(shows) };
  }
  if (field === 'component')
    return componentId(
      resolved.component(scalar.kind === 'key' ? { key: scalar.key } : { name: String((scalar as { value: string }).value) }),
    );
  if (scalar.kind === 'token')
    return FIELDS[field]?.token?.bind ? { variable: resolved.variable(scalar.path).id } : f32(resolved.valueOf(scalar.path)?.value);
  return f32((scalar as { value: unknown }).value);
}

/** What a component gives its instances: its set's properties, or its own. Nothing where it is gone. */
export function definitionsOf(main: ComponentNode | null | undefined): ComponentPropertyDefinitions {
  const holder = main?.parent?.type === 'COMPONENT_SET' ? main.parent : main;
  return holder && (holder.remote || holder.parent) ? holder.componentPropertyDefinitions : {};
}

/** An instance property's value as `componentProperties` reports it: a swap by its component's id. A `text` may be a component's name too. */
function expectedSet(resolved: Resolved, value: SetField[string]['value'], text: boolean): unknown {
  if (typeof value === 'object')
    return 'token' in value ? { variable: resolved.variable(value.token).id } : resolved.component({ key: value.key }).id;
  if (typeof value !== 'string' || text) return value;
  try {
    return resolved.component({ name: value } as ComponentRef).id;
  } catch (_notAComponent) {
    return value;
  }
}

/** The `TEXT` properties of the component an instance shows: none where it takes it from a property, or it is not found. */
function textsOf(resolved: Resolved, component: Value | undefined): string[] {
  if (!component || component.kind === 'property') return [];
  const ref: ComponentRef = component.kind === 'key' ? { key: component.key } : { name: String((component as { value: unknown }).value) };
  try {
    const definitions = definitionsOf(resolved.component(ref));
    return Object.keys(definitions)
      .filter((key) => definitions[key].type === 'TEXT')
      .map(nameOf);
  } catch (_notFound) {
    return [];
  }
}

/**
 * The receipt the file's value would leave, for each field of a layer. A field whose lookup fails (a name a dry run
 * only expects) has none, and reads as moved.
 */
export function expectedOf(layer: Layer, given: Resolved, wiring: Wiring): Record<string, string> {
  const resolved = given.at(layer);
  const expected: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(layer.fields)) {
    try {
      if (field === 'set') {
        const texts = textsOf(resolved, layer.fields.component as Value | undefined);
        for (const [name, entry] of Object.entries(value as SetField))
          expected[`set ${name}`] = expectedSet(resolved, entry.value, texts.includes(name));
      } else expected[field] = expectedField(resolved, wiring, field, value);
    } catch (_unresolved) {
      // Left out: the field is written.
    }
  }
  // A field whose every part has a value of its own shows nowhere, on the node as in the file.
  for (const [field, parts] of Object.entries(BOUND_BY_PARTS))
    if (field in expected && parts.every((part) => part in layer.fields)) expected[field] = null;
  return receiptOf(expected);
}

/**
 * Writes each layer's receipt once the run's writes are done: after a member is in its set, since combining gives its
 * wired layers the set's keys. A field the run wrote takes the hash of what Figma reports now; one it did not keeps the
 * hash it had, so a field kept as drift is still drift on the next run. The receipt lists the fields the file declares
 * now: one it stopped declaring was reported once and leaves it. Beside a bound colour it records the alpha the modes the
 * layer stands in give it, where that is not the default's.
 */
export async function stampReceipts(written: Written[], resolved?: Resolved): Promise<void> {
  for (const { node, layer, fields, stopped } of written) {
    if (node.removed) continue;
    const names = fieldNames(layer);
    const reported = await reportedOf(node, fields ?? names, names);
    const now = receiptOf(reported);
    const stamp = stampOn(node);
    const held = stamp?.receipt ?? {};
    const receipt: Record<string, string> = {};
    const bound: Record<string, BoundVariable[]> = {};
    for (const name of names) {
      receipt[name] = stopped && !held[name] ? '' : (now[name] ?? held[name] ?? '');
      const variables = name in reported ? await boundIn(reported[name]) : stamp?.bound?.[name];
      if (variables && resolved && name in reported) withAlphas(variables, layer, name, resolved);
      if (variables && variables.length > 0) bound[name] = variables;
    }
    updateStamp(node, { receipt, bound });
  }
}

/** Each colour token of a paint list, its alpha where the layer stands, and at the defaults; none where a bound colour brings its own. */
function alphasOf(layer: Layer, field: string, resolved: Resolved): Array<{ variable: string; alpha: number; usual: number } | undefined> {
  if (bindsAlpha() || FIELDS[field]?.token?.bind?.call !== 'paint') return [];
  const here = resolved.at(layer);
  return (layer.fields[field] as Value[]).map((paint) => {
    if (paint.kind !== 'token' || here.composite(paint.path)) return undefined;
    const alpha = alphaOf(here, paint.path);
    return {
      variable: here.color(paint.path).id,
      alpha,
      usual: (here.valueOf(paint.path)?.usual as RGBA | undefined)?.a ?? alpha,
    };
  });
}

/** Gives each colour a field is bound to the alpha written beside it, where it is not the default's. */
function withAlphas(bound: BoundVariable[], layer: Layer, field: string, resolved: Resolved): void {
  for (const entry of alphasOf(layer, field, resolved)) {
    const variable = entry && entry.alpha !== entry.usual && bound.find(({ id }) => id === entry.variable);
    if (variable) variable.alpha = entry.alpha;
  }
}

/**
 * The paint lists to write again for an alpha alone, in Figma, where no receipt holds it (ruling 8a): the opacity is the
 * one Toghen left, and the modes the layer stands in now give another. What it left is what its stamp records, or, with
 * nothing recorded, the alpha at the defaults, which it wrote in every mode up to 0.3.2. A list with an opacity that is
 * neither is a person's: it is no drift, and is left as it is.
 */
export function alphaMovedOf(layer: Layer, existing: LayerSnapshot, resolved: Resolved): string[] {
  return flatMap(Object.entries(existing.opacities ?? {}), ([field, paints]) => {
    try {
      const alphas = field in layer.fields ? alphasOf(layer, field, resolved) : [];
      if (alphas.length !== paints.length) return [];
      const each = alphas.map((alpha, at) => alpha && paints[at] && { ...alpha, ...paints[at] }).filter((entry) => entry !== undefined);
      const asLeft = each.every(({ now, left, usual }) => f32(now) === f32(left ?? usual));
      return asLeft && each.some(({ alpha, left, usual }) => f32(alpha) !== f32(left ?? usual)) ? [field] : [];
    } catch (_unresolved) {
      // A variable a dry run only expects: the field reads as moved already.
      return [];
    }
  });
}

/** What `alphaMovedOf` compares, of a layer's paint lists: each bound paint's opacity, and the alpha the stamp records with it. */
export function opacitiesOf(
  node: SceneNode,
  fields: readonly string[],
  bound: Record<string, BoundVariable[]> | undefined,
): NonNullable<LayerSnapshot['opacities']> {
  const out: NonNullable<LayerSnapshot['opacities']> = {};
  if (bindsAlpha()) return out;
  for (const field of fields) {
    if (FIELDS[field]?.token?.bind?.call !== 'paint') continue;
    const paints = (node as unknown as Record<string, unknown>)[field];
    if (!Array.isArray(paints)) continue;
    out[field] = (paints as SolidPaint[]).map((paint) => {
      const variable = paint.type === 'SOLID' ? paint.boundVariables?.color?.id : undefined;
      const left = bound?.[field]?.find(({ id }) => id === variable)?.alpha;
      return variable === undefined ? undefined : { now: paint.opacity ?? 1, ...(left !== undefined ? { left } : {}) };
    });
  }
  return out;
}

/** The variables a reported value is bound to: every `variable` in it that names one, by id and name. */
async function boundIn(value: unknown): Promise<BoundVariable[]> {
  const ids = new Set<string>();
  const walk = (at: unknown): void => {
    if (Array.isArray(at)) at.forEach(walk);
    else if (typeof at === 'object' && at !== null)
      for (const [key, inner] of Object.entries(at)) {
        if (key === 'variable' && typeof inner === 'string') ids.add(inner);
        else walk(inner);
      }
  };
  walk(value);
  const out: BoundVariable[] = [];
  for (const id of ids) {
    const variable = await figma.variables.getVariableByIdAsync(id);
    if (variable) out.push({ id, name: variable.name });
  }
  return out;
}

/**
 * The fields of a stamped layer that lost their binding with their variable: Figma no longer shows the receipt, and a
 * variable the field was bound to is gone, or its id now names another variable. Such a field was not edited by hand.
 */
export async function orphanedOf(
  bound: Record<string, BoundVariable[]> | undefined,
  receipt: Record<string, string>,
  reported: Record<string, string>,
): Promise<string[]> {
  const out: string[] = [];
  for (const [field, variables] of Object.entries(bound ?? {})) {
    if (reported[field] === receipt[field]) continue;
    for (const { id, name } of variables) {
      if ((await figma.variables.getVariableByIdAsync(id))?.name === name) continue;
      out.push(field);
      break;
    }
  }
  return out;
}

/** A colour variable's alpha in its collection's default mode, through the variables it follows. */
async function alphaAtDefault(id: string): Promise<number> {
  const variable = await figma.variables.getVariableByIdAsync(id);
  const collection = variable && (await figma.variables.getVariableCollectionByIdAsync(variable.variableCollectionId));
  const value = variable?.valuesByMode[collection?.defaultModeId ?? ''] as VariableAlias | RGBA | undefined;
  return value && 'id' in value ? alphaAtDefault(value.id) : (value?.a ?? 1);
}

/**
 * The fields whose paints differ from the receipt only by an opacity beside a bound colour that is the colour's own alpha
 * at the default: Toghen wrote it there in FigCraft up to 0.1.22, where the colour brings it (`reportedPaint`), so it is
 * taken back. The stamp says nothing of it, so that same opacity set by hand is taken back too; any other is drift.
 */
export async function alphaTwiceOf(receipt: Record<string, string>, reported: Record<string, unknown>): Promise<string[]> {
  const out: string[] = [];
  for (const [field, paints] of Object.entries(reported)) {
    if (FIELDS[field]?.token?.bind?.call !== 'paint' || !Array.isArray(paints)) continue;
    let twice = false;
    const once = await Promise.all(
      (paints as Array<{ variable?: string; opacity?: number }>).map(async (paint) => {
        const { variable, opacity } = paint;
        // FigCraft keeps a colour in bytes.
        if (variable === undefined || opacity === undefined || Math.abs(opacity - (await alphaAtDefault(variable))) >= 1 / 255)
          return paint;
        twice = true;
        return { variable };
      }),
    );
    if (twice && receiptOf({ [field]: once })[field] === receipt[field]) out.push(field);
  }
  return out;
}
