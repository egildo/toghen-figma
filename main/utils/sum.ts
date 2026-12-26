/**
 * The sum: where every token lives in Figma, decided before Figma is looked at.
 *
 * Variable sync used to build the product, one collection with a mode per
 * combination of every modifier's contexts. Figma's own model is the sum: a frame
 * sets a mode per collection, its children inherit each independently, and an
 * alias across collections resolves at the node that uses it. So this builds a
 * base collection (one mode, `default`) and one collection per modifier (a mode
 * per context, the default context first), and gives each token a home from what
 * lib reports about it, `contextsOf()`:
 *
 * | Links | Home |
 * |---|---|
 * | none | the base collection; a base that is a reference is an alias |
 * | one | that modifier's collection; a context that does not define it carries the base |
 * | two or more | a chain of aliases: the head, named for the token, in the last link's collection; each earlier link `<path>--<modifier>` in its own |
 *
 * Nothing here touches Figma, so the Inspector, the plan and the style plan all
 * ask one place, and the tests need no mock. What Figma holds is `standing.ts`'s.
 *
 * One with no link whose value is computed from other tokens (`calc({gap.a} * 2)`) has no alias to follow them by. Where
 * the contexts of one modifier alone change that value, its home is that modifier's collection, with a value for each.
 *
 * A token that has no home is not filled and not guessed: a hole, a `$type` that
 * varies. Each is a `refused` routing with the reason in words, and the engine
 * reports it and writes nothing for it.
 */

import {
  cssLinkName,
  cssPropertyName,
  holdsReference,
  InvalidTokenError,
  normalizeTokenValue,
  parseReferencePath,
  referencePath,
  referencesIn,
  referenceTarget,
  type Resolver,
  type ResolverInput,
} from '@toghen/lib';
import type { TokenTypeConversionMap } from '../../shared/tokenTypeMap.js';
import { flatMap } from './lists.js';
import { foldsOf, foldTokens, unfoldedFor, type ComponentFold, type Folds, type PartReached } from './folds.js';
import { figmaContexts, pathsInAnyMode, readToken, referrersOf, resolveSumModes, type MultiModeResolution } from './resolverModes.js';
import { linkVariableName, tokenPathToVariableName } from './tokenPath.js';
import { assignPurposes, scopesIn, type Declared } from './purpose.js';

/**
 * Where a token's type sends it — decided before any value is looked at.
 *
 * The failing kinds are kept apart rather than collapsed into one "cannot
 * sync", because the engine reports them differently and has always done so: a
 * type that varies is a `WARNING`, an unsupported type is a `SKIP` that names
 * it, and a style-routed token is a `SKIP` that points at the other phase.
 */
export type TokenRouting =
  | { kind: 'variable'; variableType: VariableResolvedDataType }
  | { kind: 'style' }
  /** The same path has different `$type`s in different contexts. */
  | { kind: 'type-conflict'; types: string[] }
  | { kind: 'unsupported'; tokenType: string | undefined }
  /** Routed to a variable by the conversion map, but with no `variableType`. */
  | { kind: 'missing-route'; tokenType: string }
  /**
   * A variable token with no home: a hole, or a value that cannot be read in a context.
   * `skip`: refused for what it asks of Figma (a scope list, an opacity outside 0 to 1), and said as a skip and not a warning.
   */
  | { kind: 'refused'; reason: string; skip?: true };

/**
 * What one mode of one variable holds, as the document spells it.
 *
 * `reference` and `link` become aliases when Figma can hold one. A reference keeps
 * the value it resolves to in this context (`value`), for the case where it cannot:
 * the target is not a variable, or is another variable type.
 */
export type SumCell =
  /**
   * `refused`: the core's reason, where it cannot compute the value for the type; the cell cannot be written.
   * `computed`: the value was made from other tokens' (`calc({gap.a} * 2)`), which no alias can follow.
   */
  | { kind: 'value'; value: unknown; refused?: string; computed?: true }
  /** `from`: the lookup path lib gave the value for, the token's own, a chain link's, or that of a part a fold took in. `to`: a token, or the link of a chain that holds a rest without its parts. */
  | { kind: 'reference'; to: string; from: string; value?: unknown; refused?: string }
  /** The next link of a chain, of the same token, or the variable a folded part keeps, of the part's. Always the same variable type. */
  | { kind: 'link'; to: string };

export interface SumVariable {
  /** What its stamp names it by: the token's lookup path; a chain link's generated lookup path (`ds.tone.alert~scheme`). */
  key: string;
  name: string;
  /** The Figma collection it lives in. */
  collection: string;
  /** `var(--surface-accent)`: the CSS spelling, which lib owns. */
  codeSyntax: string;
  /** One cell per mode of its collection, in the collection's order. */
  cells: Map<string, SumCell>;
}

export interface SumCollection {
  name: string;
  /** The modifier it stands for; absent for the base collection. */
  modifier?: string;
  /** Set for the collection of a folded part axis (`folds.ts`), named after the axis. */
  axis?: true;
  /** The default context first: Figma's default mode is `modes[0]`, fixed at creation. */
  modes: string[];
}

/**
 * What a variable is for (`purpose.ts`): the Figma fields it can fill, and whether it is an opacity, a number from 0
 * to 1 that Figma holds as a percentage. `source` says which of the four readings answered.
 */
export interface Purpose {
  scopes: VariableScope[];
  opacity: boolean;
  source: 'declaration' | 'name' | 'reference' | 'type';
}

export interface SumToken {
  /** The lookup path, `ds.color.brand`: the token a stamp names. */
  path: string;
  /** The document's `$type`, or null when the contexts disagree about it. */
  type: string | null;
  routing: TokenRouting;
  /** What the variable is for. Set on every token that routes to a variable. */
  purpose?: Purpose;
  /** The head first, then each earlier link of a chain. Empty unless `routing` is `variable`. */
  variables: SumVariable[];
}

