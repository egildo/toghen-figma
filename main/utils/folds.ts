/**
 * Parts folded into modes, or left as one variable each.
 *
 * A subgroup whose key is in the parts vocabulary is a part (lib's `partsOf`). A component is the group
 * above the first part of a path, and it varies along the vocabulary's axes. Each axis, for each component, is
 * either folded or not:
 *
 * - **Folded:** a collection named after the axis, `rest` first and a mode per value. The variable of the
 *   rest token (the path with the part segment removed) takes its cell in a mode from the part token.
 * - **Not folded:** the segment stays in the path, and the part token is a variable of its own.
 *
 * The decision is per axis per component, in the vocabulary's order, and the reason an axis did not fold is kept
 * to be said. This file only decides and re-homes; where a token lives otherwise is `sum.ts`.
 */

import { cssLinkName, cssPropertyName, referencePath, type Collection, type Part, type Resolver } from '@toghen/lib';
import { REST } from '../../shared/components/axes.js';
import { flatMap } from './lists.js';
import { MAX_MODES } from './resolverModes.js';
import { linkVariableName } from './tokenPath.js';
import type { SumCell, SumCollection, SumToken, SumVariable } from './sum.js';

/**
 * The component groups a loaded document lays out as one variable per part (`layout=parts` in a component file),
 * as the command line told the plugin when it checked the files. Every plan and every reader of the sum asks it,
 * so they agree on where a variable is.
 */
const unfolded = new WeakMap<Resolver, readonly string[]>();
export const unfoldedFor = (resolver: Resolver): readonly string[] => unfolded.get(resolver) ?? [];
export const setUnfolded = (resolver: Resolver, groups: readonly string[]): void => void unfolded.set(resolver, groups);

export interface AxisFold {
  axis: string;
  /** The part keys the component uses on this axis, in the vocabulary's order. */
  values: string[];
  folded: boolean;
  /** Why it did not fold, in words. */
  why?: string;
}

export interface ComponentFold {
  /** The component's group: the path above the first part. */
  group: string;
  /** Every axis its parts use, in the vocabulary's order. */
  axes: AxisFold[];
}

/** A part whose variable leads, in its mode, to the rest of another component, whose own variable shows a part there. */
export interface PartReached {
  /** The part that is wrong there, the rest it leads to, and the part that shows instead, as lookup paths. */
  part: string;
  rest: string;
  shown: string;
  mode: string;
  /** The contexts the way there goes through, by modifier; empty when it is the way in every one. */
  at: Record<string, string>;
}

export interface Folds {
  components: ComponentFold[];
  /** Folded axis to the modes of its collection, `rest` first, shared by every component that folds it. */
  collections: Map<string, string[]>;
  /** Rest path to folded axis (in vocabulary order) to mode to the path of the part token that gives it. */
  parts: Map<string, Map<string, Map<string, string>>>;
}

/**
 * Decides, for every component the paths hold, which axes fold. `unfold` names the groups laid out as
 * one variable per part whatever the tokens allow (`layout=parts`). Throws what lib throws for a bad vocabulary
 * or two parts of one axis on a path.
 */
