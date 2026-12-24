/**
 * FigCraft's control socket, as the FigCraft target meets it: newline-delimited JSON on a loopback port, the commands
 * the target sends, and nothing more. Each open tab is a file of variable collections, variables and styles, and the
 * commands act on the active tab, as FigCraft's do. Pages hold layer data and layers. A `command.batch` resolves
 * `{"$step": n}` and is undone whole when a step fails. Layers are kept in `node.get`'s shapes, with what was measured
 * against FigCraft 0.9.0 (plan, *Components in FigCraft*): a node id is never given again, an instance is made with a
 * copy of its main's layer data, and an edit of a bound field lets its variable go. A layer lists its wiring, a frame the
 * modes it pins, as FigCraft does from 0.19.0. The shapes are the ones FigCraft 0.7.0 answered with, measured (decisions.md, *A FigCraft target*), and
 * `style.list` the one 0.9.0 answers with (`listedStyle`). As 0.18.1 does, it refuses a parameter a command does not take
 * (`PARAMETERS`), and lists each open file with an id, and with its path only to a call that names no agent. As 0.19.0
 * does, it writes a token for its port and asks a connection's first request for it.
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { libraryCommand, type LibraryFile } from './fakeLibraries.js';

/** The folder of the token files, named to both sides, so that no test looks in the person's own. */
const controlFolder = mkdtempSync(join(tmpdir(), 'toghen-control-'));
process.env.FIGCRAFT_CONTROL_DIR = controlFolder;
delete process.env.FIGCRAFT_CONTROL_TOKEN;
process.on('exit', () => rmSync(controlFolder, { recursive: true, force: true }));

/** How long a connection may stay silent before its first request, in milliseconds (`control_server.rs`, 0.21.0). */
const TOKEN_WAIT = 5000;

interface File {
  /** The open file's id, as `doc.list` gives it: a file opened again is given another. */
  id?: number;
  name: string;
  path: string | null;
  collections: Array<{ id: string; name: string; modes: Array<{ id: string; name: string }> }>;
  variables: Array<Record<string, any>>;
  styles: Array<Record<string, any>>;
  pages: Array<{ id: number; name: string; current: boolean; divider?: true; pluginData?: Record<string, string>; children?: Layer[] }>;
  /** The next layer id: never given again, as FigCraft's are not (measured). */
  nextNode?: number;
  published?: LibraryFile['published'];
  libraries?: LibraryFile['libraries'];
  /** Copies of library components: on no page, found by id (`fakeLibraries.ts`). */
  copies?: Layer[];
}

/** A layer as `node.get` answers it, plus what FigCraft keeps but does not report (`hidden`). */
export type Layer = Record<string, any> & {
  id: number;
  type: string;
  name: string;
  children?: Layer[];
  hidden?: { slot?: string };
};

/** What it lists only away from its default (measured 23 December 2026, 0.20.0 and 0.21.0): `none` for a cap, no limit and 0 for a text's. */
const DEFAULTED = ['startCap', 'endCap', 'maxLines', 'paragraphSpacing', 'paragraphIndent'];
/** The words these take; any other fails the run (measured 23 December 2026, 0.20.0 and 0.21.0). */
const WORDS: Record<string, string[]> = {
  textAlignVertical: ['top', 'middle', 'bottom'],
  textCase: ['original', 'upper', 'lower', 'title', 'smallCaps'],
};
const LAYOUT_KEYS = ['contentAlign', 'gridColumns', 'gridRows'];
const CELL_KEYS: Record<string, string> = {
  gridRow: 'row',
  gridColumn: 'column',
  gridRowSpan: 'rowSpan',
  gridColumnSpan: 'columnSpan',
  gridAlignH: 'alignH',
  gridAlignV: 'alignV',
};

export interface FakeFigcraft {
  port: number;
  /** The file that holds the token of this launch, as FigCraft writes it. */
  tokenFile: string;
  tabs: File[];
  active: number;
  /** Each batch's label, in order: one undo step each. */
  labels: string[];
  /** The ids each `node.get` asked for, in order: what the run read. */
  gets: number[];
  /** How often the whole list of variables was asked for. */
  lists: number;
  /** A command the fake refuses, for a test of a run that fails partway. */
  refuse?: string;
  /** Answers as 0.20.0 does, which does not report a set's description, takes no limits for a slot and has no easing variables; else as 0.21.0. */
  old?: true;
  /** Called after every request, for a test that moves tabs between them. */
  afterRequest?: () => void;
  /** The files saved, by path, as `file.save` wrote them and `file.open` reads them. */
  disk: Map<string, unknown>;
  close(): Promise<void>;
}

const file = (name: string, path: string | null = null): File => ({
  name,
  path,
  collections: [],
  variables: [],
  styles: [],
  pages: [{ id: 1, name: 'Page 1', current: true }],
});

/**
 * The parameters each command takes, as figcraft-cli 0.18.1's `commands --json` lists them; `id` and `ids` are taken by
 * every command. Any other is refused, naming it, as FigCraft refuses it: never ignored.
 */
const PARAMETERS: Record<string, string[]> = {
  'doc.list': [],
  'doc.switch': ['index'],
  'file.new': ['name'],
  'file.rename': ['name'],
  'file.open': ['path', 'data', 'name', 'variables', 'reload'],
  'file.save': ['path', 'overwrite'],
  'file.close': ['index', 'force'],
  'command.batch': ['label', 'onError', 'commands'],
  'text.fonts': ['family', 'style', 'features', 'axes'],
  'variable.list': [],
  'style.list': ['type'],
  'variable.createCollection': ['name', 'modes'],
  'variable.addMode': ['collection', 'name', 'from'],
  'variable.removeMode': ['collection', 'mode'],
  'variable.create': ['collection', 'name', 'type', 'value', 'values', 'description'],
  'variable.set': ['variable', 'mode', 'value'],
  'variable.update': ['variable', 'name', 'description', 'scopes', 'hiddenFromPublishing', 'codeSyntax'],
  'variable.delete': ['variable'],
  'variable.bind': ['ids', 'field', 'variable'],
  'variable.setMode': ['ids', 'collection', 'mode'],
  'style.create': ['type', 'name', 'from', 'description', 'value'],
  'style.update': ['style', 'name', 'description', 'value', 'from'],
  'style.delete': ['style'],
  'style.bind': ['style', 'field', 'variable'],
  'style.apply': ['ids', 'style', 'target', 'start', 'end'],
  'page.list': [],
  'page.add': ['name'],
  'page.select': ['id', 'index'],
  'node.get': ['id', 'fields', 'outline'],
  'node.set': ['ids', 'props'],
  'node.create': [
    'type',
    'x',
    'y',
    'width',
    'height',
    'parent',
    'index',
    'name',
    'text',
    'characters',
    'path',
    'points',
    'closed',
    'props',
    'select',
  ],
  'node.reparent': ['ids', 'parent', 'index'],
  'node.reorder': ['id', 'index'],
  'frame.create': ['preset', 'x', 'y', 'width', 'height', 'parent', 'index', 'name', 'props', 'select'],
  'text.create': ['text', 'characters', 'x', 'y', 'parent', 'index', 'name', 'width', 'props', 'select'],
  'edit.delete': ['ids'],
  'instance.create': ['component', 'x', 'y', 'parent'],
  'instance.swap': ['ids', 'component'],
  'instance.setProperties': ['ids', 'properties'],
  'instance.slotInsert': ['id', 'slot', 'component', 'index', 'replace'],
  'component.create': ['ids'],
  'component.combineVariants': ['ids'],
  'component.addProperty': ['id', 'name', 'type', 'default', 'layer', 'preferred'],
  'component.editProperty': ['id', 'name', 'newName', 'default', 'value', 'newValue', 'index', 'preferred'],
  'component.deleteProperty': ['id', 'name'],
  'component.makeSlot': ['id', 'name', 'preferred'],
  'component.exposeInstance': ['id', 'exposed'],
  'component.bindProperty': ['layer', 'property', 'field'],
  'library.add': ['path'],
  'library.list': ['assets'],
  'library.updates': [],
  'library.acceptUpdates': ['ids'],
  'library.publish': ['description', 'include', 'exclude'],
  'library.import': ['library', 'component'],
  'library.importVariable': ['library', 'variable'],
  'library.applyStyle': ['library', 'style', 'ids', 'target'],
  'library.setVariableMode': ['library', 'collection', 'mode', 'ids'],
  'library.remove': ['id'],
  'library.publishToServer': ['server', 'key', 'description', 'include', 'exclude'],
  'library.swap': ['from', 'to'],
};

/** The id FigCraft gives a new object: the highest in use plus one, so the newest one's id is given again once it is deleted (measured). */
function nextId(taken: ReadonlyArray<Record<string, any>>, prefix: string): string {
  return `${prefix}${Math.max(0, ...taken.map((object) => Number(String(object.id).slice(prefix.length)))) + 1}`;
}