export interface Sum {
  /** The leading segment of every lookup path. Not the Figma collection's name. */
  dsName: string;
  /** The base collection first, then one per modifier in the order the document declares them. */
  collections: SumCollection[];
  tokens: SumToken[];
  tokenByPath: Map<string, SumToken>;
  variableByKey: Map<string, SumVariable>;
  /** The tokens of parts a fold took into another token's variable, which have none of their own: that token's path, by theirs. */
  partsOf: ReadonlyMap<string, string>;
  /** The variable a reference to a token ends at, by its key: the token's own, or, for a part of `partsOf` that is only a reference, the one that leads to. The path itself where there is none. */
  endOf(path: string): string;
  /**
   * Where a reference written as its value is wrong, in words, empty when no context or pair of contexts makes it so: one of
   * a modifier other than the variable's own collection gives the document another value there, or one that cannot be computed.
   */
  elsewhere(cell: SumCell, collection: string, mode: string): string;
  /** How each component's parts are laid out: which axes folded, and why the others did not. */
  layouts: ComponentFold[];
  /** Which part each mode of a folded axis shows in place of a rest (`Folds.parts`). */
  parts: Folds['parts'];
  /** What the variables have to say apart from a token's refusal: of their purposes, and of a computed value a context changes. */
  warnings: string[];
}

/** The routing of a type, or the several types a token has. */
function routeTypes(types: readonly string[], conversionMap: TokenTypeConversionMap): TokenRouting {
  if (types.length > 1) return { kind: 'type-conflict', types: [...types] };

  const tokenType = types[0];
  const route = tokenType === undefined ? undefined : conversionMap[tokenType];

  if (!route || route.target === 'skip') return { kind: 'unsupported', tokenType };
  if (route.target === 'style') return { kind: 'style' };
  if (!route.variableType) return { kind: 'missing-route', tokenType: tokenType as string };

  return { kind: 'variable', variableType: route.variableType };
}

/**
 * The core's reason in the document's names. `valueAt` resolves one combination into a collection of its own, `resolved`,
 * whose one mode is `default`, and a reason names the token by them. Where the sentence around it names the token
 * (`path`) and the context, it is left out. lib holds a link of a `$root`'s chain as `root~<modifier>`.
 */
function reasonOf(error: unknown, dsName: string, path?: string): string {
  const message = (error instanceof Error ? error.message : String(error))
    .split(' (mode "default")')
    .join('')
    .split('"resolved.')
    .join(`"${dsName}.`);
  const own = path === undefined ? undefined : `Token "${dsName}.${path}": `.replace('.$root~', '.root~');
  return own !== undefined && message.startsWith(own) ? message.slice(own.length) : message;
}

/** The colour keyword that stands for the text colour around an element. */
function isCurrentColor(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'currentcolor';
}

/** A letter spacing in `em`, structured as lib stores it. */
function isEmLetterSpacing(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as { unit?: unknown }).unit === 'em';
}

/** The path a value names when it is one whole reference, checked by the core's grammar; otherwise undefined. */
function wholeTarget(value: unknown): string | undefined {
  const target = referenceTarget(value);
  return target === undefined ? undefined : parseReferencePath(target).join('.');
}

/** What a definition of a token says Figma writes where it cannot hold the CSS value: `$extensions["com.toghen"].figma.value`. */
function figmaValueIn(extensions: unknown): unknown {
  const figma = (extensions as { 'com.toghen'?: { figma?: unknown } } | null | undefined)?.['com.toghen']?.figma;
  return typeof figma === 'object' && figma !== null ? (figma as { value?: unknown }).value : undefined;
}

/** Whether any definition of a token carries a `figma.value`. A token whose extensions lib cannot factor is looked at cell by cell. */
function namesFigmaValue(about: ReturnType<Resolver['contextsOf']>): boolean {
  const chain = about.chains.$extensions;
  if (!chain) return about.nonFactorable.some((entry) => entry.property === '$extensions');
  return [
    chain.base,
    ...flatMap(chain.links, (link) => Object.values(link.steps).map((step) => ('value' in step ? step.value : undefined))),
  ].some((extensions) => figmaValueIn(extensions) !== undefined);
}

/** Where a cell is: a modifier's context, or the base (neither given). */
interface CellAt {
  modifier?: string;
  context?: string;
}

/** What the document says at a cell of a token: its resolved type and `figma.value` there, and the mode that is (for the type of what a key names). */
interface Named {
  at(refPath: string, cell: CellAt): { type: string | undefined; key: unknown; mode: string | undefined };
  /** The type of the token a reference path names, in a mode if it has one there. */
  typeOf(refPath: string, mode: string | undefined): string | undefined;
}

/**
 * Builds the sum of a document.
 *
 * Throws when lib cannot build it: a modifier with no `default` (see
 * `resolveSumModes`). The engines turn that into a plan that says so.
 *
 * @param baseName - The Figma name of the base collection, not the lookup prefix
 *
 * Built once for each document, base name, map and set of unfolded groups, and shared: a run asks for it in each
 * plan and each component file, and on a large document each build is most of a second. No caller changes it.
 */
export function buildSum(resolver: Resolver, baseName: string, conversionMap: TokenTypeConversionMap): Sum {
  const unfolded = unfoldedFor(resolver).join('\n');
  const built = sumsBuilt.get(resolver) ?? [];
  sumsBuilt.set(resolver, built);
  const found = built.find((entry) => entry.baseName === baseName && entry.conversionMap === conversionMap && entry.unfolded === unfolded);
  if (found) return found.sum;
  const sum = sumOf(resolver, baseName, conversionMap);
  built.push({ baseName, conversionMap, unfolded, sum });
  return sum;
}

/** The sums already built, by document: a loaded document does not change. */
const sumsBuilt = new WeakMap<Resolver, { baseName: string; conversionMap: TokenTypeConversionMap; unfolded: string; sum: Sum }[]>();

