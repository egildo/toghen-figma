/**
 * The component engine's writes, in FigCraft's commands: the FigCraft target's apply (plan, *Components in FigCraft*).
 *
 * The run is the plugin's own (`main/components/run.ts`): it resolves, snapshots and plans through the FigCraft view of
 * the file (`figcraftScene.ts`), and hands the steps here instead of to Figma's apply. Each step becomes FigCraft
 * commands, sent as one batch, one undo step: `{"$step": n}` stands for what an earlier command of the batch made, so a
 * member is built whole in one request. The receipts are then taken as in Figma, last, from what FigCraft reports once
 * every write is in, through the same `stampReceipts`, and sent as one more batch.
 *
 * Not every field is built for FigCraft yet: `refuses` names those a run would write, and the run stops before its first
 * write, a dry run included.
 */

import { bare, constrained, keyName, parseCombination, placed, renameAxis, slotKey } from '../shared/components/diff.js';
import { FIELDS } from '../shared/components/fields.js';
import type {
  ComponentRef,
  Constraints,
  GridPlacement,
  Layer,
  LayoutGridRecord,
  Member,
  Modes,
  Property,
  SetField,
  Track,
  Value,
} from '../shared/components/model.js';
import type { Desired, SetSpec, Step } from '../shared/components/steps.js';
import { shown, sizesItself } from '../shared/components/validate.js';
import { boundIdOf } from '../main/utils/boundVariables.js';
import {
  foreignIn,
  hadSide,
  placeMembers,
  sidesAreNew,
  slotNodesOf,
  stampSet,
  withResets,
  type Applied,
  type AppliedArtboard,
} from '../main/components/apply.js';
import { effectsOf, gradientPaint, layoutGridOf, literalBlur, plannedValueLines, withAlias } from '../main/components/fieldWriter.js';
import { definitionsOf, stampReceipts, type Written } from '../main/components/receipt.js';
import { preferredOf, type Resolved } from '../main/components/resolve.js';
import { membersOf, stampedTree } from '../main/components/snapshot.js';
import { isOwn, stampOn, strip, updateStamp, type Identity } from '../main/components/stamp.js';
import { givenOn, keepsChildren, orStampWhatItWrote, staleDefaults, variantFor, type Updated } from '../main/components/update.js';
import { isNative, reportedBy, SLOT_LIMITS, UNREPORTED_KEY, type FcNode, type Scene, type Unreported } from './figcraftScene.js';
import { effectsValue, paintsValue, type Step as Command } from './figcraftFile.js';
import { splitKey } from './figcraftLibrary.js';

/** What the apply needs of the target: a batch in the pinned file, the file as it is now, and the view's writes sent. */
export interface Target {
  batch(label: string, commands: Command[]): Promise<unknown[]>;
  scene(): Promise<Scene>;
  flush(label: string): Promise<void>;
}

/** A node the batch has not made yet, as the batch names it, or one that exists, by its id. */
type Ref = number | { $step: number };

class Batch {
  readonly commands: Command[] = [];
  add(command: string, params: Record<string, unknown>): Ref {
    this.commands.push({ command, params });
    return { $step: this.commands.length - 1 };
  }
}

const idOf = (results: unknown[], ref: Ref): number => (typeof ref === 'number' ? ref : Number((results[ref.$step] as { id: unknown }).id));

// ---------------------------------------------------------------------------
// what is built for FigCraft
// ---------------------------------------------------------------------------

/** A plain field: its `node.set` name, and its value in FigCraft's spelling. */
const lower = (value: unknown): string => String(value).toLowerCase();
const camel = (value: unknown): string => lower(value).replace(/_(.)/g, (_, c: string) => c.toUpperCase());
const PLAIN: Record<string, [string, (value: unknown) => unknown]> = {
  layoutMode: ['layout', (value) => (value === 'NONE' ? null : lower(value))],
  layoutWrap: ['wrap', (value) => value === 'WRAP'],
  layoutPositioning: ['absolute', (value) => value === 'ABSOLUTE'],
  layoutSizingHorizontal: ['sizingH', lower],
  layoutSizingVertical: ['sizingV', lower],
  primaryAxisAlignItems: ['mainAlign', camel],
  counterAxisAlignItems: ['crossAlign', lower],
  strokeAlign: ['strokeAlign', lower],
  clipsContent: ['clip', (value) => value],
  textAutoResize: ['textAutoResize', camel],
  textAlignHorizontal: ['textAlign', lower],
  textAlignVertical: ['textAlignVertical', (value) => (value === 'CENTER' ? 'middle' : lower(value))],
  textCase: ['textCase', camel],
  textDecoration: ['textDecoration', lower],
  visible: ['visible', (value) => value],
  rotation: ['rotation', (value) => value],
  counterAxisAlignContent: ['contentAlign', camel],
  strokeJoin: ['strokeJoin', lower],
  strokeCap: ['strokeCap', (value) => STROKE_CAP[String(value)] ?? camel(value)],
  blendMode: ['blend', (value) => BLEND[String(value)] ?? camel(value)],
  leadingTrim: ['leadingTrim', camel],
  gridChildHorizontalAlign: ['gridAlignH', (value) => (value === 'AUTO' ? null : lower(value))],
  gridChildVerticalAlign: ['gridAlignV', (value) => (value === 'AUTO' ? null : lower(value))],
};

/** Figma's line caps FigCraft spells otherwise than in camel case (measured 23 October 2026, 0.10.0). */
export const STROKE_CAP: Record<string, string> = { ARROW_LINES: 'lineArrow', ARROW_EQUILATERAL: 'triangleArrow' };

/** Figma's blend modes FigCraft spells otherwise than in camel case. */
export const BLEND: Record<string, string> = { PASS_THROUGH: 'pass through', LINEAR_BURN: 'plusDarker', LINEAR_DODGE: 'plusLighter' };

/** Figma's constraints in FigCraft's words, per axis. */
export const CONSTRAINT: Record<'horizontal' | 'vertical', Record<string, string>> = {
  horizontal: { MIN: 'left', MAX: 'right', STRETCH: 'leftRight', CENTER: 'center', SCALE: 'scale' },
  vertical: { MIN: 'top', MAX: 'bottom', STRETCH: 'topBottom', CENTER: 'center', SCALE: 'scale' },
};

/**
 * Fields FigCraft takes and does not always report (measured 23 October 2026, and again with 0.20.0 and 0.21.0 on 23
 * December 2026): normal against pass-through, corner smoothing on square corners, constraints where FigCraft leaves them
 * out, a stroke's fields on a layer with no stroke, and the cell of a grid's child that is hidden or absolute. What
 * Toghen wrote of them is kept beside the stamp, and read back from there only where FigCraft's silence says nothing.
 */
export const UNREPORTED_FIELDS = [
  'blendMode',
  'cornerSmoothing',
  'constraints',
  'strokeWeight',
  'strokeTopWeight',
  'strokeRightWeight',
  'strokeBottomWeight',
  'strokeLeftWeight',
  'strokeAlign',
  'strokeJoin',
  'strokeCap',
  'dashPattern',
  'grid',
  'gridChildHorizontalAlign',
  'gridChildVerticalAlign',
];