const KINDS = ['color', 'number', 'string', 'boolean'];
/** What a new variable holds: an easing is `easeOut` (measured 24 December 2026, 0.21.0, as are the shapes one takes). */
const DEFAULTS: Record<string, unknown> = { color: { r: 0, g: 0, b: 0, a: 1 }, number: 0, string: '', boolean: true, easing: 'easeOut' };

function held(value: unknown, type: string): { type: string; value: unknown } {
  if (value && typeof value === 'object' && 'alias' in value) return { type: 'alias', value: (value as { alias: string }).alias };
  return { type, value };
}

function resolveSteps(value: unknown, results: unknown[]): unknown {
  if (Array.isArray(value)) return value.map((item) => resolveSteps(item, results));
  if (value && typeof value === 'object') {
    if ('$step' in value) return (results[(value as { $step: number }).$step] as { id: unknown }).id;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveSteps(item, results)]));
  }
  return value;
}

/** A length as `style.list` gives one, from one `style.create` took: a number in pixels, `"N%"` or `"auto"`. */
function listedLength(value: unknown, otherwise: Record<string, unknown>): Record<string, unknown> {
  if (value === undefined) return otherwise;
  if (value === 'auto') return { unit: 'auto' };
  if (typeof value === 'string' && value.endsWith('%')) return { unit: 'percent', value: Number(value.slice(0, -1)) };
  return { unit: 'pixels', value };
}

const FONT_PAIR: Record<string, string> = { fontWeight: 'fontStyle', fontStyle: 'fontWeight' };

/** Where a bound field's value shows in `style.list`: a text style's key, or a path into its effects. */
const TEXT_KEYS: Record<string, string> = {
  fontFamily: 'font_family',
  fontStyle: 'font_style',
  fontSize: 'font_size',
  lineHeight: 'line_height',
  letterSpacing: 'letter_spacing',
};

/** FigCraft's own name for a weight (`weight_name`, 0.20.0), whatever the family lists: `SemiBold` reads `Semi Bold`. */
const FACE: Record<number, string> = { 400: 'Regular', 500: 'Medium', 600: 'Semi Bold', 700: 'Bold' };

/**
 * A style as FigCraft 0.9.0's `style.list` gives it (measured 22 October 2026): a text style's value under `style`,
 * in snake case with lengths as `{unit, value}`; effects with `show_behind`; gradient stops in float32. A bound field
 * lists its variable's value in the default mode, where FigCraft resolves it.
 */
export function listedStyle(stored: Record<string, any>, valueOf: (variable: string) => unknown): Record<string, unknown> {
  const { value, ...rest } = stored;
  const bound: Record<string, string> = stored.bound ?? {};
  if (stored.type === 'text') {
    const text: Record<string, unknown> = {
      case: value.case ?? 'original',
      decoration: value.decoration ?? 'none',
      fills: null,
      font_family: value.fontFamily,
      font_size: value.fontSize,
      font_style: value.fontStyle,
      letter_spacing: listedLength(value.letterSpacing, { unit: 'percent', value: 0 }),
      line_height: listedLength(value.lineHeight, { unit: 'auto' }),
      link: null,
    };
    for (const [field, variable] of Object.entries(bound)) {
      // A bound weight names the face itself, in one spelling for every family (0.20.0).
      if (field === 'fontWeight') text.font_style = FACE[valueOf(variable) as number];
      const key = TEXT_KEYS[field];
      if (key === 'line_height' || key === 'letter_spacing') text[key] = { unit: 'pixels', value: valueOf(variable) };
      else if (key) text[key] = valueOf(variable);
    }
    return { ...rest, style: text };
  }
  if (stored.type === 'effect') {
    const effects: Record<string, any>[] = (value as Record<string, any>[]).map((effect) => ({
      ...effect,
      show_behind: false,
      offset: [...effect.offset],
    }));
    for (const [field, variable] of Object.entries(bound)) {
      const [, index, part] = field.split('/');
      const effect = effects[Number(index)];
      if (part === 'offsetX') effect.offset[0] = valueOf(variable);
      else if (part === 'offsetY') effect.offset[1] = valueOf(variable);
      else effect[part] = valueOf(variable);
    }
    return { ...rest, effects };
  }
  const fround = (color: Record<string, number>) =>
    Object.fromEntries(Object.entries(color).map(([channel, n]) => [channel, Math.fround(n)]));
  return {
    ...rest,
    paints: (value as Record<string, any>[]).map((paint) => ({
      ...paint,
      stops: paint.stops.map((stop: Record<string, any>) => ({ ...stop, color: fround(stop.color) })),
      // The third handle FigCraft keeps: the ramp's start, plus the ramp turned a quarter.
      width: [paint.from[0] - (paint.to[1] - paint.from[1]), paint.from[1] + (paint.to[0] - paint.from[0])],
    })),
  };
}

/** Every layer of a file, depth first, with the list it is in. */
function* walk(list: Layer[]): Generator<{ node: Layer; list: Layer[] }> {
  for (const node of list) {
    yield { node, list };
    if (node.children) yield* walk(node.children);
  }
}

const allLayers = (f: File): Array<{ node: Layer; list: Layer[] }> => [
  ...f.pages.flatMap((page) => [...walk(page.children ?? [])]),
  ...walk(f.copies ?? []),
];

/** What FigCraft lists of a variable or a style: the fake's own bookkeeping (`hidden`) left out. */
const unhidden = <T extends Record<string, any>>(object: T): T => {
  const { hidden: _hidden, ...rest } = object;
  return rest as T;
};

function layer(f: File, id: number): Layer {
  const found = allLayers(f).find(({ node }) => node.id === id)?.node;
  if (!found) throw new Error(`no layer ${id}`);
  return found;
}

function parentOf(f: File, id: number): Layer[] {
  const found = allLayers(f).find(({ node }) => node.id === id);
  if (!found) throw new Error(`no layer ${id}`);
  return found.list;
}

const detach = (f: File, id: number): void => {
  const list = parentOf(f, id);
  list.splice(
    list.findIndex((node) => node.id === id),
    1,
  );
};

/** Wires a layer's field to a property, or takes it off with none; a layer wired to nothing lists no `propertyReferences` (measured 23 December 2026). */
function rewire(node: Layer, field: string, property: string | null): void {
  const { [field]: _was, ...rest } = node.propertyReferences ?? {};
  const wiring = property === null ? rest : { ...rest, [field]: property };
  if (Object.keys(wiring).length > 0) node.propertyReferences = wiring;
  else delete node.propertyReferences;
}

const newId = (f: File): number => {
  f.nextNode ??= Math.max(1, ...f.pages.map((page) => page.id), ...allLayers(f).map(({ node }) => node.id)) + 1;
  return f.nextNode++;
};

/** What `component.editProperty` takes of a slot's limits (0.21.0). */
const LIMITS = ['minItems', 'maxItems', 'preferredOnly', 'showEmpty', 'fillItems'];

/**
 * Refuses a layer that a slot of an instance does not hold, by the limits of its property (measured 24 December 2026,
 * 0.21.0): the slot of a main takes any, and one that is over its limit already keeps what it has.
 */
function admits(f: File, slot: Layer, coming: Layer[]): void {
  const holder = slot.slot === undefined ? undefined : ancestorsOf(f, slot.id).find((above) => above.type === 'INSTANCE');
  const property = holder && layer(f, holder.mainComponent).componentPropertyDefinitions?.[slot.slot!];
  const { maxItems, preferredOnly } = property?.settings ?? {};
  const arriving = coming.filter((node) => !(slot.children ?? []).includes(node));
  if (preferredOnly)
    for (const { type, name, mainComponent } of arriving) {
      const set = type === 'INSTANCE' ? ancestorsOf(f, mainComponent).at(-1)?.id : undefined;
      if (type !== 'INSTANCE' || ![mainComponent, set].some((id) => property.preferred.includes(id)))
        throw new Error(`"${name}" can't go into the slot "${slot.name}": it only takes instances of its preferred components`);
    }
  if (maxItems && arriving.length > 0 && (slot.children ?? []).length + arriving.length > maxItems)
    throw new Error(`the slot "${slot.name}" holds at most ${maxItems} layer${maxItems === 1 ? '' : 's'}`);
}

/** Puts a new layer in its parent, or on the page shown. */
function place(f: File, node: Layer, parent: number | undefined): void {
  if (parent === undefined) {
    const page = f.pages.find((candidate) => candidate.current) ?? f.pages[0];
    (page.children ??= []).push(node);
  } else {
    const into = layer(f, parent);
    admits(f, into, [node]);
    (into.children ??= []).push(node);
    // A slot of an instance that holds something is one of its overrides (measured 23 December 2026).
    if (into.slot !== undefined && ancestorsOf(f, into.id).some((above) => above.type === 'INSTANCE')) into.overrides = ['slot'];
  }
}

const membersOf = (f: File, id: number): Layer[] => {
  const node = layer(f, id);
  return node.type === 'COMPONENT_SET' ? (node.children ?? []).filter((child) => child.type === 'COMPONENT') : [node];
};