function sumOf(resolver: Resolver, baseName: string, conversionMap: TokenTypeConversionMap): Sum {
  const resolution = resolveSumModes(resolver);
  const { ds, dsCollectionName: dsName, modeNames } = resolution;
  const collection = ds.getCollection(dsName);
  if (!collection) throw new Error('resolveContextsToDesignSystem produced no collection');

  const collections: SumCollection[] = [{ name: baseName, modes: ['default'] }];
  const defaults: Record<string, string | undefined> = {};
  // The contexts of each modifier that Figma does not get (its `figma.include`): CSS writes them, the sum does not.
  const leftOut = new Map<string, Set<string>>();
  for (const modifier of resolver.getModifiers()) {
    defaults[modifier.name] = modifier.default;
    const modes = figmaContexts(modifier);
    collections.push({ name: modifier.name, modifier: modifier.name, modes });
    leftOut.set(modifier.name, new Set(modifier.contexts.filter((context) => !modes.includes(context))));
  }
  const leftOutModes = new Set<string>();
  for (const [modifier, contexts] of leftOut)
    for (const context of contexts) leftOutModes.add(resolver.getModeName({ [modifier]: context }));

  // Every path in any mode Figma gets, in first-appearance order, so a plan is stable between runs;
  // and the types it has there. A token that only the contexts Figma does not get define is not here: it has no variable and is not reported.
  const paths = pathsInAnyMode(
    resolution,
    modeNames.filter((name) => !leftOutModes.has(name)),
  );
  const typesByPath = new Map<string, Set<string>>();
  for (const [refPath, modes] of paths) {
    const types = new Set<string>();
    for (const mode of modes) {
      const type = readToken(ds, `${dsName}.${refPath}`, mode)?.$type;
      if (type !== undefined) types.add(type);
    }
    typesByPath.set(refPath, types);
  }
  // Who refers to each token, in any mode Figma gets: what a variable is for flows along references.
  const referrers = referrersOf(resolution, paths);

  const tokens: SumToken[] = [];
  const tokenByPath = new Map<string, SumToken>();
  const variableByKey = new Map<string, SumVariable>();
  /** What each token's own definition says about its scopes. */
  const declared = new Map<string, Declared>();

  // The mode of a cell is lib's to name; a cell's own definition of the token is read from the system lib resolved for it.
  const modeOf = ({ modifier, context }: CellAt): string | undefined => {
    if (modifier === undefined || context === undefined) return collection.getDefaultMode();
    try {
      return resolver.getModeName({ [modifier]: context });
    } catch {
      return undefined;
    }
  };
  const named: Named = {
    at: (refPath, cell) => {
      const mode = modeOf(cell);
      if (mode === undefined) return { type: undefined, key: undefined, mode };
      return {
        type: readToken(ds, `${dsName}.${refPath}`, mode)?.$type,
        key: figmaValueIn(collection.getToken(refPath, mode)?.$extensions),
        mode,
      };
    },
    typeOf: (refPath, mode) => {
      for (const candidate of mode === undefined ? modeNames : [mode, ...modeNames]) {
        const type = readToken(ds, `${dsName}.${refPath}`, candidate)?.$type;
        if (type !== undefined) return type;
      }
      return undefined;
    },
  };

  // A token is judged by the tokens it refers to, so each is built when first asked for, wherever it comes in the document.
  const built = new Map<string, SumToken>();
  const building = new Set<string>();
  const targetOf = (path: string): SumToken | undefined => {
    // The sum holds one collection, so every lookup path is in it.
    const refPath = referencePath(path);
    const types = typesByPath.get(refPath);
    if (!types || building.has(refPath)) return undefined;
    let token = built.get(refPath);
    if (!token) {
      building.add(refPath);
      token = buildToken(resolver, dsName, collections, refPath, types, conversionMap, defaults, leftOut, named, targetOf, declared);
      building.delete(refPath);
      built.set(refPath, token);
    }
    return token;
  };

  for (const refPath of typesByPath.keys()) tokens.push(targetOf(`${dsName}.${refPath}`) as SumToken);

  // Parts: a folded axis is a collection of its own, and the part tokens that fed it have no variable.
  const folds = foldsOf(collection, [...typesByPath.keys()], unfoldedFor(resolver));
  const taken = new Set(collections.map((entry) => entry.name));
  for (const axis of folds.collections.keys()) {
    if (taken.has(axis))
      throw new Error(
        `The part axis "${axis}" folds into a collection of that name, and the base collection or a modifier already has it. Rename the axis in the parts vocabulary, or lay its component out as one variable per part (layout=parts).`,
      );
  }
  const folded = foldTokens(tokens, folds, dsName, baseName);
  collections.push(...folded.collections);

  // What each variable is for. A part a fold took into another token's variable is judged by that token.
  const kept = new Set(folded.tokens.map((token) => token.path));
  const partsOf = new Map<string, string>();
  for (const [rest, axes] of folds.parts) {
    for (const byMode of axes.values()) {
      for (const part of byMode.values()) if (!kept.has(`${dsName}.${part}`)) partsOf.set(`${dsName}.${part}`, `${dsName}.${rest}`);
    }
  }
  const typeOf = (path: string): string | undefined => {
    const types = typesByPath.get(referencePath(path));
    return types?.size === 1 ? [...types][0] : undefined;
  };
  const warnings = assignPurposes({ collection, ds, baseName, tokens: folded.tokens, partsOf, declared, referrers, typeOf });

  // A path's dots and a key's slashes both become `/`, so two tokens can ask one collection for one name, which it holds once.
  const byName = new Map<string, string>();
  for (const token of folded.tokens) {
    const nameOf = (variable: SumVariable) => `"${variable.name}" in the collection "${variable.collection}"`;
    const same = token.variables.find((variable) => byName.has(nameOf(variable)));
    if (same) {
      const reason =
        `"${token.path}" and "${byName.get(nameOf(same))}" are both ${nameOf(same)}, which holds one variable of a name; ` +
        `"${token.path}" is skipped. Rename one of them.`;
      token.routing = { kind: 'refused', reason, skip: true };
      token.variables = [];
    }
    for (const variable of token.variables) byName.set(nameOf(variable), token.path);
  }

  // Asked of the tokens before the fold, so that a part it took in is named by its own path. One that is not written has nothing to say.
  const changes = contextsThatChange(resolver, ds, tokens, collections, modeOf);
  const refused = new Set(folded.tokens.filter(({ routing }) => routing.kind === 'refused').map(({ path }) => path));
  warnings.push(
    ...computedElsewhere(
      tokens.filter(({ path }) => !refused.has(partsOf.get(path) ?? path)),
      changes,
    ),
  );

  warnings.push(...partsShownInstead(folded.reached(), resolver, collections));

  for (const token of folded.tokens) {
    tokenByPath.set(token.path, token);
    for (const variable of token.variables) variableByKey.set(variable.key, variable);
  }

  /** By cell: a plan compares a token more than once, and each answer asks lib for a value in every context. */
  const said = new WeakMap<SumCell, string>();
  const elsewhere = (cell: SumCell, home: string, mode: string): string => {
    if (cell.kind !== 'reference') return '';
    let words = said.get(cell);
    if (words === undefined) {
      const found = changes.of(cell.from, home, mode, cell.value, cell.to);
      const where = (list: typeof found) => list.map(({ name }) => name).join(', ');
      const other = found.filter(({ computable }) => computable);
      const none = found.filter(({ computable }) => !computable);
      words =
        (other.length > 0 ? ` The document gives it another value in ${where(other)}.` : '') +
        (none.length > 0 ? ` Its value cannot be computed in ${where(none)}.` : '');
      said.set(cell, words);
    }
    return words;
  };

  return {
    dsName,
    collections,
    tokens: folded.tokens,
    tokenByPath,
    variableByKey,
    partsOf,
    endOf: (path) => {
      const end = folded.endOf(path);
      return variableByKey.has(end) ? end : path;
    },
    elsewhere,
    layouts: folds.components,
    parts: folds.parts,
    warnings,
  };
}