export function foldsOf(collection: Collection, paths: readonly string[], unfold: readonly string[] = []): Folds {
  // Each part token by its component (lib's `partsOf`), with the parts it passes through and their twins.
  const byGroup = new Map<string, { path: string; parts: Part[] }[]>();
  for (const path of paths) {
    const { parts, component } = collection.partsOf(path);
    if (component === null) continue;
    (byGroup.get(component) ?? byGroup.set(component, []).get(component)!).push({ path, parts });
  }

  const folds: Folds = { components: [], collections: new Map(), parts: new Map() };
  for (const [group, tokens] of byGroup) {
    const folded = new Set<string>();
    const axes: AxisFold[] = [];
    // The component's axes and their values, in precedence order (lib's `axesOf`).
    for (const { axis, values } of collection.axesOf(group)) {
      const partOf = (token: (typeof tokens)[number]) => token.parts.find((part) => part.axis === axis);
      const carrying = tokens.filter((token) => partOf(token) !== undefined);
      if (carrying.length === 0) continue;
      const clash = carrying.find((token) => token.parts.some((part) => folded.has(part.axis)));
      // The twin along this axis: the token its cell falls back to.
      const lacking = carrying.find((token) => !partOf(token)!.twinExists);
      const modes = folds.collections.get(axis) ?? [REST];
      const merged = [...modes, ...values.filter((value) => !modes.includes(value))];
      const why = unfold.includes(group)
        ? 'the component is laid out as one variable per part (layout=parts)'
        : clash
          ? `"${clash.path}" carries it together with the folded "${clash.parts.find((part) => folded.has(part.axis))!.axis}"`
          : lacking
            ? `no rest value: "${lacking.path}" needs "${partOf(lacking)!.twin}", which is not defined`
            : merged.length > MAX_MODES
              ? `its values ${merged.slice(MAX_MODES).join(', ')} do not fit the ${folds.collections.has(axis) ? 'shared ' : ''}collection "${axis}", which already holds ${modes.length} mode${modes.length === 1 ? '' : 's'} (${modes.join(', ')}) and Figma allows ${MAX_MODES}`
              : undefined;
      axes.push({ axis, values, folded: why === undefined, ...(why ? { why } : {}) });
      if (why) continue;
      folded.add(axis);
      folds.collections.set(axis, merged);
      for (const token of carrying) {
        const { twin: rest, key } = partOf(token)!;
        const modesOf = folds.parts.get(rest) ?? folds.parts.set(rest, new Map()).get(rest)!;
        const byMode = modesOf.get(axis) ?? modesOf.set(axis, new Map()).get(axis)!;
        byMode.set(key, token.path);
      }
    }
    folds.components.push({ group, axes });
  }
  return folds;
}

/** What a component's layout is, in one sentence, when some axis stays in the path; `undefined` when every axis folded. */
export function layoutSaid({ group, axes }: ComponentFold): string | undefined {
  const stays = axes.filter((axis) => !axis.folded);
  if (stays.length === 0) return undefined;
  const folded = axes.filter((axis) => axis.folded);
  return (
    `"${group}": ` +
    (folded.length > 0 ? `folds ${folded.map((axis) => `"${axis.axis}" (modes ${[REST, ...axis.values].join(', ')})`).join(', ')}; ` : '') +
    stays.map((axis) => `"${axis.axis}" stays in the path, one variable per part: ${axis.why}`).join('; ') +
    '.'
  );
}

/**
 * Re-homes the tokens a fold touches. A rest token's variable becomes the head of a chain through the folded
 * axes' collections, in vocabulary order (the later axis wins, as the later modifier does), above any chain the
 * worlds already made. Each cell takes the part token's cell, an alias to the part token's own variable when it
 * varies with a world and so keeps one, and falls back to the rest where there is no part token.
 *
 * Part tokens that fed a cell and need no variable of their own are dropped. A reference to one, from any cell of any
 * token, is followed on by the dropped part's own cell: to the token it ends at, which `endOf` answers for a reference
 * outside the sum (a composite's member), or to its value.
 */