/**
 * An instance: a copy of its main with ids of its own, carrying the main's layer data, as FigCraft's does (measured). It
 * lists neither the wiring of its layers nor the modes its main pins (measured 23 December 2026).
 */
function instanceOf(f: File, main: Layer): Layer {
  const copy = (node: Layer): Layer => {
    const { id: _id, children, hidden: _hidden, componentPropertyDefinitions: _definitions, propertyReferences: _wiring, ...rest } = node;
    return { ...JSON.parse(JSON.stringify(rest)), id: newId(f), ...(children ? { children: children.map(copy) } : {}) };
  };
  const node = copy(main);
  delete node.variableModes;
  node.type = 'INSTANCE';
  node.mainComponent = main.id;
  node.componentProperties = Object.fromEntries(
    Object.entries(main.componentPropertyDefinitions ?? {}).map(([name, definition]: [string, any]) => [name, definition.default]),
  );
  return node;
}

/** The component a set shows when nothing names a variant, the one in its top-left corner; a component itself. */
const usualOf = (main: Layer): Layer =>
  main.type === 'COMPONENT_SET' ? [...(main.children ?? [])].sort((a, b) => a.y - b.y || a.x - b.x)[0] : main;

/** What an instance keeps whatever component it shows. */
const OWN_KEYS =
  'id type name x y width height sizing absolute constraints gridCell pluginData children mainComponent componentProperties boundVariables variableModes hidden'.split(
    ' ',
  );

/**
 * An instance takes another component, or another variant (measured 23 December 2026, 0.20.0 and 0.21.0). A field of its
 * own stays, but another variant of the set it showed, by `instance.setProperties` or by `instance.swap`, drops it where
 * the two variants differ; every other is the new component's. A property keeps its value where the component has the property. A slot
 * of a name the component has keeps its layer and what fills it; every other layer is the component's, with a new id,
 * and what filled a slot the component lacks is gone.
 */
function showComponent(f: File, node: Layer, next: Layer): void {
  const was = allLayers(f).find(({ node: candidate }) => candidate.id === node.mainComponent)?.node;
  const switched = was !== undefined && ancestorsOf(f, was.id)[0]?.children?.includes(next) === true;
  const fresh = instanceOf(f, next);
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const take = (from: 'fields' | 'boundVariables', keys: string[], own: Record<string, any>, given: Record<string, any>): void => {
    const last: Record<string, any> = (from === 'fields' ? was : was?.boundVariables) ?? {};
    for (const key of keys) {
      if (!same(own[key], last[key]) && !(switched && !same(last[key], given[key]))) continue;
      if (given[key] === undefined) delete own[key];
      else own[key] = given[key];
    }
  };
  node.boundVariables ??= {};
  // Whatever component it takes, the variables of its own layout grids go and their values stay (measured 23 December 2026,
  // 0.20.0 and 0.21.0).
  for (const field of Object.keys(node.boundVariables)) if (field.startsWith('layoutGrids/')) delete node.boundVariables[field];
  const theirs: Record<string, any> = fresh.boundVariables ?? {};
  take('boundVariables', [...new Set([...Object.keys(node.boundVariables), ...Object.keys(theirs)])], node.boundVariables, theirs);
  const fields = [...new Set([...Object.keys(node), ...Object.keys(fresh)])].filter((key) => !OWN_KEYS.includes(key));
  take('fields', switched ? fields : [...fields, 'width', 'height'], node, fresh);
  node.componentProperties = Object.fromEntries(
    Object.entries(fresh.componentProperties).map(([name, value]) => [name, node.componentProperties?.[name] ?? value]),
  );
  const slots = new Map<string, Layer>();
  for (const { node: inner } of walk(node.children ?? [])) {
    const name = inner.slot ?? inner.hidden?.slot;
    if (name !== undefined && !slots.has(name)) slots.set(name, inner);
  }
  const placed = (children: Layer[] = []): Layer[] =>
    children.map((child) => {
      const held = child.slot === undefined ? undefined : slots.get(child.slot);
      if (!held) return { ...child, ...(child.children ? { children: placed(child.children) } : {}) };
      held.slot = child.slot;
      delete held.hidden?.slot;
      return held;
    });
  node.children = placed(fresh.children);
  node.mainComponent = next.id;
}

/**
 * Shows a component in an instance. Where the component it is in has no other member, one wired to a property hands it on:
 * it is the property's new default, and every layer wired to it shows it (measured 24 December 2026, 0.20.0 and 0.21.0).
 */
function showWired(f: File, node: Layer, next: Layer): void {
  const name = node.propertyReferences?.mainComponent;
  const above = name === undefined ? [] : ancestorsOf(f, node.id);
  const main = above.find((outer) => outer.type === 'COMPONENT');
  const set = above.find((outer) => outer.type === 'COMPONENT_SET');
  const alone = name !== undefined && main !== undefined && !(set && membersOf(f, set.id).length > 1);
  if (alone) main.componentPropertyDefinitions[name].default = next.id;
  for (const { node: other } of alone ? walk(main.children ?? []) : [{ node }])
    if (other === node || other.propertyReferences?.mainComponent === name) showComponent(f, other, next);
}

/** A layer's ancestors, nearest first. */
function ancestorsOf(f: File, id: number): Layer[] {
  const find = (list: Layer[], above: Layer[]): Layer[] | undefined => {
    for (const node of list) {
      if (node.id === id) return above;
      const found = node.children && find(node.children, [node, ...above]);
      if (found) return found;
    }
    return undefined;
  };
  for (const list of [...f.pages.map((page) => page.children ?? []), f.copies ?? []]) {
    const found = find(list, []);
    if (found) return found;
  }
  return [];
}

/** A variable's value where a layer is: in the mode the layer or its nearest ancestor pins, else the collection's first; an alias followed. */
function valueAt(f: File, id: string, at: Layer[]): any {
  const v = f.variables.find((candidate) => candidate.id === id);
  if (!v) return undefined;
  const collection = f.collections.find((c) => c.id === v.collection)!;
  const mode = at.map((node) => node.variableModes?.[collection.id]).find((pinned) => pinned !== undefined) ?? collection.modes[0].id;
  const held = v.values[mode] ?? v.values[collection.modes[0].id];
  return held.type === 'alias' ? valueAt(f, held.value, at) : held.value;
}

const hexOf = ({ r, g, b, a = 1 }: { r: number; g: number; b: number; a?: number }): string =>
  `#${[r, g, b, ...(a < 1 ? [a] : [])]
    .map((channel) =>
      Math.round(channel * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
    .toUpperCase()}`;

/**
 * The bindings `props` leave on a layer though they write the field: those whose variable shows the very value written
 * (measured 23 December 2026, 0.20.0 and 0.21.0). A side's is not one of them: any side written lets all four go.
 */
function unmoved(f: File, node: Layer, props: Record<string, any>): Record<string, string> {
  const corners = ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'];
  const written = (field: string): unknown => {
    if (corners.includes(field)) return Array.isArray(props.cornerRadius) ? props.cornerRadius[corners.indexOf(field)] : props.cornerRadius;
    const [list, at, part] = field.split('/');
    if (part !== 'color') return /^stroke.+Weight$/.test(field) && field !== 'strokeWeight' ? undefined : props[field];
    const paint = props[list]?.[at];
    return String(paint?.color ?? paint).toUpperCase();
  };
  const shows = (field: string, value: any): unknown =>
    typeof value === 'object' ? hexOf(value) : field === 'opacity' ? value / 100 : value;
  return Object.fromEntries(
    Object.entries((node.boundVariables ?? {}) as Record<string, string>).filter(
      ([field, id]) => written(field) === shows(field, valueAt(f, id, [node, ...ancestorsOf(f, node.id)])),
    ),
  );
}

/**
 * A layer as `node.get` lists it among its parent's children: its fields, and how many children it has, not what they
 * are. `node.get` gives a layer's children one level down, and takes no depth (measured against figcraft-cli 0.15.1).
 * What FigCraft does not report is left out. `above` is the layer's ancestors, nearest first.
 *
 * What a binding settles, measured against FigCraft 0.10.0 headless (24 October 2026): a solid paint bound to a colour
 * variable shows the variable's value in the layer's mode, its alpha in the colour, beside an opacity of the paint's own,
 * which multiplies it and is listed only when one was written (0.20.0 and 0.21.0, 23 December 2026); a bound
 * `height` makes the layer's vertical sizing fixed, and a text's resizing `none`; a bound `width` makes the horizontal
 * sizing fixed, and a text that resized both ways resize its height only. Whatever was written before or after.
 */