/** A context, or two together, that give a cell's token another value than the cell, though the variable has no cell of its own for it. */
interface Change {
  /** `modifier=context`, or two joined by ` with ` where only they together change it. */
  name: string;
  /** The nearest token on the way that the context, or one of the two, itself gives another value. */
  source: string;
  /** Whether the value there can be computed. */
  computable: boolean;
  /** Whether the token written again in the context is the variable's value there, and no other definition gives way to it. */
  open: boolean;
}

interface Changes {
  /**
   * The contexts that change the value `value` of a cell: the one lib gives for `key`, a token or a chain's link, in a
   * mode of a collection. `to` is what the cell refers to, whose value it is where `figma.value` names it.
   * Then the pairs of contexts that change it together, where neither does alone. Three are not looked at.
   */
  of(key: string, home: string, mode: string, value: unknown, to?: string): Change[];
}

/** A token's value in a combination, to compare; undefined where the core gives none. */
function valueAt(resolver: Resolver, path: string, input: ResolverInput): string | undefined {
  try {
    return JSON.stringify(resolver.valueAt(referencePath(path), input));
  } catch {
    return undefined;
  }
}

/** A warning for each part that shows another component's part in its mode (`foldTokens`), where that is another value. */
function partsShownInstead(reached: readonly PartReached[], resolver: Resolver, collections: readonly SumCollection[]): string[] {
  const wrong = new Map<string, Set<string>>();
  for (const { part, rest, shown, mode, at } of reached) {
    const differs = (input: ResolverInput) => valueAt(resolver, part, input) !== valueAt(resolver, shown, input);
    const nameOf = (input: Record<string, string>) =>
      Object.entries(input)
        .map(([modifier, context]) => `${modifier}=${context}`)
        .join(' with ');
    const others = flatMap(
      collections.filter(({ modifier }) => modifier !== undefined && at[modifier] === undefined),
      ({ name, modes }) => modes.slice(1).map((context) => ({ ...at, [name]: context })),
    );
    const where = differs(at) ? [at] : others.filter(differs);
    if (where.length === 0) continue;
    const said =
      `"${part}" leads to "${rest}", whose variable shows "${shown}" in the mode "${mode}", ` +
      'so Figma shows another value than the document';
    const names = wrong.get(said) ?? wrong.set(said, new Set()).get(said)!;
    for (const input of where) names.add(nameOf(input));
  }
  return [...wrong].map(([said, names]) => (names.has('') ? `${said}.` : `${said} in ${[...names].join(', ')}.`));
}

/**
 * Where a value written in Figma is not the document's. A computed value (`calc({gap.a} * 2)`) and a reference that can
 * be no alias are written, where a reference becomes an alias and follows, and show what they are with the other
 * modifiers at their defaults.
 */