/** A dimension: its `node.set` name, and the field `variable.bind` binds. */
const DIMENSION: Record<string, string> = {
  itemSpacing: 'gap',
  counterAxisSpacing: 'crossGap',
  paddingTop: 'paddingTop',
  paddingRight: 'paddingRight',
  paddingBottom: 'paddingBottom',
  paddingLeft: 'paddingLeft',
  cornerRadius: 'cornerRadius',
  strokeWeight: 'strokeWeight',
  strokeTopWeight: 'strokeTopWeight',
  strokeRightWeight: 'strokeRightWeight',
  strokeBottomWeight: 'strokeBottomWeight',
  strokeLeftWeight: 'strokeLeftWeight',
  opacity: 'opacity',
  width: 'width',
  height: 'height',
  minWidth: 'minWidth',
  maxWidth: 'maxWidth',
  minHeight: 'minHeight',
  maxHeight: 'maxHeight',
  x: 'x',
  y: 'y',
  // In a grid, `gap` is the column gap and `crossGap` the row gap (measured 23 October 2026).
  gridColumnGap: 'gap',
  gridRowGap: 'crossGap',
  cornerSmoothing: 'cornerSmoothing',
  listSpacing: 'listSpacing',
  maxLines: 'maxLines',
};
const CORNERS = ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'];
const SIDES = ['strokeTopWeight', 'strokeRightWeight', 'strokeBottomWeight', 'strokeLeftWeight'];
/** The fields FigCraft keeps as one with their parts: to write one is to write them all. */
const WHOLES = [
  ['cornerRadius', ...CORNERS],
  ['strokeWeight', ...SIDES],
];
const TEXT = ['fontFamily', 'fontStyle', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing', 'paragraphSpacing', 'paragraphIndent'];
const OTHER = [
  'modes',
  'fills',
  'strokes',
  'effects',
  'layoutGrids',
  'effectStyle',
  'textStyle',
  'characters',
  'component',
  'set',
  'constraints',
  'dashPattern',
  'grid',
  'gridRowSizes',
  'gridColumnSizes',
  'isExposedInstance',
];

/** The fields a FigCraft run writes. Any other is refused by name, before the run writes anything. */
export const BUILT = new Set([...Object.keys(PLAIN), ...Object.keys(DIMENSION), ...CORNERS, ...TEXT, ...OTHER]);

/** Where a new member stands while it joins its set: off the set's top-left corner. The end of the run lays the members out. */
const AWAY = 100000;

/** The fields FigCraft rounds to two decimals. */
const ROUNDED = ['width', 'height', 'x', 'y', 'rotation', 'lineHeight', 'letterSpacing'];

/**
 * What a layer says that Figma holds, by its documentation, and FigCraft never settles on: every run would write it
 * again, or find its own work changed. The field, for its line, and why. Each was measured by three runs (24 December
 * 2026, 0.20.0 and 0.21.0).
 */
function unsettled(
  layer: Layer,
  parent: Layer | undefined,
  resolved: Resolved,
  properties: readonly Property[],
  modes: Modes | undefined,
): Array<[field: string, why: string]> {
  const out: Array<[string, string]> = [];
  const said = (of: Layer, field: string): unknown => (of.fields[field] as { value?: unknown } | undefined)?.value;
  const again = 'so every run would write it again';
  const changed = 'so every run would find it changed';

  for (const field of ROUNDED) {
    const v = layer.fields[field] as Value | undefined;
    if (!v) continue;
    // A bound token is its variable, which no run compares by its value.
    const text = field === 'lineHeight' || field === 'letterSpacing';
    const written =
      v.kind !== 'token'
        ? said(layer, field)
        : text
          ? resolved.textValue(field, v.path)?.value
          : FIELDS[field].token?.bind
            ? undefined
            : resolved.valueOf(v.path)?.value;
    const { value, unit } = (typeof written === 'object' ? written : { value: written }) as { value?: unknown; unit?: string };
    if (typeof value !== 'number') continue;
    const kept = Math.round(value * 100) / 100;
    if (Math.fround(kept) === Math.fround(value)) continue;
    const rounds = `and FigCraft keeps two decimals, ${again}`;
    if (v.kind === 'token')
      out.push([
        field,
        `${field} follows {${v.path}}, written as ${value}${unit === 'PERCENT' ? '%' : ''}, ${rounds}; give the token a value that needs no more`,
      ]);
    else {
      const size = field === 'width' || field === 'height';
      const near = size ? Math.max(kept, 0.01) : field === 'rotation' && kept === -180 ? 180 : kept;
      out.push([field, `${field} is ${value}, ${rounds}; write ${field}=${field === 'rotation' ? '' : '(literal)'}${near}`]);
    }
  }

  const turn = said(layer, 'rotation');
  if (turn === -180) out.push(['rotation', `rotation is -180, which FigCraft keeps as 180, ${again}; write rotation=180`]);

  for (const [sizing, size, other, along] of [
    ['layoutSizingHorizontal', 'width', 'height', 'HORIZONTAL'],
    ['layoutSizingVertical', 'height', 'width', 'VERTICAL'],
  ] as const) {
    if (said(layer, sizing) !== 'FILL') continue;
    // Hidden, it settles on the second run.
    if (
      shown(layer, properties) &&
      typeof turn === 'number' &&
      turn % 180 !== 0 &&
      (layer.fields[other] as Value | undefined)?.kind === 'literal'
    )
      out.push([
        other,
        `it is turned, has ${sizing}=FILL and gives its ${other}, which FigCraft changes as the layer fills, ${again}; give it a ${size} in place of FILL, or drop the ${other} or the rotation`,
      ]);
    // Across the flow the layer takes the size of the largest beside it, and that settles.
    if (parent && said(parent, sizing) === 'HUG' && [along, 'GRID'].includes(String(said(parent, 'layoutMode'))))
      out.push([
        sizing,
        `it fills the ${size} of "${parent.address}", which hugs it, and FigCraft fixes one of the two, ${changed}; give "${parent.address}" a ${size} in place of HUG, or "${layer.address}" in place of FILL`,
      ]);
  }

  /** What a limit that is a variable holds in the modes the layer stands in, and those modes where they make it other than its default. */
  const numberIn = (limit: string): number | undefined => {
    const v = layer.fields[limit] as Value | undefined;
    return v?.kind === 'token' ? resolved.numberOf(v.path, modes) : undefined;
  };
  const whichIs = (path: string, held: number | undefined): string =>
    `which is ${held}${
      !modes || held === resolved.numberOf(path, {})
        ? ''
        : ` in ${Object.entries(modes)
            .map(([collection, mode]) => `${collection}=${mode}`)
            .join(' ')}`
    }`;

  // A limit that is a variable, beside a size that is not: FigCraft keeps the limit, to two decimals, where a layout holds
  // the layer: its own, or the one it stands in, where a hidden layer settles on the second run. An instance's layout, and
  // that of a slot it fills, are those of the variant it shows. A size that is a variable settles, whatever its limit
  // (measured 25 December 2026, 0.20.0).
  const laidOut = (of?: Layer, slot?: string): boolean => {
    let mode = of && (said(of, 'layoutMode') as string | undefined);
    if (of?.kind === 'INSTANCE') {
      const main = variantOf(of, resolved, properties);
      mode = (slot === undefined ? main : main && slotNodesOf(main).find((node) => node.name === slot))?.layoutMode;
    }
    return mode !== undefined && mode !== 'NONE';
  };
  if (laidOut(layer) || (laidOut(parent, layer.slot) && shown(layer, properties) && said(layer, 'layoutPositioning') !== 'ABSOLUTE'))
    for (const [size, limit, side, least] of [
      ['width', 'minWidth', 'under', 'least'],
      ['width', 'maxWidth', 'over', 'most'],
      ['height', 'minHeight', 'under', 'least'],
      ['height', 'maxHeight', 'over', 'most'],
    ] as const) {
      const given = layer.fields[size] as Value | undefined;
      const token = layer.fields[limit] as Value | undefined;
      if (given?.kind !== 'literal' || token?.kind !== 'token') continue;
      const held = numberIn(limit);
      if (held === undefined) continue;
      const [written, kept] = [given.value as number, held].map((value) => Math.round(value * 100) / 100);
      if (side === 'under' ? written >= kept : written <= kept) continue;
      // Of two variables the wrong way round, FigCraft keeps the minimum.
      const minimum = numberIn(limit.replace('max', 'min'));
      if (side === 'over' && minimum !== undefined && written === Math.round(minimum * 100) / 100) continue;
      out.push([
        size,
        `${size} is ${given.value}, ${side} its ${limit} {${token.path}}, ${whichIs(token.path, held)}, and FigCraft keeps the limit, ${again}; write a ${size} of at ${least} ${kept}, or drop one of the two`,
      ]);
    }

  // A minimum over its maximum, one of the two a variable: FigCraft writes one of them over, whatever holds the layer. Two
  // literals are the check's to refuse, and two variables settle (measured 25 December 2026, 0.20.0 and 0.21.0).
  for (const [min, max] of [
    ['minWidth', 'maxWidth'],
    ['minHeight', 'maxHeight'],
  ]) {
    const [low, high] = [min, max].map((limit) => {
      const v = layer.fields[limit] as Value | undefined;
      if (v?.kind === 'literal') return { value: v.value as number, says: `(literal)${v.value}` };
      return v?.kind === 'token'
        ? { value: numberIn(limit), says: `{${v.path}}, ${whichIs(v.path, numberIn(limit))}`, token: true }
        : undefined;
    });
    if (low?.value === undefined || high?.value === undefined || low.token === high.token || low.value <= high.value) continue;
    out.push([
      min,
      `its ${min} is ${low.says}${low.token ? ',' : ''} and its ${max} is ${high.says}, and FigCraft keeps no minimum over a maximum, ${changed}; change one of the two`,
    ]);
  }

  if (layer.fields.maxLines && layer.fields.maxHeight && said(layer, 'maxHeight') !== null)
    out.push(['maxLines', `it has maxLines and maxHeight, and FigCraft keeps one of the two, ${changed}; drop one`]);
  return out;
}

/** The variant an instance layer shows, or its component where that is no set; undefined while the file has none. */
function variantOf(layer: Layer, resolved: Resolved, properties: readonly Property[]): ComponentNode | undefined {
  try {
    const usual = componentOf({ resolved, spec: { properties } }, layer);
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
function modesAt(
  layer: Layer,
  around: Modes | undefined,
  resolved: Resolved,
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

/** Why a run cannot be built in FigCraft: each field, kind or property it would need that is not built here yet. */
export function refuses(desired: Desired, steps: Step[], resolved: Resolved): string[] {
  const out = new Set<string>();
  const where = (layer: Layer): string => `"${desired.component.name}" ${layer.address}`;
  const visit = (layer: Layer, fields: readonly string[] = Object.keys(layer.fields), deep = true): void => {
    for (const field of fields) {
      if (field === 'textTruncation')
        out.add(
          `${where(layer)}: textTruncation is not built in FigCraft, whose truncation is a text's sizing (textAutoResize "truncate"), not Figma's ending`,
        );
      else if (!BUILT.has(field) && !field.startsWith('set ')) out.add(`${where(layer)}: the field ${field} is not built in FigCraft yet`);
      if (field === 'strokeCap' && (layer.fields.strokeCap as { value?: unknown }).value === 'TRIANGLE_FILLED')
        out.add(`${where(layer)}: the line cap TRIANGLE_FILLED has no match in FigCraft, whose one triangle is ARROW_EQUILATERAL`);
      if (field === 'textCase' && (layer.fields.textCase as { value?: unknown }).value === 'SMALL_CAPS_FORCED')
        out.add(`${where(layer)}: the text case SMALL_CAPS_FORCED has no match in FigCraft, whose one small caps is SMALL_CAPS`);
      const named = layer.fields.component as Value;
      if (field === 'component' && named.kind === 'key' && !splitKey(named.key))
        out.add(
          `${where(layer)}: a component named by a Figma key is not built in FigCraft, whose keys are <library id>:<asset id>; name the component, and declare its library with --use`,
        );
    }
    if (deep) {
      layer.children.forEach((child) => {
        visit(child);
      });
    }
  };
  for (const step of steps) {
    if (step.kind === 'CREATE_SET') {
      step.members.forEach((member) => {
        visit(member.tree);
      });
    } else if (step.kind === 'CREATE_ARTBOARD' || step.kind === 'CREATE_MEMBER') visit(step.member.tree);
    else if (step.kind === 'CREATE_LAYER' || step.kind === 'REPLACE_LAYER') visit(step.layer, Object.keys(step.layer.fields), false);
    else if (step.kind === 'PATCH_LAYER') visit(step.layer, step.fields, false);
  }
  const settle = (layer: Layer, around: Modes | undefined, parent?: Layer): void => {
    const { properties } = desired.component;
    const modes = modesAt(layer, around, resolved, properties);
    for (const [field, why] of unsettled(layer, parent, resolved, properties, modes)) {
      const loc = layer.fieldLoc?.[field] ?? layer.loc;
      out.add(`${where(layer)}: ${why}${loc ? ` (line ${loc.line})` : ''}`);
    }
    for (const child of layer.children)
      settle(child, child.slot === undefined ? modes : modesAt(layer, around, resolved, properties, child.slot), layer);
  };
  // What a member or an artboard stands in outside its file, a page a person pinned, is not known here: its defaults.
  for (const { tree } of desired.members) settle(tree, {});
  for (const property of desired.component.properties) {
    if (preferredOf(property).some((value) => 'key' in value)) {
      out.add(
        `"${desired.component.name}": the preferred values of "${property.name}" name Figma's published keys, which FigCraft does not hold; name the components with name=`,
      );
    }
    const given = (property as { default?: unknown }).default;
    if ((property.type === 'TEXT' || property.type === 'BOOLEAN') && typeof given === 'object')
      out.add(`"${desired.component.name}": the default of "${property.name}" is a token, which FigCraft does not bind to a property yet`);
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// one layer's fields, as commands
// ---------------------------------------------------------------------------

interface Build {
  resolved: Resolved;
  spec: SetSpec;
  /** Property name to its default, which a wired field shows. */
  defaults: Map<string, string | boolean>;
  /** Wires to make once the set has its properties: a layer, the field, the property. */
  wires: Array<{ ref: Ref; field: string; property: string }>;
  /** What fills a new instance's slot, made once the instance and its slot layer exist. */
  later: Array<{ instance: Ref; layer: Layer }>;
  /** Frames to make slots, and instances to expose, once they are inside a main component, which FigCraft requires. */
  slots: Array<{ ref: Ref; name: string }>;
  exposes: Array<{ ref: Ref; exposed: boolean }>;
}

/** A length as FigCraft takes one: pixels as a number, a percentage as `"150%"`, auto as `"auto"`. */
function lengthFor(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const { unit, value: amount } = value as { unit: string; value?: number };
  return unit === 'AUTO' ? 'auto' : unit === 'PERCENT' ? `${amount}%` : amount;
}

/**
 * A file's paint as FigCraft takes it, and what is then bound in it, by the field after the paint's index: `color` for
 * a solid, `stops/<j>/color` for a gradient's stop that follows a token.
 */
function paintFor(build: Build, paint: Value): { paint: unknown; binds: Array<[string, string]> } {
  if (paint.kind !== 'token') return { paint: String((paint as { value: string }).value), binds: [] };
  const composite = build.resolved.composite(paint.path);
  if (composite?.paint) {
    const gradient = gradientPaint(build.resolved, composite);
    const binds = gradient.gradientStops.flatMap(
      (stop, j): Array<[string, string]> => (stop.boundVariables?.color ? [[`stops/${j}/color`, stop.boundVariables.color.id]] : []),
    );
    return { paint: paintsValue({ paints: [gradient] })[0], binds };
  }
  const variable = build.resolved.color(paint.path);
  // The colour is the variable's once it is bound, its alpha included, which FigCraft paints at once and in the layer's
  // mode (measured); black stands in until then. An opacity written beside it would multiply that alpha.
  return { paint: { type: 'solid', color: '#000000' }, binds: [['color', variable.id]] };
}

/** A dash pattern's lengths, a token's or the file's own. */
const dashesOf = (build: Build, dashes: Value[]): unknown =>
  dashes[0]?.kind === 'token'
    ? build.resolved.valueOf(dashes[0].path)!.value
    : dashes.map((dash) => Number((dash as { value: unknown }).value));

/** A grid track as FigCraft takes one: Figma's `FIXED`, `FLEX` and `HUG` are FigCraft's `fixed`, `fill` and `hug`. */
const trackFor = (track: Track): { sizing: string; value?: number } =>
  track.type === 'HUG' ? { sizing: 'hug' } : { sizing: track.type === 'FLEX' ? 'fill' : 'fixed', value: track.value ?? 1 };

/** FigCraft's names for a layout grid's fields, and for the parts `variable.bind` binds (`layoutGrids/<i>/count`). */
const GRID_AS: Record<string, string> = { count: 'count', gutterSize: 'gutter', offset: 'offset', sectionSize: 'size' };

/** A layout grid as FigCraft's `grids` takes it, from Figma's. */
function gridFor(grid: LayoutGrid): Record<string, unknown> {
  const read = grid as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { kind: grid.pattern.toLowerCase(), visible: grid.visible ?? true, color: grid.color };
  if (grid.pattern !== 'GRID') out.align = grid.alignment.toLowerCase();
  for (const [figma, fc] of Object.entries(GRID_AS)) if (typeof read[figma] === 'number') out[fc] = read[figma];
  return out;
}

/**
 * The commands that write a layer's fields, in Figma's order (`applyFields`): layout first, then the text, the size,
 * the dimensions, the paints, the strokes, visibility, modes. With `only`, those fields alone, and nothing a new node
 * is given beyond them; `held` is then the layer as the file has it now, and `kept` the fields a person changed that stay.
 */
function fieldCommands(
  batch: Batch,
  build: Build,
  ref: Ref,
  layer: Layer,
  root: boolean,
  only?: ReadonlySet<string>,
  held?: SceneNode,
  kept: readonly string[] = [],
): void {
  const f = layer.fields;
  const has = (name: string): boolean => name in f && (!only || only.has(name));
  const set = (props: Record<string, unknown>): void => void batch.add('node.set', { ids: [ref], props });
  const bind = (field: string, variable: string | null): void => void batch.add('variable.bind', { ids: [ref], field, variable });
  const value = (name: string): Value => f[name] as Value;
  const plainOf = (v: Value): unknown => (v as { value: unknown }).value;
  const container = layer.kind === 'FRAME' || layer.kind === 'SLOT';

  const writePlain = (name: string): void => {
    const v = value(name);
    if (v.kind === 'property' || v.kind === 'token') return;
    const [prop, to] = PLAIN[name];
    set({ [prop]: to(plainOf(v)) });
  };
  const writeDimension = (name: string): void => {
    const v = value(name);
    const fc = DIMENSION[name] ?? name;
    if (v.kind === 'token' && FIELDS[name]?.token?.bind) bind(fc, build.resolved.variable(v.path).id);
    else if (v.kind === 'token') set({ [fc]: build.resolved.valueOf(v.path)!.value });
    else set({ [fc]: plainOf(v) });
  };
  const wire = (name: string): void => {
    const v = value(name);
    if (v.kind === 'property') build.wires.push({ ref, field: WIRABLE[name], property: v.name });
  };

  /**
   * The four corners, or the four sides, as they are to be: a value each, and the variable each follows. One the file
   * gives neither a value of its own nor `whole`'s, and one a person changed, keep on a layer that exists what they have,
   * but for the sides of a layer that is given its first.
   */
  const partsOf = (whole: string, parts: readonly string[]): Array<{ part: string; value: unknown; variable?: string | null }> =>
    parts.map((part) => {
      const from = part in f ? part : whole;
      if (held && (kept.includes(from) || (!(from in f) && !(whole === 'strokeWeight' && sidesAreNew(held))))) {
        const read = held as unknown as Record<string, unknown>;
        return { part, value: read[part], variable: boundIdOf(read.boundVariables as Record<string, unknown>, part) };
      }
      const v = f[from] as Value | undefined;
      // A bound one shows its variable's value once bound; 0 stands in until then.
      if (v?.kind === 'token') return { part, value: 0, variable: build.resolved.variable(v.path).id };
      return { part, value: v === undefined ? 0 : Number(plainOf(v)) };
    });

  if (has('layoutMode')) writePlain('layoutMode');
  for (const [name, count, tracks] of [
    ['gridColumnSizes', 'gridColumns', 'columnTracks'],
    ['gridRowSizes', 'gridRows', 'rowTracks'],
  ] as const) {
    if (has(name)) set({ [count]: (f[name] as Track[]).length, [tracks]: (f[name] as Track[]).map(trackFor) });
  }
  for (const name of ['layoutWrap', 'counterAxisAlignContent', 'layoutPositioning']) if (has(name)) writePlain(name);
  if (has('grid')) {
    const cell = f.grid as GridPlacement;
    set({ gridRow: cell.row, gridColumn: cell.column, gridRowSpan: cell.rowSpan ?? 1, gridColumnSpan: cell.columnSpan ?? 1 });
  }
  for (const name of ['gridChildHorizontalAlign', 'gridChildVerticalAlign']) if (has(name)) writePlain(name);

  if (layer.kind === 'TEXT') {
    if (has('textStyle')) applyStyle(batch, ref, build.resolved.textStyle((value('textStyle') as { path: string }).path).id);
    if (has('characters')) {
      const v = value('characters');
      if (v.kind === 'token') bind('characters', build.resolved.variable(v.path).id);
      else set({ characters: v.kind === 'property' ? String(build.defaults.get(v.name)) : String(plainOf(v)) });
      wire('characters');
    }
    for (const name of TEXT) {
      if (!has(name)) continue;
      const v = value(name);
      if (v.kind === 'token') {
        const written = build.resolved.textValue(name, v.path);
        if (written) set({ [name]: lengthFor(written.value) });
        else bind(name, build.resolved.variable(v.path).id);
      } else set({ [name]: plainOf(v) });
    }
    for (const name of ['textAlignHorizontal', 'textAlignVertical', 'textCase', 'textDecoration']) if (has(name)) writePlain(name);
  }

  for (const name of ['width', 'height']) if (has(name) && value(name).kind !== 'token') writeDimension(name);
  // A text that hugs its width hugs its height too in FigCraft, whatever is written, so where the file gives the height
  // alone, or HEIGHT, which is a fixed width, the width is fixed first (measured 23 December 2026, 0.20.0 and 0.21.0).
  const given = (name: string): unknown => has(name) && plainOf(value(name));
  if (
    layer.kind === 'TEXT' &&
    (given('layoutSizingVertical') === 'FIXED' || given('textAutoResize') === 'HEIGHT') &&
    !('layoutSizingHorizontal' in f) &&
    (held as TextNode | undefined)?.layoutSizingHorizontal !== 'FILL'
  )
    set({ sizingH: 'fixed' });
  // A size written fixes its axis, so the sizing the file declares is written again after it.
  for (const [name, size] of [
    ['layoutSizingHorizontal', 'width'],
    ['layoutSizingVertical', 'height'],
  ] as const) {
    if (has(name) || (has(size) && name in f && !kept.includes(name))) writePlain(name);
  }
  for (const name of ['minWidth', 'maxWidth', 'minHeight', 'maxHeight']) if (has(name)) writeDimension(name);
  for (const name of ['width', 'height']) if (has(name) && value(name).kind === 'token') writeDimension(name);
  if (has('rotation')) writePlain('rotation');
  for (const name of ['primaryAxisAlignItems', 'counterAxisAlignItems']) if (has(name)) writePlain(name);

  for (const name of [
    'itemSpacing',
    'counterAxisSpacing',
    'gridRowGap',
    'gridColumnGap',
    'paddingTop',
    'paddingRight',
    'paddingBottom',
    'paddingLeft',
    'opacity',
    'x',
    'y',
    'cornerSmoothing',
  ])
    if (has(name)) writeDimension(name);
  // A corner the file names beside `cornerRadius` overrides its corner. FigCraft keeps the four as one field: a value
  // written to it lets every corner's variable go, and in 0.10.0 a corner bound beside a bound `cornerRadius` did
  // nothing (since 0.20.0 it shows; measured 23 December 2026, and on 0.21.0). So with any corner of its own, the four
  // are written as one list, then each corner that follows a token is bound on its own, and `cornerRadius` never is.
  if (CORNERS.some((name) => name in f)) {
    if (has('cornerRadius') || CORNERS.some(has)) {
      const corners = partsOf('cornerRadius', CORNERS);
      set({ cornerRadius: corners.map((corner) => corner.value) });
      for (const { part, variable } of corners) if (variable) bind(part, variable);
    }
  } else if (has('cornerRadius')) writeDimension('cornerRadius');

  // A list is written whole, then its parts bound: written after a binding, a value lets it go.
  for (const list of ['fills', 'strokes'] as const) {
    if (has(list)) {
      const paints = (f[list] as Value[]).map((paint) => paintFor(build, paint));
      set({ [list]: paints.map((paint) => paint.paint) });
      paints.forEach((paint, at) => {
        paint.binds.forEach(([part, variable]) => {
          bind(`${list}/${at}/${part}`, variable);
        });
      });
    }
  }
  if (has('effects')) {
    const effects: Effect[] = [];
    for (const effect of f.effects as Value[]) {
      if (effect.kind === 'token') effects.push(...effectsOf(build.resolved, build.resolved.composite(effect.path)!, withAlias));
      else effects.push(literalBlur(Number(plainOf(effect))));
    }
    set({ effects: effectsValue({ effects }) });
    effects.forEach((effect, at) => {
      for (const [part, alias] of Object.entries((effect as { boundVariables?: Record<string, VariableAlias> }).boundVariables ?? {}))
        bind(`effects/${at}/${part}`, alias.id);
    });
  }
  if (has('layoutGrids')) {
    // A bound field starts at 0 and shows its variable's value once bound.
    const grids = (f.layoutGrids as LayoutGridRecord[]).map((record) => layoutGridOf(build.resolved, record, withAlias, () => 0));
    set({ grids: grids.map(gridFor) });
    grids.forEach((grid, at) => {
      for (const [part, alias] of Object.entries((grid as { boundVariables?: Record<string, VariableAlias> }).boundVariables ?? {}))
        bind(`layoutGrids/${at}/${GRID_AS[part]}`, alias.id);
    });
  }
  // A new frame starts with a fill, and one the file does not declare is not one it wants.
  if (!only && !has('fills') && (container || root)) set({ fills: [] });
  if (has('effectStyle')) applyStyle(batch, ref, build.resolved.effectStyle((value('effectStyle') as { path: string }).path).id);

  // Per-side strokes take strokeAlign INSIDE, after the weight (Figma's order, kept so both targets draw alike). One the
  // file does not declare, on a layer that had a side's weight already, stays as it is: a person may have changed it.
  const anySide = SIDES.some(has);
  const aligns = !kept.includes('strokeAlign') && (!held || 'strokeAlign' in f || !hadSide(held));
  if (anySide && aligns) set({ strokeAlign: 'inside' });
  // FigCraft keeps the four sides as one field: a side written as a value lets every side's variable go, and the bound
  // `strokeWeight`'s too (measured 23 October 2026, 0.10.0). So with any side of its own, as with the corners, the four
  // are written as one list, a side the file does not name taking `strokeWeight` (`partsOf`), then each side that follows
  // a token is bound on its own, and `strokeWeight` never is.
  if (SIDES.some((side) => side in f)) {
    if (has('strokeWeight') || anySide) {
      const weights = partsOf('strokeWeight', SIDES);
      set(Object.fromEntries(weights.map(({ part, value }) => [part, value])));
      for (const { part, variable } of weights) if (variable) bind(part, variable);
    }
  } else if (has('strokeWeight')) {
    // Four sides an earlier file drew stay over a `strokeWeight` written or bound after them: the list goes first
    // (measured 20 December 2026, 0.20.0).
    set({ strokeSides: null });
    writeDimension('strokeWeight');
  }
  if (has('strokeAlign') || (anySide && aligns && 'strokeAlign' in f)) writePlain('strokeAlign');
  for (const name of ['strokeJoin', 'strokeCap']) if (has(name)) writePlain(name);
  if (has('dashPattern')) set({ dashes: dashesOf(build, f.dashPattern as Value[]) });
  if (has('clipsContent')) writePlain('clipsContent');
  if (has('blendMode')) writePlain('blendMode');
  if (has('constraints')) {
    const { horizontal, vertical } = f.constraints as Constraints;
    set({ constraints: { horizontal: CONSTRAINT.horizontal[horizontal], vertical: CONSTRAINT.vertical[vertical] } });
  }
  if (layer.kind === 'TEXT') {
    for (const name of ['textAutoResize', 'leadingTrim']) if (has(name)) writePlain(name);
    // After truncation, as in Figma (`maxLines` holds only beside it); listed for a text that gives it alone.
    for (const name of ['listSpacing', 'maxLines']) if (has(name)) writeDimension(name);
  }

  if (has('visible')) {
    const v = value('visible');
    if (v.kind === 'token') bind('visible', build.resolved.variable(v.path).id);
    else set({ visible: v.kind === 'property' ? Boolean(build.defaults.get(v.name)) : plainOf(v) });
    wire('visible');
  }
  if (has('component')) wire('component');
  if (has('isExposedInstance')) build.exposes.push({ ref, exposed: Boolean(plainOf(value('isExposedInstance'))) });

  if (has('modes')) {
    for (const [collection, mode] of Object.entries(f.modes as Record<string, string>)) {
      const pin = build.resolved.mode(collection, mode);
      // A library's collection is copied in (linked, read-only) by the command that pins it; FigCraft checks the mode.
      if (pin.library) {
        const params = { library: pin.library.id ?? pin.library.name, collection: pin.collection.name, mode: pin.modeId, ids: [ref] };
        pinnedAt.set(params, pin.where);
        batch.add('library.setVariableMode', params);
      } else batch.add('variable.setMode', { ids: [ref], collection: pin.collection.id, mode: pin.modeId });
    }
  }
  // Whatever is written, for what it may hide: a stroke that goes, a layer no longer shown.
  if (UNREPORTED_FIELDS.some((name) => name in f)) set({ pluginData: { [UNREPORTED_KEY]: JSON.stringify(unreportedOf(build, layer)) } });
}

/** A library mode's pin, by its command's params, as the file wrote it: FigCraft's error about the mode names no line. */
const pinnedAt = new WeakMap<object, string>();

/** A failed batch that pinned a library collection's mode says where the file pinned it. */
function withPins(error: unknown, commands: readonly Command[]): Error {
  const wheres = commands.flatMap((c) => (pinnedAt.has(c.params) ? [pinnedAt.get(c.params)!] : []));
  const message = (error as Error).message;
  return wheres.length === 0
    ? (error as Error)
    : new Error(`${message}; this batch pinned a library collection's mode at ${wheres.join(', ')}`);
}

/** The names FigCraft binds a field under, before any `/`: the first fill's colour may be bound as `fill`. */
const boundUnder = (name: string): string[] =>
  WHOLES.find((whole) => whole.includes(name)) ??
  (name === 'fills' || name === 'strokes' ? [name, name.slice(0, -1)] : [DIMENSION[name] ?? name]);

/**
 * Lets go what a layer holds and a write of these fields would leave (measured 23 December 2026, 0.20.0 and 0.21.0): a
 * variable stays bound when the value written is the one it shows, and any bound under `effects` or `layoutGrids` stays
 * when the list is written, for an effect the list no longer has too; a mode pinned to one collection stays beside the
 * mode of another; a bound size stays fixed whatever sizing is written beside it. `held` is the layer as FigCraft reports
 * it, none for one made here. An instance shows its component's variables, and another variant's once it changes, so those
 * are let go on it too, and the component keeps them.
 */
function letGo(batch: Batch, build: Build, ref: Ref, layer: Layer, held?: FcNode, only?: ReadonlySet<string>): void {
  const has = (name: string): boolean => name in layer.fields && (!only || only.has(name));
  if (has('modes'))
    for (const collection of Object.keys(held?.variableModes ?? {})) batch.add('variable.setMode', { ids: [ref], collection, mode: null });
  const written = new Set(Object.keys(layer.fields).filter(has).flatMap(boundUnder));
  for (const size of ['width', 'height'] as const) if (has(sizesItself(layer, size)?.[0] ?? '')) written.add(size);
  // A text that hugs across hugs down too.
  if (layer.kind === 'TEXT' && has('layoutSizingHorizontal') && sizesItself(layer, 'width')?.[1] === 'HUG' && !('height' in layer.fields))
    written.add('height');
  if (written.size === 0) return;
  const main = layer.kind === 'INSTANCE' ? componentOf(build, layer) : undefined;
  const variants = main?.parent?.type === 'COMPONENT_SET' ? [...main.parent.children] : main ? [main] : [];
  const bound = new Set([...(held ? [held] : []), ...variants.map(reportedBy)].flatMap((node) => Object.keys(node.boundVariables ?? {})));
  for (const field of bound) if (written.has(field.split('/')[0])) batch.add('variable.bind', { ids: [ref], field, variable: null });
}

/** The fields a property drives, by the name each has in FigCraft's `propertyReferences` and `component.bindProperty`. */
const WIRABLE: Record<string, string> = { visible: 'visible', characters: 'characters', component: 'mainComponent' };

/**
 * Takes the fields to write off the property each is wired to, unless the file wires it there. It goes before the write:
 * FigCraft passes a visibility written to a wired layer on to the property's default and to every layer wired to it
 * (measured 23 December 2026, 0.20.0 and 0.21.0). So it does an instance's component, its variant included, where the
 * component it is in has no other member (measured 24 December 2026), so an instance is always taken off, and wired again
 * with its component.
 */
function unwire(batch: Batch, ref: Ref, layer: Layer, held: FcNode, only: ReadonlySet<string>): void {
  for (const [name, field] of Object.entries(WIRABLE)) {
    const wired = held.propertyReferences?.[field];
    const v = layer.fields[name] as Value | undefined;
    if (wired === undefined || !v || !only.has(name)) continue;
    if (name !== 'component' && v.kind === 'property' && v.name === wired) continue;
    batch.add('component.bindProperty', { layer: ref, property: null, field });
  }
}

/** What the file declares of the fields FigCraft does not report, as Figma would hold them: a bound one is read from its binding instead. */
function unreportedOf(build: Build, layer: Layer): Unreported {
  const out: Unreported = {};
  for (const field of UNREPORTED_FIELDS) {
    const v = layer.fields[field] as Value | undefined;
    if (v === undefined || (v.kind === 'token' && FIELDS[field]?.token?.bind)) continue;
    const held =
      field === 'constraints' || field === 'grid'
        ? { ...(v as unknown as Constraints | GridPlacement) }
        : field === 'dashPattern'
          ? dashesOf(build, v as unknown as Value[])
          : v.kind === 'token'
            ? build.resolved.valueOf(v.path)?.value
            : (v as { value: unknown }).value;
    out.fields = { ...out.fields, [field]: held };
  }
  return out;
}

/**
 * An instance's properties, by the names its component gives them: a token's variable bound, a swap by its component.
 * One `held` has bound goes on showing its variable, whatever value is written to it, until the variable is let go
 * (measured 23 December 2026, 0.20.0 and 0.21.0).
 */
function instanceCommands(batch: Batch, build: Build, ref: Ref, layer: Layer, only?: ReadonlySet<string>, held?: FcNode): void {
  const entries = Object.entries((layer.fields.set as SetField | undefined) ?? {}).filter(([name]) => !only || only.has(`set ${name}`));
  if (layer.kind !== 'INSTANCE' || entries.length === 0) return;
  const properties: Record<string, unknown> = {};
  const definitions = definitionsOf(componentOf(build, layer));
  for (const [name, { value }] of entries) {
    const field = `componentProperties/${name}`;
    if (held?.boundVariables?.[field]) batch.add('variable.bind', { ids: [ref], field, variable: null });
    if (typeof value === 'object' && 'token' in value)
      batch.add('variable.bind', { ids: [ref], field, variable: build.resolved.variable(value.token).id });
    // A text may be the name of a component too.
    else if (typeof value === 'string' && definitions[name]?.type !== 'TEXT' && componentNamed(build, value))
      properties[name] = Number(componentNamed(build, value));
    else properties[name] = value;
  }
  if (Object.keys(properties).length > 0) batch.add('instance.setProperties', { ids: [ref], properties });
}

/**
 * A style applied to a layer. A library's style is copied into the file only as it is applied (FigCraft has no import
 * alone), so its id, `<library id>:<asset id>`, is applied with `library.applyStyle`, which copies it in once.
 */
function applyStyle(batch: Batch, ref: Ref, id: string): void {
  const library = splitKey(id);
  if (library) batch.add('library.applyStyle', { library: library.library, style: library.asset, ids: [ref] });
  else batch.add('style.apply', { ids: [ref], style: id });
}

/** A component of the file by its name, for an instance swap's value: its id, or undefined when the text names none. */
function componentNamed(build: Build, name: string): string | undefined {
  try {
    return build.resolved.component({ name } as ComponentRef).id;
  } catch (_notAComponent) {
    return undefined;
  }
}

/** The component an instance layer shows: as the file names it, or a swap property's default. */
function componentOf(build: { resolved: Resolved; spec: { properties: readonly Property[] } }, layer: Layer): ComponentNode {
  const value = layer.fields.component as Value | undefined;
  if (value?.kind === 'plain' && typeof value.value === 'string') return build.resolved.component({ name: value.value });
  if (value?.kind === 'property') {
    const declared = build.spec.properties.find((p) => p.type === 'INSTANCE_SWAP' && p.name === value.name) as
      | (Property & { default: ComponentRef })
      | undefined;
    if (declared) return build.resolved.component(declared.default);
  }
  throw new Error(`INSTANCE "${layer.address}" names no component to make an instance of`);
}

/** Makes a layer and what is in it. Answers its ref; `made` collects each layer made with its ref. */
function createCommands(
  batch: Batch,
  build: Build,
  layer: Layer,
  parent: Ref | undefined,
  made: Array<{ ref: Ref; layer: Layer }>,
  root = false,
): Ref {
  const name = root ? undefined : (layer.name ?? layer.address);
  const at = parent !== undefined ? { parent } : {};
  const ref =
    layer.kind === 'TEXT'
      ? batch.add('text.create', { text: '', x: 0, y: 0, ...at })
      : layer.kind === 'INSTANCE'
        ? batch.add('instance.create', { component: Number(componentOf(build, layer).id), ...at })
        : layer.kind === 'LINE'
          ? batch.add('node.create', { type: 'line', ...at })
          : batch.add('frame.create', { ...at, ...(root ? {} : { name }) });
  if (name !== undefined) batch.add('node.set', { ids: [ref], props: { name } });
  if (layer.kind === 'INSTANCE') forgetMains(batch, ref);
  made.push({ ref, layer });
  if (layer.kind === 'SLOT') build.slots.push({ ref, name: layer.address });
  // An instance's properties before its fields: a variant switch may resize it, and the size the file states comes after.
  instanceCommands(batch, build, ref, layer);
  if (layer.kind === 'INSTANCE') letGo(batch, build, ref, layer);
  fieldCommands(batch, build, ref, layer, root);
  if (layer.kind === 'FRAME' || layer.kind === 'SLOT') for (const child of layer.children) createCommands(batch, build, child, ref, made);
  // What fills a new instance's slot goes in the instance's slot layer, which has an id only once the instance is made:
  // it is made by a second batch (`createArtboard`), any structure command taking the slot layer as its parent (measured).
  if (layer.kind === 'INSTANCE')
    for (const child of layer.children) if (child.slot !== undefined) build.later.push({ instance: ref, layer: child });
  return ref;
}

/**
 * An instance is made with a copy of its main's layer data (measured), Toghen's stamp and record among it: the run
 * empties both on an instance it makes, so what the instance holds is only ever its own.
 */
const forgetMains = (batch: Batch, ref: Ref): void =>
  void batch.add('node.set', { ids: [ref], props: { pluginData: { 'toghen.stamp': '', [UNREPORTED_KEY]: '' } } });

/**
 * The size and the place of each new layer its constraints place, again, once everything around it is made: a frame that
 * hugs grows with each layer put in it, and moves those (measured 24 December 2026, 0.20.0 and 0.21.0).
 */
function placeAgain(batch: Batch, build: Build, parent: Layer, made: Array<{ ref: Ref; layer: Layer }>): void {
  for (const layer of parent.children) {
    const fields = constrained(layer, parent);
    const ref = fields.length > 0 ? made.find((one) => one.layer === layer)?.ref : undefined;
    if (ref !== undefined) fieldCommands(batch, build, ref, layer, false, new Set(fields));
    placeAgain(batch, build, layer, made);
  }
}

/** A member: its root frame, named for its combination, its layers, then made a component. */
function memberCommands(batch: Batch, build: Build, member: Member, made: Array<{ ref: Ref; layer: Layer; is?: Identity }>): Ref {
  const ref = batch.add('frame.create', { name: member.name });
  made.push({ ref, layer: member.tree, is: { member: member.name } });
  fieldCommands(batch, build, ref, member.tree, true);
  for (const child of member.tree.children) createCommands(batch, build, child, ref, made);
  placeAgain(batch, build, member.tree, made);
  batch.add('component.create', { ids: [ref] });
  slotsMade(batch, build);
  return ref;
}

/** The ids of the components and sets a property offers first, as FigCraft takes them: each by name, resolved (one by key is refused). */
const preferredIds = (resolved: Resolved, property: Property): number[] =>
  preferredOf(property).map((value) => Number(resolved.preferred(value)!.id));

/** The frames made into slots, each with its property, by the slot's name: FigCraft makes a slot only inside a main. */
const slotsMade = (batch: Batch, build: Build, held?: Set<string>): void => {
  for (const { ref, name } of build.slots.splice(0)) {
    // In a set the first makes the property for every member, and FigCraft refuses to make it twice: each further frame,
    // and one whose property the set `held` already, is given it (measured 23 December 2026, 0.20.0 and 0.21.0).
    if (held?.has(name)) {
      batch.add('component.bindProperty', { layer: ref, property: name, field: 'slot' });
      continue;
    }
    held?.add(name);
    const property = build.spec.properties.find((p) => p.type === 'SLOT' && p.name === name);
    const preferred = property ? preferredIds(build.resolved, property) : [];
    batch.add('component.makeSlot', { id: ref, name, ...(preferred.length > 0 ? { preferred } : {}) });
  }
};

const PROPERTY_TYPE: Record<string, string> = { TEXT: 'text', BOOLEAN: 'boolean', INSTANCE_SWAP: 'instanceSwap' };

function propertyCommands(batch: Batch, build: Build, set: Ref, property: Property): void {
  if (!(property.type in PROPERTY_TYPE)) return;
  const given =
    property.type === 'INSTANCE_SWAP'
      ? Number(build.resolved.component(property.default).id)
      : (property as { default: string | boolean }).default;
  const preferred = preferredIds(build.resolved, property);
  batch.add('component.addProperty', {
    id: set,
    name: property.name,
    type: PROPERTY_TYPE[property.type],
    default: given,
    ...(preferred.length > 0 ? { preferred } : {}),
  });
}

const wireCommands = (batch: Batch, build: Build): void => {
  for (const { ref, field, property } of build.wires.splice(0)) batch.add('component.bindProperty', { layer: ref, property, field });
  for (const { ref, exposed } of build.exposes.splice(0)) batch.add('component.exposeInstance', { id: ref, exposed });
};

/**
 * A slot property's description and settings, kept on the set beside its stamp: FigCraft's slots hold no description,
 * and before 0.21.0 no settings. `native` says that FigCraft took the settings.
 */
function slotRecord(batch: Batch, set: Ref, spec: SetSpec, native = false): void {
  const slots: Unreported['slots'] = {};
  for (const property of spec.properties) {
    if (property.type !== 'SLOT') continue;
    slots[property.name] = {
      ...(property.description !== undefined ? { description: property.description } : {}),
      ...(property.slotSettings ? { slotSettings: property.slotSettings as Record<string, number | boolean> } : {}),
      ...(native ? { native } : {}),
    };
  }
  if (Object.keys(slots).length > 0)
    batch.add('node.set', { ids: [set], props: { pluginData: { [UNREPORTED_KEY]: JSON.stringify({ slots }) } } });
}

function buildOf(resolved: Resolved, spec: SetSpec): Build {
  const defaults = new Map<string, string | boolean>();
  for (const property of spec.properties)
    if (property.type === 'BOOLEAN' || property.type === 'TEXT') defaults.set(property.name, property.default as string | boolean);
  return { resolved, spec, defaults, wires: [], slots: [], exposes: [], later: [] };
}

// ---------------------------------------------------------------------------
// the steps
// ---------------------------------------------------------------------------

/** A layer this run wrote, by its FigCraft id: its receipt is taken once the run's writes are in. */
interface Wrote {
  id: number;
  layer: Layer;
  fields?: string[];
  /** A layer this run made: stamped with what it is first. */
  is?: Identity;
}

/** Sets the properties `staleDefaults` finds, a swap's component by its number. FigCraft keeps them as they are (measured 24 December 2026, 0.20.0 and 0.21.0). */
function freshDefaults(
  add: (command: string, params: Record<string, unknown>) => void,
  id: number,
  stale: ReturnType<typeof staleDefaults>,
  definitions: ComponentPropertyDefinitions,
): void {
  const properties = Object.fromEntries(
    Object.entries(stale).map(([name, value]) => [name, definitions[name].type === 'INSTANCE_SWAP' ? Number(value) : value]),
  );
  if (Object.keys(properties).length > 0) add('instance.setProperties', { ids: [id], properties });
}

/** Stamps what the run made and takes every receipt, from the file as FigCraft now reports it, and sends them. */
async function stampAll(target: Target, scene: Scene, wrote: Wrote[], label: string): Promise<void> {
  const written: Written[] = [];
  for (const { id, layer, fields, is } of wrote) {
    const node = scene.byId(String(id));
    if (!node) continue;
    if (is) updateStamp(node, { is: { ...is, address: layer.address }, receipt: {} });
    written.push({ node, layer, ...(fields ? { fields } : {}) });
  }
  await stampReceipts(written);
  await target.flush(label);
}

const pageSelect = (batch: Batch, page: { id: string }): void => void batch.add('page.select', { id: Number(page.id) });

/**
 * What one field's write takes with it in FigCraft beyond Figma's resets: a value written to a corner or a side lets
 * the variables of all four go, so the corners (and `cornerRadius`) or the sides (and `strokeWeight`) the file declares
 * are written again, but those in `kept`, which a person changed. An instance that takes another component keeps its own
 * layout grids and loses their variables (measured 23 December 2026, 0.20.0 and 0.21.0), so those are written again too.
 * So is the place of a layer that is turned, which FigCraft does about its middle, and of a text, which grows from the
 * side it is aligned to (measured the same day). The variant of an instance wired to a property is written with its
 * component (`unwire`).
 */
function figcraftResets(layer: Layer, fields: Set<string>, kept: readonly string[]): Set<string> {
  for (const whole of WHOLES) {
    if (whole.some((name) => fields.has(name))) for (const name of whole) if (name in layer.fields) fields.add(name);
  }
  if ((layer.fields.component as Value | undefined)?.kind === 'property' && [...fields].some((name) => name.startsWith('set ')))
    fields.add('component');
  if (fields.has('component') && 'layoutGrids' in layer.fields) fields.add('layoutGrids');
  if (fields.has('rotation') || layer.kind === 'TEXT') for (const name of ['x', 'y']) if (name in layer.fields) fields.add(name);
  for (const name of kept) fields.delete(name);
  return fields;
}

/** A layer's sizes, and the sizing each has. */
const AXES = { width: 'layoutSizingHorizontal', height: 'layoutSizingVertical' } as const;

/**
 * Writes back the fields a person changed (`kept`) that these commands take with them: a size written fixes its axis,
 * and an instance's other variant brings its own of each field the two variants hold differently, and its size to an
 * axis that is fixed (measured 23 December 2026, 0.20.0 and 0.21.0). Its place comes last, since a turn or a text's other
 * words move a layer.
 */
function giveBack(
  batch: Batch,
  build: Build,
  ref: Ref,
  layer: Layer,
  only: ReadonlySet<string>,
  held: SceneNode,
  kept: readonly string[],
): void {
  const read = held as unknown as Record<string, unknown>;
  const write = (name: string): void => {
    const variable = boundIdOf(read.boundVariables as Record<string, unknown>, name);
    const [prop, to] = PLAIN[name] ?? [DIMENSION[name], (value: unknown) => value];
    if (variable) batch.add('variable.bind', { ids: [ref], field: prop, variable });
    else batch.add('node.set', { ids: [ref], props: { [prop]: to(read[name]) } });
  };
  for (const [size, axis] of Object.entries(AXES)) {
    const sizing = only.has(axis) ? (layer.fields[axis] as { value: unknown }).value : read[axis];
    if (sizing === 'FIXED' && (kept.includes(size) || kept.includes(axis))) write(size);
    if (kept.includes(axis)) write(axis);
  }
  const wired = held.componentPropertyReferences?.visible !== undefined;
  if (layer.kind === 'INSTANCE')
    for (const name of kept)
      if ((name in PLAIN || name in DIMENSION) && !Object.entries(AXES).flat().includes(name) && !(name === 'visible' && wired))
        write(name);
  // FigCraft takes a list as it reports it, and its variables after.
  const { effects = [], grids = [], boundVariables = {} } = reportedBy(held);
  const lists = layer.kind === 'INSTANCE' ? kept.filter((name) => name === 'effects' || name === 'layoutGrids') : [];
  if (lists.length > 0) letGo(batch, build, ref, layer, undefined, new Set(lists));
  for (const name of lists) {
    batch.add('node.set', { ids: [ref], props: name === 'effects' ? { effects } : { grids } });
    for (const [field, variable] of Object.entries(boundVariables))
      if (field.startsWith(`${name}/`)) batch.add('variable.bind', { ids: [ref], field, variable });
  }
  for (const name of ['x', 'y']) if (kept.includes(name)) write(name);
}

export function figcraftWriter(to: Target) {
  const target: Target = {
    ...to,
    batch: async (label, commands) => {
      try {
        return await to.batch(label, commands);
      } catch (error) {
        throw withPins(error, commands);
      }
    },
  };

  /** Whether this FigCraft takes a slot's limits, as 0.21.0 does: one that refused them is not asked again in the run. */
  let limits = true;
  /**
   * The settings of a set's slots, all five of each, so one the file dropped goes back to FigCraft's default. In a batch
   * of their own, since a FigCraft that does not take them refuses the whole batch (measured 24 December 2026, 0.20.0),
   * and the record then holds them alone.
   */
  const limitSlots = async (set: number, spec: SetSpec): Promise<void> => {
    if (!limits) return;
    const batch = new Batch();
    for (const property of spec.properties) {
      if (property.type !== 'SLOT') continue;
      const { minChildren = 0, maxChildren = 0, ...flags } = property.slotSettings ?? {};
      const given: Record<string, number | boolean> = { minChildren, maxChildren, ...flags };
      const settings = Object.entries(SLOT_LIMITS).map(([name, limit]) => [limit, given[name] ?? false]);
      batch.add('component.editProperty', { id: set, name: property.name, ...Object.fromEntries(settings) });
    }
    slotRecord(batch, set, spec, true);
    try {
      await target.batch(`Limit the slots of ${spec.name}`, batch.commands);
    } catch (error) {
      if (!/unknown parameters? .*`minItems`/.test((error as Error).message)) throw error;
      limits = false;
    }
  };

  /** A component set that does not exist yet: every member, combined, named, given its properties and wired, in one batch. */
  async function createSet(step: Extract<Step, { kind: 'CREATE_SET' }>, resolved: Resolved): Promise<Applied> {
    const build = buildOf(resolved, step.component);
    const batch = new Batch();
    pageSelect(batch, resolved.page);
    const made: Array<{ ref: Ref; layer: Layer; is?: Identity }> = [];
    const members = step.members.map((member) => memberCommands(batch, build, member, made));
    const set = batch.add('component.combineVariants', { ids: members });
    // Combining names a member without `=` "Property 1=Default" (measured), so each takes its name again.
    step.members.forEach((member, at) => {
      batch.add('node.set', { ids: [members[at]], props: { name: member.name } });
    });
    batch.add('node.set', {
      ids: [set],
      props: {
        name: step.component.name,
        ...(step.component.description !== undefined ? { description: step.component.description } : {}),
      },
    });
    for (const property of step.component.properties) propertyCommands(batch, build, set, property);
    wireCommands(batch, build);
    slotRecord(batch, set, step.component);
    const results = await target.batch(`Build ${step.component.name}`, batch.commands);
    const setId = idOf(results, set);

    const scene = await target.scene();
    const setNode = scene.byId(String(setId)) as unknown as ComponentSetNode;
    updateStamp(setNode, { is: { component: step.component.name } });
    placeMembers(setNode, step.members, step.component);
    stampSet(setNode, step.component);
    await stampAll(
      target,
      scene,
      made.map(({ ref, layer, is }) => ({ id: idOf(results, ref), layer, is: is ?? {} })),
      'Toghen stamps',
    );
    if (step.component.properties.some((property) => property.type === 'SLOT' && property.slotSettings))
      await limitSlots(setId, step.component);
    return {
      setId: String(setId),
      created: step.members.map((member) => member.name),
      warnings: plannedValueLines(step.component.name, resolved, [step]),
    };
  }

  /** An artboard that does not exist yet: its frame and its layers, in one batch. */
  async function createArtboard(step: Extract<Step, { kind: 'CREATE_ARTBOARD' }>, resolved: Resolved): Promise<AppliedArtboard> {
    const build = buildOf(resolved, { name: step.member.name, properties: [] });
    const batch = new Batch();
    pageSelect(batch, resolved.page);
    const made: Array<{ ref: Ref; layer: Layer; is?: Identity }> = [];
    const frame = batch.add('frame.create', { name: step.member.tree.name ?? step.member.tree.address });
    made.push({ ref: frame, layer: step.member.tree, is: { artboard: step.member.name } });
    fieldCommands(batch, build, frame, step.member.tree, true);
    for (const child of step.member.tree.children) createCommands(batch, build, child, frame, made);
    placeAgain(batch, build, step.member.tree, made);
    const results = await target.batch(`Build ${step.member.name}`, batch.commands);
    const wrote = made.map(({ ref, layer, is }) => ({ id: idOf(results, ref), layer, is: is ?? {} }));
    // Then what fills the new instances' slots, in their slot layers, now that those have ids.
    const filled: Array<{ ref: Ref; layer: Layer }> = [];
    if (build.later.length > 0) {
      const scene = await target.scene();
      const fill = new Batch();
      pageSelect(fill, resolved.page);
      for (const { instance, layer } of build.later.splice(0)) {
        const slot = slotNodesOf(scene.byId(String(idOf(results, instance)))!).find((candidate) => candidate.name === layer.slot);
        if (!slot) throw new Error(`"${step.member.name}": the instance has no slot "${layer.slot}" for "${layer.address}"`);
        createCommands(fill, build, layer, Number(slot.id), filled);
      }
      const placed = await target.batch(`Fill the slots of ${step.member.name}`, fill.commands);
      wrote.push(...filled.map(({ ref, layer }) => ({ id: idOf(placed, ref), layer, is: {} })));
    }
    await stampAll(target, await target.scene(), wrote, 'Toghen stamps');
    return {
      frameId: String(idOf(results, frame)),
      created: [...made, ...filled].map(({ layer }) => layer.address),
      warnings: plannedValueLines(step.member.name, resolved, [step]),
    };
  }

  /**
   * The steps on a set or an artboard that exists, one batch each, in the plan's order. `artboard` is the frame of an
   * artboard; a set's members are found by their ids.
   */
  async function updateSteps(rootId: string, steps: Step[], desired: Desired, resolved: Resolved, artboard: boolean): Promise<Updated> {
    const spec = desired.component;
    // Said as a dry run says it: the values written where a token does not bind.
    const result: Updated = { created: [], updated: [], deleted: [], warnings: plannedValueLines(spec.name, resolved, steps) };
    const build = buildOf(resolved, spec);
    const wrote: Wrote[] = [];
    let scene = await target.scene();
    const root = scene.byId(rootId);
    if (!root) throw new Error(`${artboard ? 'the artboard' : 'the component set'} ${rootId} is no longer in the file`);
    // What a delete or a replace took with it: a later delete of a layer in there finds nothing, and is done already,
    // as the plugin's writer takes it (`applyArtboardUpdate`).
    const gone = new Set<string>();
    const goes = (id: string): void => {
      for (const inside of idsIn(Number(id))) gone.add(String(inside));
    };
    const page = (() => {
      let up: BaseNode | null = root;
      while (up && up.type !== 'PAGE') up = up.parent;
      return up as PageNode;
    })();
    // Each of Toghen's layers by address, per member (one for an artboard), as the snapshot read them.
    const indexes = new Map<string, Map<string, number>>();
    const layersOf = async (memberId: string): Promise<Map<string, number>> => {
      let layers = indexes.get(memberId);
      if (!layers) {
        layers = new Map();
        for (const { node, address, copyOf } of await stampedTree(scene.byId(memberId) as unknown as ComponentNode, artboard)) {
          if (address === undefined || copyOf) continue;
          layers.set(address, Number(node.id));
          // In an artboard, a layer that fills a slot names the instance's slot as its parent.
          if (artboard && node.type === 'INSTANCE')
            for (const slot of slotNodesOf(node)) layers.set(slotKey(address, slot.name), Number(slot.id));
        }
        indexes.set(memberId, layers);
      }
      return layers;
    };
    const layerAt = (member: string, address: string): Layer | undefined => {
      const find = (layer: Layer): Layer | undefined => (layer.address === address ? layer : layer.children.map(find).find(Boolean));
      const found = desired.members.find((candidate) => candidate.name === member);
      return found && find(found.tree);
    };
    // Each batch shows the page first, where a new node is made; a step's refs count it.
    const send = async (label: string, batch: Batch): Promise<unknown[]> =>
      batch.commands.length === 1 ? [] : target.batch(label, batch.commands);
    const stripAll = (ids: readonly string[] = []): void => {
      for (const id of ids) {
        const copy = scene.byId(id);
        if (copy) strip(copy);
      }
    };
    // Each parent's children as the run's steps have left them, since the scene is read before them.
    const orders = new Map<number, number[]>();
    const childrenOf = (parent: number): number[] => {
      const node = scene.byId(String(parent)) as unknown as { children?: SceneNode[] } | undefined;
      return orders.get(parent) ?? (node?.children ?? []).map((child) => Number(child.id));
    };
    const orderOf = (parent: number): number[] => {
      const order = childrenOf(parent);
      orders.set(parent, order);
      return order;
    };
    /** A layer and what is inside it now: one a step moved out is not. */
    const idsIn = (id: number): number[] => [id, ...childrenOf(id).flatMap(idsIn)];
    const takeOut = (id: number): void => {
      const parent = scene.byId(String(id))?.parent;
      if (parent) orderOf(Number(parent.id));
      for (const order of orders.values()) if (order.includes(id)) order.splice(order.indexOf(id), 1);
    };
    /**
     * Where a layer goes among its parent's children: after the layer before it in the file, or first. FigCraft counts
     * the place without the layer itself (measured 23 December 2026, 0.20.0 and 0.21.0), so one that moves is taken out first.
     */
    const indexFor = (parent: number, after: number | undefined, named: boolean): number => {
      const order = orderOf(parent);
      const at = after !== undefined ? order.indexOf(after) : -1;
      return at >= 0 ? at + 1 : named ? order.length : 0;
    };

    /**
     * Layers that exist go under another parent, each with the place and the turn it had in the old one. FigCraft keeps
     * those it has on the canvas instead (measured 23 December 2026, 0.20.0 and 0.21.0).
     */
    const reparent = (batch: Batch, ids: number[], parent: Ref, index?: number): void => {
      batch.add('node.reparent', { ids, parent, ...(index === undefined ? {} : { index }) });
      for (const id of ids) {
        const { x, y, rotation } = scene.byId(String(id)) as FrameNode;
        batch.add('node.set', { ids: [id], props: { rotation, x, y } });
      }
    };

    /** Whether a step frees a place in a slot of an instance, which may hold no more than it does: a layer nothing is taken out of. */
    const frees = (step: Step): boolean => {
      if (step.kind !== 'DELETE_LAYER' || scene.byId(step.nodeId)?.parent?.type !== 'SLOT') return false;
      const inside = new Set(idsIn(Number(step.nodeId)).map(String));
      return !steps.some(
        (other) =>
          (other.kind === 'MOVE_LAYER' && inside.has(other.nodeId)) || (other.kind === 'REPLACE_LAYER' && inside.has(other.nodeId)),
      );
    };
    const plan = artboard ? [...steps.filter(frees), ...steps.filter((step) => !frees(step))] : [...steps];
    /**
     * After an instance on an artboard took another component or variant: its slots are found again, and what filled one
     * it no longer has went with it. The layers the file still wants are made again where the file has them, in place of
     * what was left to do to them. Read again only where the instance holds something or is to.
     */
    const refill = async (step: Extract<Step, { kind: 'PATCH_LAYER' | 'SWAP_COMPONENT' }>, address: string): Promise<void> => {
      const instance = scene.byId(step.nodeId);
      const layer = layerAt(step.member, address);
      if (!instance || !layer || (layer.children.length === 0 && !slotNodesOf(instance).some((slot) => slot.children.length > 0))) return;
      const layers = await layersOf(step.memberId);
      const held = idsIn(Number(instance.id)).map(String);
      scene = await target.scene();
      const went = new Set(held.filter((id) => !scene.byId(id)));
      const lost = [...layers].filter(([, id]) => went.has(String(id))).map(([key]) => key);
      for (const id of went) gone.add(id);
      for (const key of lost) layers.delete(key);
      for (const slot of slotNodesOf(scene.byId(step.nodeId)!)) layers.set(slotKey(address, slot.name), Number(slot.id));
      const { member, memberId } = step;
      const tree = desired.members.find((candidate) => candidate.name === member)!.tree;
      const again = placed(tree)
        .filter((entry) => lost.includes(entry.layer.address))
        .map((entry): Step => ({ kind: 'CREATE_LAYER', member, memberId, ...entry, layer: bare(entry.layer) }));
      const left = plan.splice(plan.indexOf(step) + 1);
      plan.push(...again, ...left.filter((next) => next.kind === 'DELETE_LAYER' || !('nodeId' in next && went.has(next.nodeId))));
    };

    // The slots whose property the set holds, as the steps leave them.
    const held = new Set(
      artboard
        ? []
        : Object.entries((root as unknown as ComponentSetNode).componentPropertyDefinitions)
            .filter(([, { type }]) => type === 'SLOT')
            .map(([name]) => name),
    );
    // A slot's limits are written where a step changes them, or makes a slot or a member; and once into a set that an
    // earlier Toghen built, or an earlier FigCraft held, whose record alone has them.
    const slotted = spec.properties.flatMap((property) => (property.type === 'SLOT' && property.slotSettings ? [property.name] : []));
    const limitsMissing =
      !artboard &&
      (steps.some((step) => step.kind === 'EDIT_PROPERTY' && step.changes.includes('slotSettings')) ||
        (slotted.length > 0 &&
          (steps.some(
            (step) =>
              step.kind === 'CREATE_MEMBER' ||
              (step.kind === 'EDIT_PROPERTY' && step.property.type === 'SLOT') ||
              ((step.kind === 'CREATE_LAYER' || step.kind === 'REPLACE_LAYER') && step.layer.kind === 'SLOT'),
          ) ||
            slotted.some((name) => !isNative((root as unknown as ComponentSetNode).componentPropertyDefinitions[name])))));
    let createdMembers = false;
    const foreign = artboard ? [] : foreignIn(root as unknown as ComponentSetNode);
    const write = async (step: Step): Promise<void> => {
      const batch = new Batch();
      pageSelect(batch, page);
      switch (step.kind) {
        case 'ADD_PROPERTY':
          propertyCommands(batch, build, Number(rootId), step.property);
          await send(`Add property ${step.property.name}`, batch);
          break;
        case 'EDIT_PROPERTY': {
          const property = step.property;
          const edit: Record<string, unknown> = {};
          if (step.changes.includes('defaultValue') && property.type in PROPERTY_TYPE) {
            edit.default =
              property.type === 'INSTANCE_SWAP'
                ? Number(resolved.component(property.default).id)
                : (property as { default: string | boolean }).default;
          }
          if (step.changes.includes('preferredValues')) edit.preferred = preferredIds(resolved, property);
          // The layers that follow it change at once: a text grows from the side it is aligned to, and gets its place back; an
          // instance that takes the new component loses the variables of its own layout grids. One that shows another variant
          // than the last default's would take the new default's, or in a set of several members keep the last component
          // (measured 24 December 2026, 0.20.0 and 0.21.0), so it is given its variant off the property.
          const after: Array<[command: string, params: Record<string, unknown>]> = [];
          const then = (command: string, params: Record<string, unknown>): void => void after.push([command, params]);
          // Nor does it change an instance of the set, on any page: each of Toghen's that shows the last default takes the new one.
          if (edit.default !== undefined) {
            const were = (root as unknown as ComponentSetNode).componentPropertyDefinitions;
            const defaultValue = typeof edit.default === 'number' ? String(edit.default) : (edit.default as string | boolean);
            const now = { [property.name]: { ...were[property.name], defaultValue } };
            for (const instance of scene.pages.flatMap((page) =>
              (page as unknown as PageNode).findAllWithCriteria({ types: ['INSTANCE'] }),
            )) {
              const stamp = stampOn(instance);
              if (!stamp || !isOwn(instance, stamp) || (await instance.getMainComponentAsync())?.parent?.id !== rootId) continue;
              const given = Object.keys(stamp.receipt ?? {}).flatMap((field) =>
                field.startsWith('set ') ? [field.slice('set '.length)] : [],
              );
              freshDefaults(then, Number(instance.id), staleDefaults(instance, were, now, given), now);
            }
          }
          if (edit.default !== undefined && property.type !== 'BOOLEAN')
            for (const child of (root as unknown as ComponentSetNode).children) {
              const last = scene.byId(String(reportedBy(child).componentPropertyDefinitions?.[property.name]?.default));
              for (const [address, id] of await layersOf(child.id)) {
                const node = scene.byId(String(id))!;
                const { propertyReferences, boundVariables = {}, x, y } = reportedBy(node);
                if (propertyReferences?.characters === property.name) after.push(['node.set', { ids: [id], props: { x, y } }]);
                if (propertyReferences?.mainComponent !== property.name || property.type !== 'INSTANCE_SWAP') continue;
                const to = layerAt(stampOn(child)?.is.member ?? '', address);
                const next = resolved.component(property.default);
                const from = (await (node as InstanceNode).getMainComponentAsync()) ?? undefined;
                const kin = [last, next].some((other) => other?.parent?.type === 'COMPONENT_SET' && other.parent.id === from?.parent?.id);
                // It takes the new component natively, and keeps the last one's defaults as any swap does.
                if (to && (kin || from?.id === last?.id || (root as unknown as ComponentSetNode).children.length === 1))
                  freshDefaults(
                    then,
                    id,
                    staleDefaults(node as InstanceNode, definitionsOf(from), definitionsOf(next), givenOn(to)),
                    definitionsOf(next),
                  );
                if (to && from && from.id !== last?.id && kin) {
                  const component = Number((await variantFor(next, node as InstanceNode, to, [])).id);
                  batch.add('component.bindProperty', { layer: id, property: null, field: 'mainComponent' });
                  batch.add('instance.swap', { ids: [id], component });
                  after.push(['component.bindProperty', { layer: id, property: property.name, field: 'mainComponent' }]);
                }
                if (!to?.fields.layoutGrids) continue;
                for (const [field, variable] of Object.entries(boundVariables))
                  if (field.startsWith('layoutGrids/')) after.push(['variable.bind', { ids: [id], field, variable }]);
              }
            }
          if (Object.keys(edit).length > 0) batch.add('component.editProperty', { id: Number(rootId), name: property.name, ...edit });
          if (property.type === 'SLOT' && (step.changes.includes('description') || step.changes.includes('slotSettings')))
            slotRecord(batch, Number(rootId), spec);
          for (const [command, params] of after) batch.add(command, params);
          await send(`Edit property ${property.name}`, batch);
          break;
        }
        case 'DELETE_PROPERTY':
          batch.add('component.deleteProperty', { id: Number(rootId), name: step.name });
          await send(`Delete property ${step.name}`, batch);
          held.delete(step.name);
          break;
        case 'RENAME_AXIS': {
          batch.add('component.editProperty', { id: Number(rootId), name: step.from, newName: step.to });
          await send(`Rename axis ${step.from}`, batch);
          for (const child of (root as unknown as ComponentSetNode).children) {
            const stamped = child.type === 'COMPONENT' ? stampOn(child)?.is.member : undefined;
            const renamed = stamped === undefined ? undefined : renameAxis(stamped, step.from, step.to);
            if (renamed !== undefined) updateStamp(child, { is: { member: renamed } });
          }
          break;
        }
        case 'CREATE_MEMBER': {
          // Every new member at the first of these steps, appended together, then wired: the set's properties are its own.
          if (createdMembers) break;
          createdMembers = true;
          const made: Array<{ ref: Ref; layer: Layer; is?: Identity }> = [];
          // A member that joins a set in FigCraft 0.10.0 gets none of its properties, and a layer of it cannot be wired
          // then; one that holds them already keeps them (measured 23 October 2026). So each new member is given the
          // set's properties and wired while it stands alone, then joins after the members there, away from the set's
          // top-left corner, whose member FigCraft takes for the set's default.
          const refs = steps
            .filter((s): s is Extract<Step, { kind: 'CREATE_MEMBER' }> => s.kind === 'CREATE_MEMBER')
            .map(({ member }) => {
              const ref = memberCommands(batch, build, member, made);
              for (const property of spec.properties) propertyCommands(batch, build, ref, property);
              return ref;
            });
          wireCommands(batch, build);
          batch.add('node.set', { ids: refs, props: { x: AWAY, y: AWAY } });
          batch.add('node.reparent', {
            ids: refs,
            parent: Number(rootId),
            index: ((root as unknown as { children?: unknown[] }).children ?? []).length,
          });
          const results = await send(`Add members to ${spec.name}`, batch);
          wrote.push(...made.map(({ ref, layer, is }) => ({ id: idOf(results, ref), layer, is: is ?? {} })));
          for (const { is } of made) if (is?.member !== undefined) result.created.push(is.member);
          break;
        }
        case 'DELETE_MEMBER':
          batch.add('edit.delete', { ids: [Number(step.memberId)] });
          await send(`Delete ${step.name}`, batch);
          stripAll(step.strip);
          result.deleted.push(step.name);
          break;
        case 'CREATE_LAYER':
        case 'REPLACE_LAYER': {
          const layers = await layersOf(step.memberId);
          const parent = layers.get(step.parent);
          if (parent === undefined)
            throw new Error(`"${step.member}": the parent "${keyName(step.parent)}" of "${step.layer.address}" does not exist`);
          const made: Array<{ ref: Ref; layer: Layer }> = [];
          // What was inside the old layer comes along where the new kind holds it; else what the file still wants of it
          // waits beside the new layer, unless a step has moved it out already.
          const old = step.kind === 'REPLACE_LAYER' ? scene.byId(step.nodeId) : undefined;
          const holds = old !== undefined && keepsChildren(step.layer, old);
          let stays: number[] = [];
          if (step.kind === 'REPLACE_LAYER') {
            const inside = new Set(idsIn(Number(step.nodeId)));
            stays = holds ? [...childrenOf(Number(step.nodeId))] : (step.rescue ?? []).map(Number).filter((id) => inside.has(id));
          }
          const deleteOld = (): void => {
            if (step.kind !== 'REPLACE_LAYER') return;
            batch.add('edit.delete', { ids: [Number(step.nodeId)] });
            goes(step.nodeId);
          };
          // A slot of an instance may hold no more than it does: the old layer goes first, with nothing of it to keep.
          const first = artboard && stays.length === 0 && old?.parent?.type === 'SLOT';
          if (first) {
            deleteOld();
            takeOut(Number(old!.id));
          }
          const ref = createCommands(batch, build, step.layer, parent, made);
          if (step.layer.kind === 'SLOT' && !artboard) slotRecord(batch, Number(rootId), spec);
          const index = indexFor(parent, step.after !== undefined ? layers.get(step.after) : undefined, step.after !== undefined);
          batch.add('node.reorder', { id: ref, index });
          if (stays.length > 0) reparent(batch, stays, holds ? ref : parent);
          for (const id of stays) takeOut(id);
          if (!first) deleteOld();
          slotsMade(batch, build, held);
          wireCommands(batch, build);
          const results = await send(`${step.kind === 'CREATE_LAYER' ? 'Add' : 'Replace'} ${step.layer.address}`, batch);
          if (step.kind === 'REPLACE_LAYER') stripAll(step.strip);
          for (const { ref: made_, layer } of made) {
            wrote.push({ id: idOf(results, made_), layer, is: {} });
            layers.set(layer.address, idOf(results, made_));
          }
          orderOf(parent).splice(index, 0, idOf(results, ref));
          if (step.kind === 'REPLACE_LAYER') {
            takeOut(Number(step.nodeId));
            if (holds) orders.set(idOf(results, ref), stays);
            else orderOf(parent).push(...stays);
          }
          // What fills a new instance's slot comes in steps of its own, with the slot as their parent, which has an id
          // only once the instance is made: the plugin's run registers it the same way (`registerSlots`).
          const instances = made.filter(({ layer }) => layer.kind === 'INSTANCE');
          if (artboard && instances.length > 0) {
            scene = await target.scene();
            for (const { ref: made_, layer } of instances)
              for (const slot of slotNodesOf(scene.byId(String(idOf(results, made_)))!))
                layers.set(slotKey(layer.address, slot.name), Number(slot.id));
          }
          if (artboard) result.created.push(step.layer.address);
          else if (!result.updated.includes(step.member)) result.updated.push(step.member);
          break;
        }
        case 'MOVE_LAYER': {
          const layers = await layersOf(step.memberId);
          const parent = layers.get(step.parent);
          if (parent === undefined) throw new Error(`"${step.member}": cannot move "${step.address}"`);
          takeOut(Number(step.nodeId));
          const index = indexFor(parent, step.after !== undefined ? layers.get(step.after) : undefined, step.after !== undefined);
          reparent(batch, [Number(step.nodeId)], parent, index);
          orderOf(parent).splice(index, 0, Number(step.nodeId));
          await send(`Move ${step.address}`, batch);
          if (!artboard && !result.updated.includes(step.member)) result.updated.push(step.member);
          break;
        }
        case 'PATCH_LAYER':
        case 'SWAP_COMPONENT': {
          const layer = step.kind === 'PATCH_LAYER' ? step.layer : layerAt(step.member, step.address);
          if (!layer)
            throw new Error(
              `"${step.member}": the layer "${step.kind === 'PATCH_LAYER' ? step.layer.address : step.address}" is no longer in the file`,
            );
          const isRoot = step.nodeId === step.memberId;
          const setsProperty =
            step.kind === 'PATCH_LAYER' && layer.kind === 'INSTANCE' && step.fields.some((field) => field.startsWith('set '));
          const held = scene.byId(step.nodeId)!;
          const kept = step.kept ?? [];
          const fields =
            step.kind === 'PATCH_LAYER'
              ? step.fields
              : ['component', ...Object.keys((layer.fields.set as SetField | undefined) ?? {}).map((name) => `set ${name}`)];
          const only = figcraftResets(layer, withResets(layer, fields, kept), kept);
          const id = Number(step.nodeId);
          unwire(batch, id, layer, reportedBy(held), only);
          // One that takes its component from a property shows the property's default, and `component.editProperty` moves none
          // whose component is gone (measured 24 December 2026, 0.20.0 and 0.21.0).
          if (only.has('component')) {
            const instance = held as InstanceNode;
            const variant = await variantFor(componentOf(build, layer), instance, layer, [...only]);
            const main = await instance.getMainComponentAsync();
            if (step.kind === 'SWAP_COMPONENT' || main?.id !== variant.id) {
              batch.add('instance.swap', { ids: [id], component: Number(variant.id) });
              const definitions = definitionsOf(variant);
              const stale = staleDefaults(instance, definitionsOf(main), definitions, givenOn(layer));
              freshDefaults((command, params) => batch.add(command, params), id, stale, definitions);
            }
          }
          // Its properties, then its fields: those a variant switch may undo are among them (`withResets`).
          instanceCommands(batch, build, id, layer, only, reportedBy(held));
          letGo(batch, build, id, layer, reportedBy(held), only);
          fieldCommands(batch, build, id, layer, isRoot, only, held, kept);
          if (kept.length > 0) giveBack(batch, build, id, layer, only, held, kept);
          // A layer a person renamed is found by its stamp, and gets the file's name back.
          batch.add('node.set', { ids: [id], props: { name: isRoot && !artboard ? step.member : (layer.name ?? layer.address) } });
          wireCommands(batch, build);
          await send(`${step.kind === 'PATCH_LAYER' ? 'Update' : 'Swap'} ${layer.address}`, batch);
          if (artboard && (step.kind === 'SWAP_COMPONENT' || setsProperty)) await refill(step, layer.address);
          wrote.push({ id, layer, fields: [...only, ...(step.kind === 'PATCH_LAYER' ? (step.restamp ?? []) : [])] });
          const name = artboard ? layer.address : step.member;
          if (!result.updated.includes(name)) result.updated.push(name);
          break;
        }
        case 'DELETE_LAYER':
          if (!gone.has(step.nodeId)) {
            goes(step.nodeId);
            batch.add('edit.delete', { ids: [Number(step.nodeId)] });
            await send(`Delete ${step.address}`, batch);
          }
          stripAll(step.strip);
          if (artboard) result.deleted.push(step.address);
          else if (!result.updated.includes(step.member)) result.updated.push(step.member);
          break;
        default:
          break;
      }
    };

    // Last: the layout, the set's receipt and every layer's, from what FigCraft reports once every write is in, or once one has failed.
    const stamp = async (done: boolean): Promise<void> => {
      await target.flush('Toghen stamps');
      scene = await target.scene();
      const now = scene.byId(rootId);
      if (!artboard && now) {
        const set = now as unknown as ComponentSetNode;
        if (done && steps.some((step) => step.kind === 'RELAYOUT'))
          placeMembers(set, desired.members as Member[], spec, new Set((await membersOf(set)).copies.map(({ copy }) => copy)));
        stampSet(set, spec, foreign);
      }
      await stampAll(target, scene, wrote, 'Toghen stamps');
    };
    await orStampWhatItWrote(
      async () => {
        for (const step of plan) await write(step);
        if (limitsMissing) await limitSlots(Number(rootId), spec);
        // The file's description, over whatever the set has: one FigCraft does not report (0.20.0) is written each run.
        if (artboard || spec.description === undefined || (root as unknown as ComponentSetNode).description === spec.description) return;
        const batch = new Batch();
        pageSelect(batch, page);
        batch.add('node.set', { ids: [Number(rootId)], props: { description: spec.description } });
        await send(`Describe ${spec.name}`, batch);
      },
      () => stamp(false),
    );
    await stamp(true);
    return result;
  }

  return {
    bindsAlpha: true,
    createSet,
    createArtboard,
    update: (setId: string, steps: Step[], desired: Desired, resolved: Resolved) => updateSteps(setId, steps, desired, resolved, false),
    updateArtboard: (frameId: string, steps: Step[], desired: Desired, resolved: Resolved) =>
      updateSteps(frameId, steps, desired, resolved, true),
    refuses,
  };
}

export type FigcraftWriter = ReturnType<typeof figcraftWriter>;