function shown(f: File, node: Layer, above: Layer[]): Record<string, unknown> {
  const { hidden: _hidden, children, ...rest } = node;
  const out: Record<string, any> = {
    ...JSON.parse(JSON.stringify(rest)),
    ...(children && children.length > 0 ? { childCount: children.length } : {}),
  };
  const bound: Record<string, string> = out.boundVariables ?? {};
  for (const list of ['fills', 'strokes']) {
    (out[list] as Record<string, any>[] | undefined)?.forEach((paint, at) => {
      const variable = bound[`${list}/${at}/color`];
      const colour = variable === undefined || paint.type !== 'solid' ? undefined : valueAt(f, variable, [node, ...above]);
      if (!colour) return;
      paint.color = hexOf(colour);
    });
  }
  // What a stroke is like is listed only on a layer with one, and a cell only on a layer its grid places: not on one
  // that is hidden or absolute, which keeps it (measured 23 December 2026, 0.20.0 and 0.21.0).
  if (!node.strokes?.length)
    for (const field of ['strokeWeight', 'strokeSides', 'strokeAlign', 'strokeJoin', 'dashes', 'startCap', 'endCap']) delete out[field];
  if (node.visible === false || node.absolute) delete out.gridCell;
  // Corner smoothing is kept on square corners and listed on a rounded one, where 0 is left out (measured 23 December
  // 2026, 0.20.0 and 0.21.0).
  if (!node.cornerSmoothing || ![node.cornerRadius].flat().some((radius) => radius > 0)) delete out.cornerSmoothing;
  // A bound property shows its variable's value, whatever is written to it (measured 23 December 2026, 0.20.0 and 0.21.0).
  for (const name of Object.keys(out.componentProperties ?? {})) {
    const variable = bound[`componentProperties/${name}`];
    if (variable !== undefined) out.componentProperties[name] = valueAt(f, variable, [node, ...above]);
  }
  const text = node.type === 'TEXT';
  if (bound.height !== undefined) {
    out.sizing = { horizontal: 'fixed', ...out.sizing, vertical: 'fixed', ...(text ? { horizontal: 'fixed' } : {}) };
    if (text) out.textAutoResize = 'none';
  }
  if (bound.width !== undefined) {
    out.sizing = { vertical: 'fixed', ...out.sizing, horizontal: 'fixed' };
    if (text && out.textAutoResize === 'widthAndHeight') out.textAutoResize = 'height';
  }
  return out;
}

/**
 * A text's sizing after a write to it: its resizing follows from it, and a text that hugs its width hugs its height, or
 * fills it (every pair of writes measured in a vertical frame, 23 December 2026, 0.20.0 and 0.21.0).
 */
function sizeText(node: Layer, key: string, value: unknown): void {
  const { horizontal, vertical } = node.sizing;
  let [h, v] = [horizontal, vertical];
  const unless = (kept: string, held: string, wanted: string): string => (held === kept ? held : wanted);
  if (key === 'sizingH') [h, v] = [value, value === 'hug' ? unless('fill', v, 'hug') : v];
  else if (key === 'sizingV') v = value === 'fixed' && h === 'hug' ? 'hug' : value;
  else if (key === 'width') h = 'fixed';
  else if (key === 'height') [h, v] = [unless('fill', h, 'fixed'), 'fixed'];
  else if (value === 'none') [h, v] = [unless('fill', h, 'fixed'), unless('fill', v, 'fixed')];
  else [h, v] = [value === 'height' ? h : unless('fill', h, 'hug'), unless('fill', v, 'hug')];
  node.sizing = { horizontal: h, vertical: v };
  node.textAutoResize = h === 'hug' && v === 'hug' ? 'widthAndHeight' : h === 'hug' || v === 'hug' ? 'height' : 'none';
}

/** Where a layer's corner is on the canvas, and how far it is turned there: its parents' places and turns, and its own. */
function onCanvas(f: File, node: Layer): { x: number; y: number; turn: number } {
  const parent = allLayers(f).find((each) => each.node.children?.includes(node))?.node;
  const on = parent ? onCanvas(f, parent) : { x: 0, y: 0, turn: 0 };
  const [sin, cos] = [Math.sin((on.turn * Math.PI) / 180), Math.cos((on.turn * Math.PI) / 180)];
  const [x, y] = [node.x ?? 0, node.y ?? 0];
  return { x: on.x + cos * x + sin * y, y: on.y + cos * y - sin * x, turn: on.turn + (node.rotation ?? 0) };
}

/** A layer turns about its middle, so its corner goes elsewhere (measured 23 December 2026, 0.20.0 and 0.21.0). */
function turnFrom(node: Layer, before: number): void {
  const reach = (turn: number): [number, number] => {
    const [sin, cos] = [Math.sin((turn * Math.PI) / 180) / 2, Math.cos((turn * Math.PI) / 180) / 2];
    return [cos * (node.width ?? 0) + sin * (node.height ?? 0), cos * (node.height ?? 0) - sin * (node.width ?? 0)];
  };
  const [was, is] = [reach(before), reach(node.rotation ?? 0)];
  node.x = (node.x ?? 0) + was[0] - is[0];
  node.y = (node.y ?? 0) + was[1] - is[1];
}

/** A text that hugs its width is as wide as its words, and grows from the side it is aligned to (measured the same day). */
function growFrom(node: Layer, before: Layer): void {
  if (node.sizing?.horizontal !== 'hug') return;
  const widthOf = ({ characters, fontSize }: Layer): number => (String(characters).length * Number(fontSize)) / 2;
  const more = widthOf(node) - widthOf(before);
  node.width = widthOf(node);
  node.x = (node.x ?? 0) - (node.textAlign === 'right' ? more : node.textAlign === 'center' ? more / 2 : 0);
}

/** `node.set`'s names into `node.get`'s shapes. An edit of a bound field lets its variable go (FigCraft's docs), but for `unmoved`. */
function setProps(node: Layer, props: Record<string, any>): void {
  const unbind = (field: string): void => {
    if (node.boundVariables) delete node.boundVariables[field];
  };
  const layout = (): Record<string, any> =>
    (node.layout ??= { mode: undefined, gap: 0, crossGap: 0, padding: [0, 0, 0, 0], mainAlign: 'min', crossAlign: 'min', wrap: false });
  const sides = ['Top', 'Right', 'Bottom', 'Left'];
  // A place given beside other fields is where the layer ends (measured 23 December 2026, 0.20.0 and 0.21.0).
  const { x, y, ...others } = props;
  for (const [key, value] of Object.entries({ ...others, ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }) })) {
    if (WORDS[key]?.includes(value) === false) throw new Error(`invalid parameters for \`node.set\`: ${key}: ${WORDS[key].join('|')}`);
    if (node.type === 'TEXT' && ['sizingH', 'sizingV', 'width', 'height', 'textAutoResize'].includes(key)) sizeText(node, key, value);
    if (key === 'pluginData') node.pluginData = { ...node.pluginData, ...(value as object) };
    else if (node.type === 'TEXT' && ['sizingH', 'sizingV', 'textAutoResize'].includes(key)) continue;
    else if (key === 'layout') {
      if (value === null) delete node.layout;
      else layout().mode = value;
    } else if (key === 'gap' || key === 'crossGap' || key === 'mainAlign' || key === 'crossAlign' || key === 'wrap') {
      layout()[key] = value;
      unbind(key);
    } else if (key.startsWith('padding')) {
      const at = sides.indexOf(key.slice('padding'.length));
      layout().padding[at] = value;
      unbind(key);
    } else if (key === 'sizingH' || key === 'sizingV')
      node.sizing = { horizontal: 'fixed', vertical: 'fixed', ...node.sizing, [key === 'sizingH' ? 'horizontal' : 'vertical']: value };
    else if (key === 'fills' || key === 'strokes') {
      const colour = (text: unknown): boolean => typeof text === 'string' && /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(text);
      const gradient = (paint: unknown): boolean =>
        (paint as { type?: unknown })?.type === 'gradient' && Array.isArray((paint as { stops?: unknown }).stops);
      if (
        !Array.isArray(value) ||
        !value.every((paint) => colour(paint) || colour((paint as { color?: unknown })?.color) || gradient(paint))
      )
        throw new Error(`invalid parameters for \`node.set\`: \`${key}\` must be paints or colours`);
      node[key] = (value as unknown[]).map((paint) => (typeof paint === 'string' ? { type: 'solid', color: paint } : paint));
      // Measured 23 December 2026, 0.20.0 and 0.21.0: a frame reads its weight, 1 until one is written, once it has a stroke.
      if (key === 'strokes' && value.length > 0) node.strokeWeight ??= 1;
      for (const field of Object.keys(node.boundVariables ?? {}))
        if (field.startsWith(`${key}/`) || field === key.slice(0, -1)) unbind(field);
    } else if (key === 'strokeSides' && value === null) {
      // Measured 20 December 2026, 0.20.0: the list goes, and the variables of the sides and of `strokeWeight`.
      delete node.strokeSides;
      for (const side of ['', ...sides]) unbind(`stroke${side}Weight`);
    } else if (key.startsWith('stroke') && key.endsWith('Weight') && key !== 'strokeWeight') {
      node.strokeSides = node.strokeSides ?? [0, 1, 2, 3].map(() => node.strokeWeight ?? 0);
      node.strokeSides[sides.indexOf(key.slice('stroke'.length, -'Weight'.length))] = value;
      // The four sides are one field: a side written lets every side's variable go, and `strokeWeight`'s (measured 23 October 2026).
      for (const side of sides) unbind(`stroke${side}Weight`);
      unbind('strokeWeight');
    } else if (key === 'cornerRadius') {
      // So are the four corners: a value written to them lets `cornerRadius` and every corner go (measured 23 October 2026).
      node.cornerRadius = value;
      for (const field of ['cornerRadius', 'topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius']) unbind(field);
    } else if (key === 'absolute') node.absolute = value || undefined;
    else if (LAYOUT_KEYS.includes(key)) layout()[key] = value;
    else if (key === 'columnTracks' || key === 'rowTracks')
      layout()[key] = (value as { sizing: string; value?: number }[]).map((track) => ({ sizing: track.sizing, value: track.value ?? 0 }));
    else if (key in CELL_KEYS)
      node.gridCell = {
        column: 0,
        row: 0,
        columnSpan: 1,
        rowSpan: 1,
        alignH: null,
        alignV: null,
        ...node.gridCell,
        [CELL_KEYS[key]]: value,
      };
    else if (key === 'strokeCap') setProps(node, { startCap: value, endCap: value });
    else if (DEFAULTED.includes(key)) {
      if (value === null || value === 0 || value === 'none') delete node[key];
      else node[key] = value;
      unbind(key);
    } else if (key === 'blend') {
      // Normal and pass-through both read back with no `blend` key (measured 23 October 2026).
      if (value === 'normal' || value === 'pass through') delete node.blend;
      else node.blend = value;
    } else {
      const from = { ...node };
      node[key] = value;
      if (key === 'rotation') turnFrom(node, from.rotation ?? 0);
      if (node.type === 'TEXT' && (key === 'characters' || key === 'fontSize')) growFrom(node, from);
      unbind(key);
      // A size written fixes its axis, the other's sizing as it was (measured 23 December 2026, 0.20.0 and 0.21.0).
      if (node.sizing && node.type !== 'TEXT' && (key === 'width' || key === 'height'))
        node.sizing = { ...node.sizing, [key === 'width' ? 'horizontal' : 'vertical']: 'fixed' };
    }
  }
}