function contextsThatChange(
  resolver: Resolver,
  ds: MultiModeResolution['ds'],
  tokens: readonly SumToken[],
  collections: readonly SumCollection[],
  modeOf: (cell: CellAt) => string | undefined,
): Changes {
  const valueIn = (path: string, input: ResolverInput) => valueAt(resolver, path, input);
  const linksOf = (path: string) => resolver.contextsOf(referencePath(path)).chains.$value?.links ?? [];
  /** The modifiers that define a token. lib gives no chain for one whose value is refused in some context, and still says these. */
  const definersOf = (path: string): string[] => {
    try {
      return linksOf(path).map(({ modifier }) => modifier);
    } catch {
      return resolver.dependsOn(referencePath(path)).direct;
    }
  };
  const modifiers = collections.filter((entry) => entry.modifier !== undefined);
  /** The modifiers that can change a token's value, alone or together: all, where lib finds references that go round between contexts. */
  const dependencies = new Map<string, ReadonlySet<string>>();
  const dependsOn = (path: string): ReadonlySet<string> => {
    let names = dependencies.get(path);
    if (!names) {
      try {
        const { direct, through } = resolver.dependsOn(referencePath(path));
        names = new Set([...direct, ...through]);
      } catch {
        names = new Set(modifiers.map(({ name }) => name));
      }
      dependencies.set(path, names);
    }
    return names;
  };
  /**
   * Whether a token's value is not the same in two combinations. Each value is asked once for the contexts it depends on, so the
   * tokens computed from it share the answer, and a pair that changes none of what a token refers to costs next to nothing.
   */
  const values = new Map<string, string | undefined>();
  const differs = (path: string, one: ResolverInput, other: ResolverInput): boolean => {
    const asks = dependsOn(path);
    const [first, second] = [one, other].map((input) => {
      const own: Record<string, string> = {};
      for (const { name } of modifiers) if (asks.has(name) && input[name] !== undefined) own[name] = input[name];
      const key = JSON.stringify([path, own]);
      if (!values.has(key)) values.set(key, valueIn(path, own));
      return values.get(key);
    });
    return first !== second;
  };
  /**
   * The nearest token on the way from `direct`, what the cell's own definition refers to, that a context `joint` adds to `home`
   * itself gives another value. A token those contexts do not define refers to the same there as in the cell's own mode, `at`,
   * and one with the same value leads to nothing that matters.
   */
  const sourceOf = (direct: readonly string[], at: CellAt, home: ResolverInput, joint: ResolverInput): string | undefined => {
    const names = Object.keys(joint).filter((name) => home[name] === undefined);
    const walked = [...direct];
    for (const to of walked) {
      if (!differs(to, home, joint)) continue;
      if (definersOf(to).some((modifier) => names.includes(modifier))) return to;
      for (const next of ds.referencesOf(to, modeOf(at))) if (!walked.includes(next.to)) walked.push(next.to);
    }
    return undefined;
  };
  /** The contexts of a combination, in the order the document declares their modifiers. */
  const nameOf = (joint: Readonly<Record<string, string>>): string =>
    flatMap(modifiers, ({ name }) => (name in joint ? [`${name}=${joint[name]}`] : [])).join(' with ');
  const order = resolver.getModifiers('precedence').map(({ name }) => name);
  const paths = new Set(tokens.map(({ path }) => path));
  /** The token a key is of: a chain's link is named for its token and a modifier. */
  const tokenOf = (key: string): string => {
    let path = key;
    while (!paths.has(path) && path.includes('~')) path = path.slice(0, path.lastIndexOf('~'));
    return path;
  };

  return {
    of: (key, home, mode, value, to) => {
      const path = tokenOf(key);
      const target = to === undefined ? undefined : tokenOf(to);
      const links = linksOf(path);
      /** The contexts that define the token, by their modifier: not one that only carries the base. */
      const defined = new Map(
        links.map(({ modifier, steps }) => [
          modifier,
          Object.keys(steps).filter((context) => 'value' in steps[context] && !steps[context].base),
        ]),
      );
      const own = modifiers.find(({ name }) => name === home);
      const usual = own === undefined || own.modes[0] === mode;
      const at: CellAt = own ? { modifier: home, context: mode } : {};
      const input: ResolverInput = own ? { [home]: mode } : {};
      const written = JSON.stringify(value);
      const asked = target !== undefined && valueIn(key, input) !== written ? target : key;
      const step = links.find(({ modifier }) => modifier === home)?.steps[mode];
      const raw =
        step === undefined ? resolver.contextsOf(referencePath(path)).chains.$value?.base : 'value' in step ? step.value : undefined;
      /** What the cell's own definition refers to: unless a pair changes one of these, it does not change the value. */
      const direct = [
        ...(target === undefined ? [] : [target]),
        ...referencesIn(raw, ds.getCollectionNames()[0]).map((reference) => reference.to),
      ];
      /** The modifier whose link Figma shows in a combination instead of this cell: the first of the chain that does not fall through there. */
      const coverIn = (joint: ResolverInput): string | undefined => {
        const first = links.find(({ modifier, steps }) => {
          const context = joint[modifier] ?? modifiers.find(({ name }) => name === modifier)?.modes[0];
          return context !== undefined && 'value' in steps[context];
        });
        return own === undefined || first?.modifier === home ? undefined : first?.modifier;
      };
      /** Whether the cell is wrong where Figma shows it: in a combination, or, where a default covers it there, beside a context that does not. */
      const wrongIn = (joint: ResolverInput): boolean => {
        const cover = coverIn(joint);
        if (cover === undefined) return valueIn(asked, joint) !== written;
        const modes = joint[cover] === undefined ? modifiers.find(({ name }) => name === cover)?.modes : undefined;
        return modes?.slice(1).some((context) => wrongIn({ ...joint, [cover]: context })) === true;
      };
      const found: Change[] = [];
      for (const { name: modifier, modes } of modifiers) {
        if (modifier === home) continue;
        const later = order.indexOf(modifier) > order.indexOf(home);
        // Written in this modifier, the token takes no other definition's place, and none has its place at the defaults.
        const free = modifiers.every(({ name, modes: [first] }) => {
          const others = name === modifier ? [] : (defined.get(name) ?? []);
          return others.length === 0 || (order.indexOf(name) > order.indexOf(modifier) && !others.includes(first));
        });
        for (const context of modes.slice(1)) {
          // Shown there instead of this cell, or defined on both sides of a pair that is no collection's mode.
          if (defined.get(modifier)?.includes(context) && (later || !usual)) continue;
          const joint = { ...input, [modifier]: context };
          const there = valueIn(asked, joint);
          if (there === written || !wrongIn(joint)) continue;
          const source = sourceOf(direct, at, input, joint);
          if (!source) continue;
          // The source may have its other value only beside the cell's own context: then the two are named, and no one context is the way out.
          const beside = !usual && valueIn(source, { [modifier]: context }) === valueIn(source, {});
          found.push({
            name: beside ? nameOf({ [home]: mode, [modifier]: context }) : `${modifier}=${context}`,
            source,
            computable: there !== undefined,
            // One that lives in a modifier it is not defined in (`buildToken`) would leave it, and lose the values it has there.
            open: free && !beside && !defined.get(home)?.includes(mode) && (own === undefined || defined.has(home)),
          });
        }
      }

      const alone = new Set(found.map(({ name }) => name));
      const together = (joint: Record<string, string>): void => {
        if (coverIn(joint) !== undefined || !direct.some((to) => differs(to, input, joint))) return;
        const there = valueIn(asked, joint);
        if (there === written) return;
        const source = sourceOf(direct, at, input, joint);
        if (!source) return;
        found.push({ name: nameOf(joint), source, computable: there !== undefined, open: false });
      };
      const asks = dependsOn(asked);
      const others = modifiers.filter(({ name }) => name !== home && asks.has(name));
      if (!usual) {
        // Above, a context that defines the token was passed over: the home's own definition wins there, computed without it.
        for (const { name, modes } of others)
          for (const context of modes.slice(1)) if (defined.get(name)?.includes(context)) together({ [home]: mode, [name]: context });
        return found;
      }
      const contexts = flatMap(others, ({ name, modes }) => modes.slice(1).map((context) => ({ name, context }))).filter(
        ({ name, context }) => !alone.has(`${name}=${context}`),
      );
      contexts.forEach((one, index) => {
        for (const two of contexts.slice(index + 1))
          if (two.name !== one.name) together({ [one.name]: one.context, [two.name]: two.context });
      });
      return found;
    },
  };
}