export function foldTokens(
  tokens: SumToken[],
  folds: Folds,
  dsName: string,
  baseName: string,
): { tokens: SumToken[]; collections: SumCollection[]; endOf: (path: string) => string; reached: () => PartReached[] } {
  const byPath = new Map(tokens.map((token) => [token.path, token]));
  const dropped = new Set<string>();
  const folded = new Map<string, SumToken>();

  // A part token that is not a variable of its rest's type is not folded: it stays what it is, and the mode falls back
  // to the rest. One a world varies keeps its variable, which the mode aliases. Every other is dropped, all of them
  // before any cell is made, since a cell of one component may refer to a part of another.
  const partOf = (path: string, rest: SumToken): SumToken | undefined => {
    const part = byPath.get(`${dsName}.${path}`);
    const alike =
      part?.routing.kind === 'variable' && rest.routing.kind === 'variable' && part.routing.variableType === rest.routing.variableType;
    return alike && part.variables.length > 0 ? part : undefined;
  };
  const rests = flatMap([...folds.parts], ([rest, axes]) => {
    const token = byPath.get(`${dsName}.${rest}`);
    return token?.routing.kind === 'variable' && token.variables.length > 0 ? [{ rest, axes, token }] : [];
  });
  const restPaths = new Set(rests.map(({ token }) => token.path));
  for (const { axes, token } of rests) {
    for (const path of flatMap([...axes.values()], (byMode) => [...byMode.values()])) {
      const part = partOf(path, token);
      if (part && part.variables[0].collection === baseName) dropped.add(part.path);
    }
  }

  /**
   * Where a cell ends once the dropped parts it refers to are passed through; `undefined` for a loop of them.
   *
   * Beyond a part, a rest means the rest alone, and its variable shows its parts in their modes: so the way goes on to
   * what the rest is, or, where worlds vary it, to the link that holds it alone. `shows` says so of a token reached
   * without passing a part: a rest, or one that is only a reference on the way to it. `own` is the rest the cell is of,
   * where the way ends.
   *
   * A part that is a value gives it: its own where the types agree, since the part may name what Figma writes for it
   * (`figma.value`). Unless the value is computed: contexts may change that one, and no variable has it, so the cell
   * keeps the value of its own context and a reference that no variable answers, which the plan says, with where it is wrong.
   */
  const follow = (
    from: SumCell,
    type: string | null,
    { start, own, shows = () => false }: { start?: string; own?: string; shows?: (path: string) => boolean } = {},
  ): SumCell | undefined => {
    const seen = new Set([start]);
    let cell = from;
    let past = false;
    while (cell.kind === 'reference' && cell.refused === undefined) {
      const { to } = cell;
      const beyond: boolean = to !== own && ((past && restPaths.has(to)) || shows(to));
      if (!beyond && !dropped.has(to)) return cell;
      if (seen.has(to)) return undefined;
      seen.add(to);
      const token = byPath.get(to) as SumToken;
      const [{ collection, cells }] = token.variables;
      // A context may be named `default` too: only the base collection's is the token's one cell.
      const held = collection === baseName ? cells.get('default') : undefined;
      const alone = beyond ? `${to}~${collection}` : to;
      if (held === undefined || held.kind === 'link') return { ...cell, to: alone };
      if (held.kind === 'value') {
        if (held.computed || held.refused !== undefined) return { ...cell, to: alone };
        return token.type === type ? held : { kind: 'value', value: cell.value };
      }
      past ||= !beyond;
      cell = { ...cell, to: held.to };
    }
    return cell;
  };

  // Whether an alias to a rest shows, in this mode, a part of the rest's own and not the rest: both variables take
  // their mode from one collection.
  const showsPart = (path: string, axis: string, mode: string): boolean => {
    const rest = byPath.get(path);
    const at = folds.parts.get(referencePath(path))?.get(axis)?.get(mode);
    const part = rest && at !== undefined ? partOf(at, rest) : undefined;
    if (!part) return false;
    const [first] = part.variables;
    if (first.collection !== baseName) return true;
    const end = follow(first.cells.get('default') as SumCell, part.type, { start: part.path, own: path });
    return end !== undefined && !(end.kind === 'reference' && end.to === path);
  };

  // Whether an alias to a token ends, in this mode, at a rest that shows a part. One that worlds vary cannot be passed
  // through, and is not asked: `reached` says where that is wrong.
  const leadsToPart = (axis: string, mode: string) => {
    const leads = (path: string, seen = new Set<string>()): boolean => {
      if (showsPart(path, axis, mode)) return true;
      const token = byPath.get(path);
      if (seen.has(path) || token?.routing.kind !== 'variable' || token.variables[0]?.collection !== baseName) return false;
      const end = follow(token.variables[0].cells.get('default') as SumCell, token.type, { start: path });
      return end?.kind === 'reference' && end.refused === undefined && leads(end.to, seen.add(path));
    };
    return (path: string) => leads(path);
  };
  /** What `leadsToPart` answers for each part that keeps a variable of its own, which the mode aliases. */
  const kept = new Map<string, (path: string) => boolean>();

  for (const { rest, axes, token } of rests) {
    const [head, ...below] = token.variables;
    const worlds = head.collection !== baseName;

    // A part's cell: an alias to its variable when worlds give it one, else what it ends at. One that ends at its rest,
    // or in a loop, has none of its own, and the mode falls back to the rest, unless the rest refers to one that this
    // mode shows a part of.
    const cellOf = (path: string, axis: string, mode: string): SumCell | undefined => {
      const part = partOf(path, token);
      if (!part) return undefined;
      const [first] = part.variables;
      const shows = leadsToPart(axis, mode);
      if (first.collection !== baseName) {
        kept.set(part.path, shows);
        return { kind: 'link', to: first.key };
      }
      const cell = follow(first.cells.get('default') as SumCell, part.type, { start: part.path, own: token.path, shows });
      if (cell?.kind !== 'reference' || cell.to !== token.path) return cell;
      const rest = worlds ? undefined : head.cells.get('default');
      return rest?.kind === 'reference' && shows(rest.to) ? follow(rest, token.type, { start: token.path, shows }) : undefined;
    };

    // The rest, kept as a link below when worlds vary it; otherwise its single cell is the axis's `rest`.
    const demoted: SumVariable | undefined = worlds
      ? {
          ...head,
          key: `${dsName}.${rest}~${head.collection}`,
          name: linkVariableName(rest, head.collection),
          codeSyntax: `var(${cssLinkName(cssPropertyName(token.path), head.collection)})`,
        }
      : undefined;
    let under = demoted;
    const rows: SumVariable[] = [];
    const names = [...axes.keys()];
    for (const [axis, byMode] of axes) {
      const last = axis === names[names.length - 1];
      const cells = new Map<string, SumCell>();
      for (const mode of folds.collections.get(axis) as string[]) {
        const part = byMode.get(mode);
        const own = part === undefined ? undefined : cellOf(part, axis, mode);
        cells.set(mode, own ?? (under ? { kind: 'link', to: under.key } : (head.cells.get('default') as SumCell)));
      }
      under = {
        key: last ? token.path : `${dsName}.${rest}~${axis}`,
        name: last ? head.name : linkVariableName(rest, axis),
        collection: axis,
        codeSyntax: last ? head.codeSyntax : `var(${cssLinkName(cssPropertyName(token.path), axis)})`,
        cells,
      };
      rows.unshift(under);
    }
    folded.set(token.path, { ...token, variables: [...rows, ...(demoted ? [demoted] : []), ...below] });
  }

  const followed = (token: SumToken): SumToken => ({
    ...token,
    variables: token.variables.map((variable) => ({
      ...variable,
      cells: new Map(
        [...variable.cells].map(([mode, cell]) => [
          mode,
          follow(cell, token.type, { start: token.path, shows: kept.get(token.path) }) ?? cell,
        ]),
      ),
    })),
  });
  const written = tokens.filter((token) => !dropped.has(token.path)).map((token) => followed(folded.get(token.path) ?? token));

  // Every way from the mode of a part to a rest that shows a part of its own there. The aliases are walked as Figma
  // follows them: the mode's cell in the axis, the rest's in another axis, and each context's in a modifier.
  const reached = (): PartReached[] => {
    const homes = new Map(flatMap(written, (token) => token.variables.map((variable) => [variable.key, { token, variable }] as const)));
    const found: PartReached[] = [];
    const comesBack = (key: string, to: string, seen = new Set<string>()): boolean =>
      key === to ||
      (seen.size !== seen.add(key).size &&
        [...(homes.get(key)?.variable.cells.values() ?? [])].some((cell) => cell.kind !== 'value' && comesBack(cell.to, to, seen)));
    const finals = new Map(written.map((token) => [token.path, token]));
    for (const { axes, token } of rests) {
      const own = finals.get(token.path) as SumToken;
      for (const [axis, byMode] of axes) {
        for (const [mode, path] of byMode) {
          if (!partOf(path, token)) continue;
          /** The variables that lead to such a rest in some context or none: the others are not walked. */
          const known = new Map<string, boolean>();
          const cellsAt = (variable: SumVariable): [string | undefined, SumCell | undefined][] =>
            variable.collection === axis
              ? [[undefined, variable.cells.get(mode)]]
              : folds.collections.has(variable.collection)
                ? [[undefined, variable.cells.get(REST)]]
                : variable.collection === baseName
                  ? [[undefined, variable.cells.get('default')]]
                  : [...variable.cells];
          const next = (from: SumToken, cell: SumCell | undefined) => {
            const to =
              cell === undefined || cell.kind === 'value' || (cell.kind === 'reference' && cell.refused !== undefined)
                ? undefined
                : homes.get(cell.to);
            // A reference to another kind of variable is written as its value, and leads nowhere.
            const alike =
              to !== undefined &&
              from.routing.kind === 'variable' &&
              to.token.routing.kind === 'variable' &&
              from.routing.variableType === to.token.routing.variableType &&
              from.purpose?.opacity === to.token.purpose?.opacity;
            return alike ? to : undefined;
          };
          const shownBy = (to: { token: SumToken; variable: SumVariable }) =>
            to.variable.collection === axis && to.token.path !== token.path && showsPart(to.token.path, axis, mode);
          const leads = (from: SumToken, cell: SumCell | undefined): boolean => {
            const to = next(from, cell);
            if (!to) return false;
            if (shownBy(to)) return true;
            const before = known.get(to.variable.key);
            if (before !== undefined) return before;
            known.set(to.variable.key, false);
            const answer = cellsAt(to.variable).some(([, each]) => leads(to.token, each));
            known.set(to.variable.key, answer);
            return answer;
          };
          const walk = (from: SumToken, cell: SumCell | undefined, at: Record<string, string>, seen: readonly string[]): void => {
            const to = next(from, cell);
            if (!to || seen.includes(to.variable.key) || !leads(from, cell)) return;
            if (shownBy(to)) {
              // An alias on a loop is written as its value, with a warning of its own, and the way ends there.
              const way = [...seen, to.variable.key];
              if (way.some((key, index) => index > 0 && comesBack(key, way[index - 1]))) return;
              const shown = folds.parts.get(referencePath(to.token.path))!.get(axis)!.get(mode)!;
              found.push({ part: `${dsName}.${path}`, rest: to.token.path, shown: `${dsName}.${shown}`, mode, at });
              return;
            }
            for (const [context, each] of cellsAt(to.variable)) {
              const { collection } = to.variable;
              if (context !== undefined && (at[collection] ?? context) !== context) continue;
              walk(to.token, each, context === undefined ? at : { ...at, [collection]: context }, [...seen, to.variable.key]);
            }
          };
          const start = own.variables.find(({ collection }) => collection === axis);
          if (start) walk(own, start.cells.get(mode), {}, [start.key]);
        }
      }
    }
    return found;
  };
  return {
    tokens: written,
    collections: [...folds.collections].map(([name, modes]): SumCollection => ({ name, axis: true, modes })),
    endOf: (path) => {
      const end = follow({ kind: 'reference', to: path, from: path }, null);
      return end?.kind === 'reference' ? end.to : path;
    },
    reached,
  };
}