/**
 * A layer's size after a write, from what it was: a frame that hugs grows by its padding, and a child its layout does not
 * place, the frame having none or the child being absolute, follows its constraints (measured 24 December 2026, 0.20.0
 * and 0.21.0).
 */
function resized(node: Layer, was: Layer): void {
  const padding = (of: Layer, at: number): number => (of.layout?.padding?.[at] ?? 0) + (of.layout?.padding?.[at + 2] ?? 0);
  if (node.sizing?.horizontal === 'hug') node.width += padding(node, 1) - padding(was, 1);
  if (node.sizing?.vertical === 'hug') node.height += padding(node, 0) - padding(was, 0);
  for (const child of node.children ?? []) {
    if (node.layout?.mode && !child.absolute) continue;
    const before = { ...child };
    for (const [axis, place, size] of [
      ['horizontal', 'x', 'width'],
      ['vertical', 'y', 'height'],
    ] as const) {
      const more = node[size] - was[size];
      const how = child.constraints?.[axis];
      if (!more || !how) continue;
      if (how === 'right' || how === 'bottom') child[place] += more;
      else if (how === 'center') child[place] += more / 2;
      else if (how === 'leftRight' || how === 'topBottom') child[size] += more;
      else if (how === 'scale') for (const field of [place, size]) child[field] *= node[size] / was[size];
    }
    resized(child, { ...before, layout: child.layout });
  }
}