/**
 * A warning for each token whose computed value is another in a context it has neither a definition nor a mode in: two
 * modifiers change it, or a second one changes a token that lives in the first. It names the nearest token on the way
 * that the context itself gives another value, and says to write the token again in the context only where that gives the
 * variable its value and leaves the CSS as it is. Two contexts that only together change the value are named as a pair.
 */
function computedElsewhere(tokens: readonly SumToken[], changes: Changes): string[] {
  return flatMap(tokens, (token) => {
    /** The contexts, by the token that has another value there. */
    const changed = new Map<string, Set<string>>();
    const open = new Set<string>();
    if (token.routing.kind !== 'variable') return [];
    for (const { key, collection: home, cells } of token.variables) {
      for (const [mode, cell] of cells) {
        if (cell.kind !== 'value' || !cell.computed) continue;
        for (const change of changes.of(key, home, mode, cell.value)) {
          (changed.get(change.source) ?? changed.set(change.source, new Set()).get(change.source)!).add(change.name);
          if (change.open) open.add(change.name);
        }
      }
    }
    if (changed.size === 0) return [];
    const sources = [...changed].map(([source, contexts]) => `"${source}", which has another value in ${[...contexts].join(', ')}`);
    const every = [...changed.values()].every((contexts) => [...contexts].every((name) => open.has(name)));
    const where = every ? 'each such context' : [...open].join(', ');
    return [
      `"${token.path}" is computed from ${sources.join(', and from ')}. The variable keeps the value computed at the defaults there` +
        (open.size === 0 ? '.' : `; to give it its own, write "${referencePath(token.path)}" again in the tokens of ${where}.`),
    ];
  });
}

/** What a token's own definition says about its scopes: the list on its base, and the context that redefines it. */
function declarationIn(contexts: ReturnType<Resolver['contextsOf']>, out: (modifier: string, context: string) => boolean): Declared {
  const chain = contexts.chains.$extensions;
  if (!chain) return {};
  const base = scopesIn(chain.base);
  for (const link of chain.links) {
    for (const [context, step] of Object.entries(link.steps)) {
      if (out(link.modifier, context) || !('value' in step)) continue;
      const found = scopesIn(step.value);
      if (found !== undefined && JSON.stringify(found) !== JSON.stringify(base)) return { conflict: `${link.modifier}=${context}` };
    }
  }
  return base === undefined ? {} : { scopes: base };
}

function buildToken(
  resolver: Resolver,
  dsName: string,
  /** The base collection, then one for each modifier with the contexts Figma gets, as `Sum.collections` has them. */
  [baseCollection, ...modifiers]: readonly SumCollection[],
  refPath: string,
  modeTypes: ReadonlySet<string>,
  conversionMap: TokenTypeConversionMap,
  defaults: Readonly<Record<string, string | undefined>>,
  leftOut: ReadonlyMap<string, ReadonlySet<string>>,
  named: Named,
  targetOf: (path: string) => SumToken | undefined,
  declared: Map<string, Declared>,
): SumToken {
  const path = `${dsName}.${refPath}`;
  /** Whether Figma does not get this context of this modifier: nothing of it is written. */
  const out = (modifier: string, context: string): boolean => leftOut.get(modifier)?.has(context) === true;

  // The types the token has anywhere: in any mode of the sum, and in any step of
  // its `$type` chain (a context that sets only the type, which the sum may not reach together).
  const types = new Set<string>(modeTypes);

  let contexts: ReturnType<Resolver['contextsOf']> | undefined;
  let contextsError: string | undefined;
  try {
    contexts = resolver.contextsOf(refPath);
  } catch (error) {
    contextsError = error instanceof Error ? error.message : String(error);
  }

  if (contexts) declared.set(refPath, declarationIn(contexts, out));

  const typeChain = contexts?.chains.$type;
  if (typeChain) {
    for (const link of typeChain.links) {
      for (const [context, step] of Object.entries(link.steps)) {
        if (!out(link.modifier, context) && 'value' in step && typeof step.value === 'string') types.add(step.value);
      }
    }
    if (typeof typeChain.base === 'string') types.add(typeChain.base);
  }

  // `figma.value`: a definition says what Figma writes where it cannot hold the CSS value. A token with no `$type` takes the type of what its keys name.
  const keyed = contexts !== undefined && namesFigmaValue(contexts);
  const cells = (): CellAt[] => {
    const chain = contexts?.chains.$value;
    if (!chain) return [];
    if (chain.links.length === 0) return [{}];
    return flatMap(chain.links, (link) =>
      Object.entries(link.steps)
        .filter(([context, step]) => 'value' in step && !out(link.modifier, context))
        .map(([context]): CellAt => ({ modifier: link.modifier, context })),
    );
  };
  let keyProblem: string | undefined;
  if (keyed && types.has('')) {
    const untyped = cells()
      .map((cell) => named.at(refPath, cell))
      .filter((found) => found.type === '');
    if (untyped.length > 0 && untyped.every((found) => found.key !== undefined)) {
      types.delete('');
      for (const { key, mode } of untyped) {
        const target = wholeTarget(key);
        const given = target === undefined ? undefined : named.typeOf(target, mode);
        if (given) types.add(given);
        else
          keyProblem = `"${path}" has no $type, and its figma.value ${JSON.stringify(key)} does not give it one: only a reference to a token has a type to give.`;
      }
    }
  }

  const routing = routeTypes([...types], conversionMap);
  const type = types.size === 1 ? [...types][0] : null;
  const unhomed = (reason: string): SumToken => ({ path, type, routing: { kind: 'refused', reason }, variables: [] });
  if (keyProblem) return unhomed(keyProblem);

  // Only a variable token needs a home; a style is built from the default mode.
  if (routing.kind !== 'variable') return { path, type, routing, variables: [] };

  if (!contexts) return unhomed(`lib cannot read this token across contexts: ${contextsError}`);
  const chain = contexts.chains.$value;
  if (!chain) return unhomed('The token defines no value in any context.');
  // A hole in a context Figma does not get is not one: nothing is written there.
  const holes = chain.holes.filter((hole) => !Object.entries(hole).some(([modifier, context]) => out(modifier, context)));
  if (holes.length > 0) {
    const where = holes
      .map((hole) =>
        Object.entries(hole)
          .map(([modifier, context]) => `${modifier}=${context}`)
          .join(' '),
      )
      .join(', ');
    // Only a context defines it and the default is a hole: a variable needs a value in every mode.
    const defined = flatMap(chain.links, (link) =>
      Object.entries(link.steps)
        .filter(([context, step]) => 'value' in step && !out(link.modifier, context))
        .map(([context]) => `${link.modifier}=${context}`),
    );
    if (
      chain.base === undefined &&
      defined.length > 0 &&
      holes.some((hole) => Object.entries(hole).every(([modifier, context]) => defaults[modifier] === context))
    ) {
      return unhomed(
        `"${path}" is defined only in ${defined.join(', ')} and has no value where ${where}, the default; a Figma variable needs a value in every mode, so it is skipped.`,
      );
    }
    return unhomed(`The token has no value where ${where}, and a hole is not filled or guessed, so it is not written.`);
  }

  const name = tokenPathToVariableName(refPath);
  // `currentColor` has no value until an element uses it, and Figma has no equivalent: no variable holds it,
  // directly or through a reference that resolves to it.
  // A letter spacing in `em` is the same: a variable bound to letter spacing carries pixels, and `em` has none without a font size.
  const unholdable = (value: unknown): boolean =>
    (type === 'color' && isCurrentColor(value)) || (type === 'letterSpacing' && isEmLetterSpacing(value));
  // A reference to a token that is a variable (of this variable type) is an alias to it, whatever the chain beneath it ends in.
  const aliasesVariable = (cell: SumCell): boolean => {
    if (cell.kind !== 'reference') return false;
    const target = targetOf(cell.to);
    return target?.routing.kind === 'variable' && target.routing.variableType === routing.variableType && target.variables.length > 0;
  };
  const holds = (token: SumToken, test: (value: unknown) => boolean): boolean =>
    token.variables.some((variable) =>
      [...variable.cells.values()].some((cell) => cell.kind !== 'link' && !aliasesVariable(cell) && test(cell.value)),
    );
  const withoutUnholdable = (token: SumToken): SumToken =>
    type === 'color' && holds(token, isCurrentColor)
      ? unhomed(`"${path}" is currentColor, which Figma cannot hold; skipped.`)
      : type === 'letterSpacing' && holds(token, isEmLetterSpacing)
        ? unhomed(`"${path}" is a letter spacing in em, and a Figma variable bound to letter spacing carries pixels; skipped.`)
        : token;
  const cellFor = (raw: unknown, valuePath: string, input: ResolverInput, at: CellAt = {}): SumCell => {
    // What the value is in this context with everything followed; undefined when lib cannot say, with the core's
    // reason where it refuses to compute the value for the type.
    let refused: string | undefined;
    const resolved = (): unknown => {
      try {
        return resolver.valueAt(valuePath, input);
      } catch (error) {
        if (error instanceof InvalidTokenError) refused = reasonOf(error, dsName, valuePath);
        return undefined;
      }
    };
    const from = `${dsName}.${valuePath}`;
    const key = keyed ? named.at(refPath, at) : undefined;
    let cell: SumCell | undefined;
    if (wholeTarget(raw) !== undefined) {
      const value = resolved();
      const to = `${dsName}.${wholeTarget(raw)}`;
      // lib refuses a reference to a token with no value in a context, but for the one an inherited token is (`$extends`).
      if (value === undefined && refused === undefined) {
        const where = at.modifier === undefined ? 'at the defaults' : `in ${at.modifier}=${at.context}`;
        throw new Error(
          `"${path}" refers to "${to}", which has no value ${where}, and a hole is not filled or guessed, so it is not written.`,
        );
      }
      cell = { kind: 'reference', to, from, value, ...(refused === undefined ? {} : { refused }) };
    } else if (holdsReference(raw)) {
      const value = resolved();
      if (refused !== undefined) cell = { kind: 'value', value, refused };
      else if (value === undefined) throw new Error(`The value "${JSON.stringify(raw)}" cannot be resolved in ${JSON.stringify(input)}.`);
      else cell = { kind: 'value', value, computed: true };
    } else if (key?.key === undefined) {
      // A chain's value comes from lib in the shape it stores.
      return { kind: 'value', value: raw };
    } else {
      // Where a key is given, a value lib cannot read as the type is one Figma cannot hold. The type may be the key's,
      // given to a token with no $type of its own, which lib keeps as written: so the value is checked against it here.
      try {
        cell = { kind: 'value', value: normalizeTokenValue(type as string, raw, refPath) };
      } catch {
        cell = undefined;
      }
    }
    return key?.key === undefined ? (cell as SumCell) : keyedCell(key.key, cell, at, input, from);
  };
  /** Whether the definition a cell's value comes from carries its own `$extensions`, and not the ones another definition of the token gives it by falling through. */
  const definesKey = ({ modifier, context }: CellAt): boolean => {
    const extensions = contexts?.chains.$extensions;
    if (!extensions || modifier === undefined) return true;
    const link = extensions.links.find((candidate) => candidate.modifier === modifier);
    const step = link?.steps[context as string];
    // A step that carries the base to a context that defines nothing says so.
    return step !== undefined && 'value' in step && !step.base;
  };
  /** What a cell that Figma cannot hold is written as instead: the value its key names, checked like any reference. Throws, naming the token and the context. */
  const keyedCell = (key: unknown, own: SumCell | undefined, at: CellAt, input: ResolverInput, from: string): SumCell => {
    const where = `"${path}"${at.modifier === undefined ? '' : ` in ${at.modifier}=${at.context}`}`;
    // A reference to a variable follows the modes, so it never takes a key of its own: one the cell only inherits says nothing about it.
    if (own !== undefined && own.kind === 'reference' && aliasesVariable(own) && unholdable(own.value)) {
      if (!definesKey(at)) return own;
      throw new Error(
        `${where} has a figma.value, but it is a reference to "${own.to}", which Figma holds as a variable; remove the key, so that it follows the modes.`,
      );
    }
    if (own !== undefined && own.kind !== 'link' && own.refused === undefined && !unholdable(own.value)) {
      // A key the cell only inherits from another definition of the token says nothing about this one.
      if (!definesKey(at)) return own;
      throw new Error(
        `${where} has a figma.value, but its value is one Figma can hold; remove the key, so that the value stays the one both outputs write.`,
      );
    }
    const said = `${where}: figma.value ${JSON.stringify(key)}`;
    let cell: SumCell;
    const target = wholeTarget(key);
    if (target !== undefined) {
      let value: unknown;
      try {
        value = resolver.valueAt(target, input);
      } catch (error) {
        throw new Error(`${said} cannot be resolved: ${reasonOf(error, dsName)}`);
      }
      const targetType = named.typeOf(target, named.at(refPath, at).mode);
      if (targetType !== type)
        throw new Error(
          `${said} is ${targetType ? `a ${targetType}` : 'not a token'}, and the token is ${type ? `a ${type}` : 'untyped'}.`,
        );
      cell = { kind: 'reference', to: `${dsName}.${target}`, from, value };
    } else {
      try {
        cell = { kind: 'value', value: normalizeTokenValue(type as string, key, refPath) };
      } catch (error) {
        throw new Error(`${said} is not a value of the token's type, ${type}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (unholdable(cell.value)) throw new Error(`${said} is a value Figma cannot hold either.`);
    return cell;
  };
  /** Whether a context of the modifier gives the token another value than `usual`. One where the core refuses the value does: its cell then says why. */
  const changes =
    (usual: unknown) =>
    ({ name: modifier, modes }: SumCollection): boolean =>
      modes.some((context) => {
        try {
          return JSON.stringify(resolver.valueAt(refPath, { [modifier]: context })) !== JSON.stringify(usual);
        } catch {
          return true;
        }
      });

  try {
    // No link: the base, in the base collection, or with a value for each context of the one modifier that changes what it is computed from.
    if (chain.links.length === 0) {
      const cell = cellFor(chain.base, refPath, {});
      const changing = cell.kind === 'value' && cell.computed ? modifiers.filter(changes(cell.value)) : [];
      const [home] = changing.length === 1 ? changing : [baseCollection];
      const cells =
        home === baseCollection
          ? new Map([['default', cell]])
          : new Map(
              home.modes.map((context) => [
                context,
                cellFor(chain.base, refPath, { [home.name]: context }, { modifier: home.name, context }),
              ]),
            );
      return withoutUnholdable({
        path,
        type,
        routing,
        variables: [
          {
            key: path,
            name,
            collection: home.name,
            codeSyntax: `var(${cssPropertyName(path)})`,
            cells,
          },
        ],
      });
    }

    // One link or a chain: the head (links[0], the last-winning modifier) under the token's name, each earlier link under `<path>--<modifier>`.
    const variables = chain.links.map((link, index): SumVariable => {
      const cells = new Map<string, SumCell>();
      for (const [context, step] of Object.entries(link.steps)) {
        if (out(link.modifier, context)) continue;
        if ('value' in step)
          cells.set(context, cellFor(step.value, link.path, { [link.modifier]: context }, { modifier: link.modifier, context }));
        else if ('fallThrough' in step) cells.set(context, { kind: 'link', to: `${dsName}.${step.fallThrough}` });
      }
      return {
        key: index === 0 ? path : `${dsName}.${link.path}`,
        name: index === 0 ? name : linkVariableName(refPath, link.modifier),
        collection: link.modifier,
        codeSyntax: index === 0 ? `var(${cssPropertyName(path)})` : `var(${cssLinkName(cssPropertyName(path), link.modifier)})`,
        cells,
      };
    });
    return withoutUnholdable({ path, type, routing, variables });
  } catch (error) {
    return unhomed(error instanceof Error ? error.message : String(error));
  }
}