export async function startFakeFigcraft(
  names: string[] = ['Untitled'],
  fonts: Record<string, string[]> = { Inter: ['Regular', 'Bold'] },
): Promise<FakeFigcraft> {
  /** The next open file's id; the call being answered names an agent when `agent` is set. */
  let documents = 1;
  let agent: string | undefined;
  const fake: FakeFigcraft = {
    port: 0,
    tokenFile: '',
    tabs: names.map((name) => ({ ...file(name), id: documents++ })),
    active: 0,
    labels: [],
    gets: [],
    lists: 0,
    disk: new Map(),
    close: async () => {},
  };
  const tab = (): File => fake.tabs[fake.active];
  const kinds = () => (fake.old ? KINDS : [...KINDS, 'easing']);
  const variable = (id: string) => {
    const found = tab().variables.find((candidate) => candidate.id === id || candidate.name === id);
    if (!found) throw new Error(`no such variable ${id}`);
    return found;
  };
  const style = (id: string) => {
    const found = tab().styles.find((candidate) => candidate.id === id || candidate.name === id);
    if (!found) throw new Error(`no such style ${id}`);
    return found;
  };

  const libraryHelpers = {
    disk: fake.disk,
    newId: (into: unknown) => newId(into as File),
    applyStyle: (into: unknown, id: number, applied: Record<string, any>) => {
      const node = layer(into as File, id);
      const kind = applied.type === 'text' ? 'text' : 'effect';
      node.styles = { effect: null, fill: null, grid: null, stroke: null, text: null, ...node.styles, [kind]: applied.id };
    },
  };

  const run = (command: string, params: Record<string, any>): unknown => {
    const f = tab();
    if (command === fake.refuse) throw new Error(`refused ${command}`);
    const known = PARAMETERS[command];
    if (!known) throw new Error(`unknown command ${command}`);
    const takes = command === 'component.editProperty' && !fake.old ? [...known, ...LIMITS] : known;
    const unknown = Object.keys(params).filter((key) => key !== 'id' && key !== 'ids' && !takes.includes(key));
    if (unknown.length > 0)
      throw new Error(
        `invalid parameters for \`${command}\`: unknown parameter${unknown.length > 1 ? 's' : ''} ${unknown.map((key) => `\`${key}\``).join(', ')} (it takes ${takes.length > 0 ? takes.join(', ') : 'none'})`,
      );
    switch (command) {
      case 'doc.list':
        return fake.tabs.map((t, index) => ({
          index,
          id: t.id,
          name: t.name,
          ...(agent === undefined ? { path: t.path } : {}),
          active: index === fake.active,
          dirty: false,
        }));
      case 'doc.switch':
        if (!fake.tabs[params.index]) throw new Error(`no tab ${params.index}`);
        fake.active = params.index;
        return { ok: true };
      // Files on disk are `disk`'s: a tab is opened from what was saved there, and a save writes it there whole.
      case 'file.new':
        fake.tabs.push({ ...file(params.name ?? 'Untitled'), id: documents++ });
        fake.active = fake.tabs.length - 1;
        return { index: fake.active };
      case 'file.rename':
        f.name = params.name;
        return { ok: true };
      case 'file.open': {
        const open = fake.tabs.findIndex((t) => t.path === params.path);
        if (open < 0) {
          const saved = fake.disk.get(params.path);
          if (!saved) throw new Error(`${params.path}: No such file or directory (os error 2)`);
          fake.tabs.push({ ...JSON.parse(JSON.stringify(saved)), id: documents++ });
        }
        fake.active = open < 0 ? fake.tabs.length - 1 : open;
        return { index: fake.active };
      }
      case 'file.save': {
        const path: string | undefined = params.path ?? f.path ?? undefined;
        if (!path) throw new Error('programmatic saves need a path the first time');
        f.path = path;
        f.name = path.replace(/^.*\//, '').replace(/\.figcraft$/i, '');
        fake.disk.set(path, JSON.parse(JSON.stringify(f)));
        return { path, bytes: 1 };
      }
      case 'file.close':
        if (!fake.tabs[params.index ?? fake.active]) throw new Error(`no tab ${params.index}`);
        fake.tabs.splice(params.index ?? fake.active, 1);
        fake.active = Math.min(fake.active, fake.tabs.length - 1);
        return { ok: true };
      case 'command.batch': {
        const saved = JSON.stringify(fake.tabs);
        const savedActive = fake.active;
        const results: unknown[] = [];
        try {
          // A nested batch keeps its own references to its own steps.
          for (const step of params.commands)
            results.push(
              run(
                step.command,
                step.command === 'command.batch' ? step.params : (resolveSteps(step.params ?? {}, results) as Record<string, any>),
              ),
            );
        } catch (error) {
          fake.tabs.splice(0, fake.tabs.length, ...JSON.parse(saved));
          fake.active = savedActive;
          throw error;
        }
        return results;
      }
      case 'text.fonts':
        return params.family ? (fonts[params.family] ?? []) : Object.keys(fonts);
      case 'variable.list':
        fake.lists += 1;
        return { collections: f.collections.map(unhidden), variables: f.variables.map(unhidden) };
      case 'style.list': {
        const valueOf = (id: string): unknown => {
          let held = variable(id);
          for (let hops = 0; hops < 16; hops += 1) {
            const value = Object.values(held.values)[0] as { type: string; value: unknown };
            if (value.type !== 'alias') return value.value;
            held = variable(String(value.value));
          }
          throw new Error(`alias loop at ${id}`);
        };
        return f.styles.map((stored) => listedStyle(unhidden(stored), valueOf));
      }
      case 'variable.createCollection': {
        // A library's copied collection counts (measured 20 December 2026).
        if (f.collections.some((c) => c.name === params.name))
          throw new Error(`invalid parameters for \`variable.createCollection\`: a collection named \`${params.name}\` already exists`);
        const id = nextId(f.collections, 'VariableCollectionId:');
        f.collections.push({
          id,
          name: params.name,
          modes: (params.modes ?? ['Mode 1']).map((name: string, i: number) => ({ id: `${id}/mode${i + 1}`, name })),
        });
        return { id };
      }
      case 'variable.addMode': {
        const collection = f.collections.find((c) => c.id === params.collection);
        if (!collection) throw new Error(`no such collection ${params.collection}`);
        const id = `${collection.id}/mode${collection.modes.length + 1}`;
        collection.modes.push({ id, name: params.name });
        for (const v of f.variables.filter((v) => v.collection === collection.id)) v.values[id] = v.values[collection.modes[0].id];
        return { id };
      }
      case 'variable.removeMode': {
        const collection = f.collections.find((c) => c.id === params.collection)!;
        collection.modes = collection.modes.filter((mode) => mode.id !== params.mode);
        return { ok: true };
      }
      case 'variable.create': {
        if (!kinds().includes(params.type)) throw new Error(`invalid parameters for \`variable.create\`: type: ${kinds().join('|')}`);
        const collection = f.collections.find((c) => c.id === params.collection);
        if (!collection) throw new Error(`no such collection ${params.collection}`);
        const id = nextId(f.variables, 'VariableID:');
        f.variables.push({
          id,
          name: params.name,
          collection: collection.id,
          resolvedType: params.type,
          description: '',
          values: Object.fromEntries(collection.modes.map((mode) => [mode.id, { type: params.type, value: DEFAULTS[params.type] }])),
        });
        return { id };
      }
      case 'variable.set': {
        const v = variable(params.variable);
        const collection = f.collections.find((c) => c.id === v.collection)!;
        const mode = collection.modes.find((m) => m.id === params.mode || m.name === params.mode) ?? collection.modes[0];
        if (params.value?.alias === v.id) throw new Error('invalid parameters for `variable.set`: the alias would refer back to itself');
        v.values[mode.id] = held(params.value, v.resolvedType);
        return { ok: true };
      }
      case 'variable.update': {
        const v = variable(params.variable);
        // Measured on 0.20.0 and 0.21.0: a rename to a name another variable of the collection holds is refused.
        if (f.variables.some((other) => other !== v && other.collection === v.collection && other.name === params.name))
          throw new Error(
            `invalid parameters for \`variable.update\`: a variable named \`${params.name}\` already exists in this collection`,
          );
        if (params.name !== undefined) v.name = params.name;
        if (params.scopes?.includes('COLOR_OPACITY'))
          throw new Error("invalid parameters for `variable.update`: `COLOR_OPACITY` isn't a scope for number variables");
        if (params.scopes !== undefined) v.scopes = params.scopes;
        if (params.codeSyntax !== undefined) v.codeSyntax = { ...v.codeSyntax, ...params.codeSyntax };
        return { ok: true };
      }
      case 'variable.delete':
        f.variables = f.variables.filter((v) => v.id !== variable(params.variable).id);
        return { ok: true };
      case 'style.create': {
        const id = nextId(f.styles, 'S:');
        f.styles.push({ id, name: params.name, type: params.type, value: params.value });
        return { id };
      }
      case 'style.update':
        // Measured on 0.20.0 and 0.21.0: a name alone leaves the value. Two styles may share a name.
        if (params.name !== undefined) style(params.style).name = params.name;
        if (params.value !== undefined) style(params.style).value = params.value;
        return { ok: true };
      case 'style.delete':
        f.styles = f.styles.filter((s) => s.id !== style(params.style).id);
        return { ok: true };
      case 'style.bind': {
        const s = style(params.style);
        if (params.variable === undefined) {
          if (s.bound) delete s.bound[params.field];
        } else {
          // A weight replaces a bound style name, and the reverse (0.20.0).
          const { [FONT_PAIR[params.field]]: _replaced, ...kept } = s.bound ?? {};
          s.bound = { ...kept, [params.field]: variable(params.variable).id };
        }
        return { ok: true };
      }
      case 'page.list':
        return f.pages.map(({ id, name, current, divider }) => ({ id, name, current, divider: divider ?? false, children: 0 }));
      case 'page.add': {
        // FigCraft shows the page it adds, except a divider (a name starting with `-`), which is never opened. Pages and
        // layers take their ids from one count (measured: the first frame of a new file is 2, its page 1).
        const id = newId(f);
        if (String(params.name ?? '').startsWith('-')) {
          f.pages.push({ id, name: params.name, current: false, divider: true });
          return { divider: true, id };
        }
        for (const page of f.pages) page.current = false;
        f.pages.push({ id, name: params.name ?? `Page ${id}`, current: true });
        return { id };
      }
      case 'page.select': {
        const page = f.pages.find((candidate) => candidate.id === params.id);
        if (!page) throw new Error(`no page ${params.id}`);
        for (const other of f.pages) other.current = other === page;
        return { ok: true };
      }
      case 'node.get': {
        const show = (node: Layer, above: Layer[]): Record<string, unknown> => {
          const { description, ...rest } = shown(f, node, above);
          return description === undefined || fake.old ? rest : { ...rest, description };
        };
        const page = f.pages.find((candidate) => candidate.id === params.id);
        if (page)
          return {
            id: page.id,
            name: page.name,
            type: 'PAGE',
            ...(page.pluginData ? { pluginData: page.pluginData } : {}),
            children: (page.children ?? []).map((child) => show(child, [])),
          };
        const node = layer(f, params.id);
        const above = ancestorsOf(f, node.id);
        return { ...show(node, above), children: (node.children ?? []).map((child) => show(child, [node, ...above])) };
      }
      case 'node.set': {
        for (const id of params.ids) {
          const page = f.pages.find((candidate) => candidate.id === id);
          // An empty value keeps its key, as FigCraft does (measured).
          if (page && params.props.pluginData) page.pluginData = { ...page.pluginData, ...params.props.pluginData };
          else if (!page) {
            const node = layer(f, id);
            const stay = unmoved(f, node, params.props);
            const was = structuredClone({ ...node, children: [] }) as Layer;
            setProps(node, params.props);
            resized(node, was);
            // A frame that hugs a row or a column grows along it with a layer in it.
            const into = ancestorsOf(f, id)[0];
            const along = into?.layout?.mode === 'vertical' ? 'height' : 'width';
            if (!into?.layout?.mode || node.absolute || into.sizing?.[along === 'width' ? 'horizontal' : 'vertical'] !== 'hug') continue;
            const before = structuredClone({ ...into, children: [] }) as Layer;
            into[along] += node[along] - was[along];
            resized(into, before);
            if (Object.keys(stay).length > 0) node.boundVariables = { ...node.boundVariables, ...stay };
            // A visibility written to a layer wired to a property is the property's: its default, and every other layer
            // wired to it. Characters and an instance's component stay the layer's own (measured 23 December 2026, 0.20.0
            // and 0.21.0).
            const wired = node.propertyReferences?.visible;
            if (wired === undefined || params.props.visible === undefined) continue;
            const main = ancestorsOf(f, id).find((above) => above.type === 'COMPONENT')!;
            const set = ancestorsOf(f, main.id).find((above) => above.type === 'COMPONENT_SET');
            for (const member of set ? membersOf(f, set.id) : [main]) {
              member.componentPropertyDefinitions[wired].default = params.props.visible;
              for (const { node: other } of walk(member.children ?? []))
                if (other.propertyReferences?.visible === wired) other.visible = params.props.visible;
            }
          }
        }
        return { ok: true };
      }
      case 'frame.create': {
        const node: Layer = {
          id: newId(f),
          type: 'FRAME',
          name: params.name ?? 'Frame',
          x: params.x ?? 0,
          y: params.y ?? 0,
          width: params.width ?? 100,
          height: params.height ?? 100,
          clip: true,
          fills: [{ type: 'solid', color: '#FFFFFF' }],
          children: [],
        };
        place(f, node, params.parent);
        if (params.props) setProps(node, params.props);
        return { id: node.id };
      }
      case 'node.create': {
        if (params.type !== 'line') throw new Error(`the fake makes lines only, not ${params.type}`);
        const node: Layer = {
          id: newId(f),
          type: 'LINE',
          name: params.name ?? 'Line',
          x: params.x ?? 0,
          y: params.y ?? 0,
          width: params.width ?? 100,
          height: 0,
          strokeAlign: 'center',
          strokeWeight: 1,
          strokes: [{ type: 'solid', color: '#000000' }],
        };
        place(f, node, params.parent);
        if (params.props) setProps(node, params.props);
        return { id: node.id };
      }
      case 'text.create': {
        const node: Layer = {
          id: newId(f),
          type: 'TEXT',
          name: params.text || 'Text',
          x: params.x ?? 0,
          y: params.y ?? 0,
          width: 10,
          height: 15,
          characters: params.text ?? '',
          fontFamily: 'Inter',
          fontStyle: 'Regular',
          fontSize: 12,
          lineHeight: 'Auto',
          letterSpacing: '0%',
          textAlign: 'left',
          textAutoResize: 'widthAndHeight',
          sizing: { horizontal: 'hug', vertical: 'hug' },
          fills: [{ type: 'solid', color: '#000000' }],
        };
        place(f, node, params.parent);
        return { id: node.id };
      }
      case 'instance.create': {
        let main = layer(f, params.component);
        if (main.type === 'COMPONENT_SET') main = [...(main.children ?? [])].sort((a, b) => a.y - b.y || a.x - b.x)[0];
        const node = instanceOf(f, main);
        place(f, node, params.parent);
        return { id: node.id };
      }
      case 'component.create': {
        for (const id of params.ids) layer(f, id).type = 'COMPONENT';
        return { id: params.ids[0] };
      }
      case 'component.combineVariants': {
        const members = params.ids.map((id: number) => layer(f, id));
        if (members.some((member: Layer) => member.type !== 'COMPONENT')) throw new Error('select components only');
        const set: Layer = { id: newId(f), type: 'COMPONENT_SET', name: 'Component 1', x: 0, y: 0, width: 100, height: 100, children: [] };
        place(f, set, undefined);
        for (const member of members) {
          detach(f, member.id);
          set.children!.push(member);
          // A name without `=` becomes "Property 1=Default" (measured).
          if (!member.name.includes('=')) member.name = 'Property 1=Default';
        }
        // Each member then holds the properties of all of them (measured 23 December 2026).
        const definitions = Object.assign({}, ...members.map((member: Layer) => member.componentPropertyDefinitions));
        for (const member of members) member.componentPropertyDefinitions = structuredClone(definitions);
        return { id: set.id };
      }
      case 'component.addProperty': {
        // An instance swap and a slot list their preferred values, `[]` for none (measured: `preferred: []`).
        const offers = params.type === 'instanceSwap' || params.type === 'slot' ? { preferred: params.preferred ?? [] } : {};
        if (membersOf(f, params.id).some((member) => params.name in (member.componentPropertyDefinitions ?? {})))
          throw new Error(`a property named \`${params.name}\` already exists`);
        for (const member of membersOf(f, params.id))
          member.componentPropertyDefinitions = {
            ...member.componentPropertyDefinitions,
            [params.name]: { type: params.type, default: params.default, ...offers },
          };
        return { id: params.id, name: params.name };
      }
      case 'component.editProperty': {
        for (const member of membersOf(f, params.id)) {
          const definitions = member.componentPropertyDefinitions ?? {};
          if (params.newName !== undefined && params.name in definitions) {
            definitions[params.newName] = definitions[params.name];
            delete definitions[params.name];
          } else if (params.newName !== undefined) {
            member.name = member.name
              .split(', ')
              .map((pair: string) =>
                pair.startsWith(`${params.name}=`) ? `${params.newName}=${pair.slice(params.name.length + 1)}` : pair,
              )
              .join(', ');
          }
          const name = params.newName ?? params.name;
          const last = definitions[name]?.default;
          if (params.default !== undefined && definitions[name]) definitions[name].default = params.default;
          // The instances wired to it take the new component at once (measured 23 December 2026, 0.20.0 and 0.21.0), but
          // for one whose component is gone, and in a set of several members one that shows another than the last default
          // (measured 24 December 2026).
          const shown = allLayers(f).map(({ node }) => node);
          const usual = shown.find((node) => node.id === last);
          if (params.default !== undefined && definitions[name]?.type === 'instanceSwap')
            for (const { node } of walk(member.children ?? []))
              if (
                node.propertyReferences?.mainComponent === name &&
                shown.some((held) => held.id === node.mainComponent) &&
                (membersOf(f, params.id).length === 1 || (usual && node.mainComponent === usualOf(usual).id))
              )
                showComponent(f, node, usualOf(layer(f, params.default)));
          if (params.default !== undefined && definitions[name]?.type === 'text')
            for (const { node } of walk(member.children ?? []))
              if (node.propertyReferences?.characters === name) setProps(node, { characters: params.default });
          if (params.preferred !== undefined && definitions[name]) definitions[name].preferred = params.preferred;
          // Only what is not the default is listed (measured 24 December 2026, 0.21.0).
          const { settings: were, ...definition } = definitions[name] ?? {};
          const settings = { ...were, ...Object.fromEntries(Object.entries(params).filter(([key]) => LIMITS.includes(key))) };
          for (const key of LIMITS) if (!settings[key]) delete settings[key];
          if (definitions[name]) definitions[name] = { ...definition, ...(Object.keys(settings).length > 0 ? { settings } : {}) };
          member.componentPropertyDefinitions = definitions;
        }
        return { ok: true };
      }
      case 'component.deleteProperty': {
        // The layers wired to it are wired no more, and a slot is a frame again (measured 23 December 2026).
        for (const member of membersOf(f, params.id)) {
          if (member.componentPropertyDefinitions) delete member.componentPropertyDefinitions[params.name];
          for (const { node } of walk(member.children ?? [])) {
            for (const [field, property] of Object.entries(node.propertyReferences ?? {}))
              if (property === params.name) rewire(node, field, null);
            if (node.slot === params.name) delete node.slot;
          }
        }
        return { ok: true };
      }
      case 'component.makeSlot': {
        // Only a frame inside a main component becomes a slot (measured 23 October 2026); its property is the main's.
        const main = allLayers(f).find(
          ({ node }) => node.type === 'COMPONENT' && [...walk(node.children ?? [])].some(({ node: inner }) => inner.id === params.id),
        )?.node;
        if (!main)
          throw new Error(
            'invalid parameters for `component.makeSlot`: only a frame inside a main component (not inside an instance) can become a slot',
          );
        const frame = layer(f, params.id);
        const name: string = params.name ?? frame.name;
        // In a set the property is every member's, and is made once (measured 23 December 2026, 0.20.0 and 0.21.0).
        const set = ancestorsOf(f, main.id).find((above) => above.type === 'COMPONENT_SET');
        const holders = set ? membersOf(f, set.id) : [main];
        if (holders.some((holder) => holder.componentPropertyDefinitions?.[name]))
          throw new Error(`invalid parameters for \`component.makeSlot\`: a property named \`${name}\` already exists`);
        frame.slot = name;
        rewire(frame, 'slot', name);
        for (const holder of holders)
          holder.componentPropertyDefinitions = {
            ...holder.componentPropertyDefinitions,
            [name]: { type: 'slot', preferred: params.preferred ?? [] },
          };
        return { id: set?.id ?? main.id, name };
      }
      case 'instance.slotInsert': {
        const at = layer(f, params.id);
        const slot = at.slot !== undefined ? at : [...walk(at.children ?? [])].find(({ node }) => node.slot === params.slot)?.node;
        if (!slot) throw new Error(`no slot ${params.slot}`);
        const node = instanceOf(f, layer(f, params.component));
        admits(f, slot, [node]);
        (slot.children ??= []).splice(params.index ?? slot.children.length, 0, node);
        slot.overrides = ['slot'];
        return { id: node.id, slot: slot.id };
      }
      case 'component.exposeInstance': {
        const node = layer(f, params.id);
        node.exposedInstance = (params.exposed ?? true) || undefined;
        return { id: node.id, exposed: params.exposed ?? true };
      }
      case 'component.bindProperty': {
        // A layer of a member that does not hold the property is refused: a member that joined a set after its properties were added holds none of them (measured 23 October 2026).
        const node = layer(f, params.layer);
        const holder = allLayers(f)
          .map(({ node: candidate }) => candidate)
          .find(
            (candidate) =>
              candidate.type === 'COMPONENT' && [...walk(candidate.children ?? [])].some(({ node: inside }) => inside.id === node.id),
          );
        // A layer in no component is refused, with or without a property (measured 26 October 2026, 0.10.0).
        if (!holder) throw new Error("invalid parameters for `component.bindProperty`: the layer isn't inside a component");
        if (params.property && !holder.componentPropertyDefinitions?.[params.property])
          throw new Error(`invalid parameters for \`component.bindProperty\`: the component has no property \`${params.property}\``);
        rewire(node, params.field, params.property);
        // A frame given a slot's property is that slot, and taken off it a frame again (measured 23 December 2026).
        if (params.field === 'slot' && params.property) node.slot = params.property;
        else if (params.field === 'slot') delete node.slot;
        return { ok: true };
      }
      case 'variable.bind': {
        for (const id of params.ids) {
          const node = layer(f, id);
          node.boundVariables = { ...node.boundVariables };
          if (params.variable === null) delete node.boundVariables[params.field];
          else node.boundVariables[params.field] = variable(params.variable).id;
        }
        return { ok: true };
      }
      case 'variable.setMode': {
        for (const id of params.ids) {
          const node = layer(f, id);
          const { [params.collection]: _was, ...others } = node.variableModes ?? {};
          const pinned = params.mode === null ? others : { ...others, [params.collection]: params.mode };
          if (Object.keys(pinned).length > 0) node.variableModes = pinned;
          else delete node.variableModes;
        }
        return { ok: true };
      }
      case 'style.apply': {
        const kind = style(params.style).type === 'text' ? 'text' : 'effect';
        for (const id of params.ids) {
          const node = layer(f, id);
          node.styles = { effect: null, fill: null, grid: null, stroke: null, text: null, ...node.styles, [kind]: style(params.style).id };
        }
        return { ok: true };
      }
      case 'edit.delete': {
        for (const id of params.ids) detach(f, id);
        // An instance whose component is gone names it still, and its slots are frames no read calls slots (measured 23
        // December 2026, 0.20.0 and 0.21.0): what fills one stays, and the frame lists `slot` among its overrides.
        for (const { node } of allLayers(f))
          if (node.type === 'INSTANCE' && !allLayers(f).some((held) => held.node.id === node.mainComponent))
            for (const { node: inner } of walk(node.children ?? []))
              if (inner.slot !== undefined) {
                inner.hidden = { ...inner.hidden, slot: inner.slot };
                delete inner.slot;
              }
        return { deleted: params.ids };
      }
      case 'node.reparent': {
        // Several go in together, in the order they have in the file (measured 23 December 2026, 0.20.0 and 0.21.0).
        for (const id of params.ids) layer(f, id);
        const moving = allLayers(f).flatMap(({ node }) => (params.ids.includes(node.id) ? [node] : []));
        const into = layer(f, params.parent);
        admits(f, into, moving);
        // Each keeps its place and its turn on the canvas, not in its parent (measured 23 December 2026, 0.20.0 and 0.21.0).
        for (const node of moving) {
          const { x, y, turn } = onCanvas(f, node);
          const to = onCanvas(f, into);
          const [sin, cos] = [Math.sin((to.turn * Math.PI) / 180), Math.cos((to.turn * Math.PI) / 180)];
          node.x = cos * (x - to.x) - sin * (y - to.y);
          node.y = sin * (x - to.x) + cos * (y - to.y);
          node.rotation = turn - to.turn;
        }
        for (const { id } of moving) detach(f, id);
        into.children ??= [];
        into.children.splice(params.index ?? into.children.length, 0, ...moving);
        return { ok: true };
      }
      case 'node.reorder': {
        const holder = parentOf(f, params.id);
        const at = holder.findIndex((child) => child.id === params.id);
        const [node] = holder.splice(at, 1);
        holder.splice(params.index, 0, node);
        return { ok: true };
      }
      case 'instance.swap': {
        for (const id of params.ids) showWired(f, layer(f, id), usualOf(layer(f, params.component)));
        return { ok: true };
      }
      case 'instance.setProperties': {
        for (const id of params.ids) {
          const node = layer(f, id);
          node.componentProperties = { ...node.componentProperties };
          // A variant property switches the variant the instance shows (measured); the others are values of its own.
          const main = layer(f, node.mainComponent);
          const pairs = main.name.split(', ').map((pair: string) => pair.split('='));
          let wanted = pairs;
          for (const [name, value] of Object.entries(params.properties)) {
            if (pairs.some(([axis]: string[]) => axis === name))
              wanted = wanted.map(([axis, held]: string[]) => [axis, axis === name ? String(value) : held]);
            else node.componentProperties[name] = value;
          }
          const combination = wanted.map((pair: string[]) => pair.join('=')).join(', ');
          if (combination !== main.name) {
            const variant = parentOf(f, main.id).find((sibling) => sibling.name === combination);
            if (!variant) throw new Error(`no variant ${combination}`);
            showWired(f, node, variant);
            // Measured 24 October 2026 (0.10.0, headless): a switch to another variant gives a fixed axis the variant's
            // size, a width written before included, and a hug axis the variant's hugged size; a fill axis keeps its
            // size, and each axis keeps its sizing. Setting the variant the instance shows changes nothing.
            if (node.sizing?.horizontal !== 'fill') node.width = variant.width;
            if (node.sizing?.vertical !== 'fill') node.height = variant.height;
          }
        }
        return { ok: true };
      }
      case 'library.setVariableMode': {
        // FigCraft 0.9.0's command list: copies the collection in (linked, read-only), its id the library's behind the
        // library id and its mode ids not, as a variable's import does; the frames list the mode by those two ids (measured 23 December 2026).
        const { libraries } = libraryCommand(libraryHelpers, f, 'library.list', { assets: true }) as {
          libraries: Array<Record<string, any>>;
        };
        const library = libraries.find((candidate) => [candidate.id, candidate.name, candidate.path].includes(params.library));
        if (!library || library.error) throw new Error(`invalid parameters: no enabled library ${String(params.library)}`);
        const collection = library.collections.find(
          (candidate: Record<string, any>) => candidate.id === params.collection || candidate.name === params.collection,
        );
        if (!collection)
          throw new Error(
            `invalid parameters for \`library.setVariableMode\`: "${library.name}" publishes no collection "${String(params.collection)}"`,
          );
        const mode = collection.modes.find(
          (candidate: { id: string; name: string }) => candidate.id === params.mode || candidate.name === params.mode,
        );
        if (!mode)
          throw new Error(
            `invalid parameters for \`library.setVariableMode\`: the collection "${collection.name}" has no mode "${String(params.mode)}"`,
          );
        const id = `${library.id}:${collection.id}`;
        if (!f.collections.some((held) => held.id === id))
          f.collections.push({
            id,
            name: collection.name,
            modes: JSON.parse(JSON.stringify(collection.modes)),
            hidden: { library: library.id, key: collection.id, version: collection.version },
          } as File['collections'][number]);
        for (const node of params.ids ?? []) {
          const held = layer(f, node);
          held.variableModes = { ...held.variableModes, [id]: mode.id };
        }
        return { collection: id };
      }
      default: {
        const answer = libraryCommand(libraryHelpers, f, command, params);
        if (answer === undefined) throw new Error(`unknown command ${command}`);
        return answer;
      }
    }
  };

  const token = randomBytes(32).toString('hex');
  const server: Server = createServer((socket: Socket) => {
    let buffer = '';
    let shown = false;
    const silent = setTimeout(() => socket.destroy(), TOKEN_WAIT);
    socket.on('close', () => clearTimeout(silent));
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      // Refused: nothing after the first request is read.
      if (!socket.writable) return;
      buffer += chunk;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const request = JSON.parse(buffer.slice(0, end)) as { id: number; method: string; params: Record<string, any>; token?: string };
        buffer = buffer.slice(end + 1);
        if (!shown && request.token !== token) {
          const error =
            'this FigCraft control channel needs its token: send `"token"` with the first request, read from the token file the app wrote (docs/control-protocol.md)';
          return void socket.end(`${JSON.stringify({ id: request.id, ok: false, error })}\n`);
        }
        shown = true;
        clearTimeout(silent);
        let reply: Record<string, unknown>;
        try {
          if (request.method === 'window.list')
            reply = {
              id: request.id,
              ok: true,
              result: [{ id: 0, main: true, focused: true, active: tab().name, files: fake.tabs.map((t) => t.name) }],
            };
          else if (request.method === 'engine.execute') {
            agent = request.params.agent;
            if (request.params.command === 'command.batch' && request.params.params.label) fake.labels.push(request.params.params.label);
            const gets = (commands: any[] = []): void => {
              for (const { command, params } of commands)
                if (command === 'node.get') fake.gets.push(params.id);
                else if (command === 'command.batch') gets(params.commands);
            };
            gets([request.params]);
            reply = { id: request.id, ok: true, result: run(request.params.command, request.params.params ?? {}) };
          } else if (request.method === 'engine.commands')
            // unmeasured: taken to list what `figcraft-cli commands --json` does
            reply = {
              id: request.id,
              ok: true,
              result: Object.keys(PARAMETERS).map((id) => ({
                id,
                params: id === 'variable.create' ? `{collection, name, type: ${kinds().join('|')}}` : '',
              })),
            };
          else throw new Error(`unknown method ${request.method}`);
        } catch (error) {
          reply = { id: request.id, ok: false, error: (error as Error).message };
        }
        socket.write(`${JSON.stringify(reply)}\n`);
        fake.afterRequest?.();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.port = (server.address() as { port: number }).port;
  fake.tokenFile = join(controlFolder, `${fake.port}.token`);
  writeFileSync(fake.tokenFile, token);
  fake.close = () => new Promise((resolve) => server.close(() => resolve()));
  return fake;
}
