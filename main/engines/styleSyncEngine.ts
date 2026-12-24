import type { Resolver } from '@toghen/lib';
import type { TokenTypeConversionMap } from '../../shared/tokenTypeMap.js';
import { countSkipsByCause, type Operation, type SkipCounts, type StyleBinding, type SyncPlan } from '../../shared/operations.js';
import { getStamp, keepsNoStamp, type Stamp } from '../components/stamp.js';
import { getIndexedVariableByCollectionAndName, indexFigmaCollections, type IndexedVariable } from '../utils/figmaCollectionIndex.js';
import { fontStack, numbersEqual } from '../utils/figmaTokenAdapter.js';
import { chooseFamily, fallbackNote, listFonts, noFamilyReason, weightOf } from '../utils/fontStack.js';
import { flatMap } from '../utils/lists.js';
import { isPlainObject } from '../utils/shardedData.js';
import { editedFields, localStyles, reportOf, type StyleKind } from '../utils/tokenStamps.js';
import { toEffectStyleProps, toPaintStyleProps, toTextStyleProps } from '../utils/figmaStyleAdapter.js';
import { ownerOf, skippedTokens, tokenOfKey, unwritten } from '../utils/correspondence.js';
import { figmaCollectionNameFor, resolveSumModes, snapshotModes, type SnapshotToken } from '../utils/resolverModes.js';
import { closedBecause, standingOf } from '../utils/standing.js';
import { buildSum } from '../utils/sum.js';
import { leftOverNote, takenFromOthers } from '../utils/syncState.js';
import { referencePath } from '@toghen/lib';
import { tokenPathToVariableName } from '../utils/tokenPath.js';
import type { Pending } from '../../shared/components/steps.js';

export interface StylePlanSummary {
  total: number;
  creates: number;
  updates: number;
  skips: number;
  /** `skips` by cause: their sum is `skips`. */
  skipsByCause: SkipCounts;
  /** Styles Figma holds something else in than the last sync wrote: a subset of `skips`, as for variables. */
  drifted: number;
  warnings: number;
  /** Styles a person renamed, given their token's name again. */
  renames: number;
  /** Styles no token has any more, listed with `prune`. */
  breaking: number;
  [key: string]: number | SkipCounts;
}

export interface StylePlanOptions {
  /** Whether a style changed in Figma since the sync wrote it is written with the document's value, or left alone. */
  overwriteDrift?: boolean;
  /** A dry run's: the variables the same run's variable plan would create, counted as there. Only `variables` is read. */
  pending?: Pending;
  /** The styles no token has any more: counted in a note, listed too, or alone with their removals (`PlanOptions.prune`). */
  prune?: 'list' | 'remove';
}

interface IndexedStyle {
  id: string;
  style: BaseStyle;
  stamp?: Stamp;
  moved?: true;
}

interface StyleIndex {
  /** By kind and the token its stamp names. A copy is not among them. */
  byToken: Record<string, IndexedStyle>;
  byNameAndType: Record<string, IndexedStyle>;
  /** Every style Toghen wrote, with the token its stamp names. A copy is not among them. */
  ours: Array<{ style: BaseStyle; styleType: StyleKind; token: string }>;
  /** The copies a person made of a style Toghen wrote, each with the original and the token its stamp names. */
  copies: Array<{ copy: BaseStyle; of: BaseStyle; token: string }>;
}

function keyOf(styleType: StyleKind, name: string): string {
  return `${styleType}::${name}`;
}

/** A style is named as a variable is: the token path without the collection, `/` between groups. */
function tokenPathToStyleName(path: string): string {
  return tokenPathToVariableName(referencePath(path));
}

async function indexStyles(): Promise<StyleIndex> {
  const byToken: Record<string, IndexedStyle> = {};
  const byNameAndType: Record<string, IndexedStyle> = {};
  const ours: StyleIndex['ours'] = [];
  const copies: StyleIndex['copies'] = [];
  for (const { style, styleType, stamp, moved, copyOf } of await localStyles()) {
    const indexed: IndexedStyle = { id: style.id, style, ...(stamp ? { stamp } : {}), ...(moved ? { moved } : {}) };
    byNameAndType[keyOf(styleType, style.name)] = indexed;
    if (stamp?.is.token !== undefined) {
      byToken[keyOf(styleType, stamp.is.token)] = indexed;
      ours.push({ style, styleType, token: stamp.is.token });
    }
    const token = copyOf ? getStamp(copyOf)?.is.token : undefined;
    if (copyOf && token !== undefined) copies.push({ copy: style, of: copyOf, token });
  }
  return { byToken, byNameAndType, ours, copies };
}

/**
 * What Figma would report for the fields a style plan writes, in `reportOf`'s shape: the props, and every field a
 * binding can name bound to its variable or to nothing. Compared with what Figma reports by `holds`, it says whether
 * the document asks for something else than the style holds.
 *
 * A field `reported` already shows bound to its variable is asked for by the binding alone. The value it shows is the
 * variable's, which is not the document's where a person changed the variable and the variable plan keeps it.
 */
export function wantedOf(
  styleType: StyleKind,
  props: Record<string, unknown>,
  bindings: readonly StyleBinding[],
  reported: Record<string, unknown> = {},
): Record<string, unknown> {
  const bound = (fields: Record<string, BindableField>, index?: number) => {
    const aliases: Record<string, unknown> = {};
    for (const { field } of Object.values(fields)) {
      const binding = bindings.find((b) => b.field === field && (index === undefined || (b.index ?? 0) === index));
      aliases[field] = binding ? { type: 'VARIABLE_ALIAS', id: binding.variableId } : undefined;
    }
    return aliases;
  };
  type Shown = Record<string, unknown> & { boundVariables?: Record<string, unknown> };
  const follows = (field: string, aliases: Record<string, unknown>, shown: Shown): boolean =>
    aliases[field] !== undefined && holds(shown.boundVariables?.[field], aliases[field]);
  const asShown = (fields: Record<string, unknown>, aliases: Record<string, unknown>, shown: Shown): Record<string, unknown> => {
    const asked = { ...fields };
    for (const field of Object.keys(asked)) if (follows(field, aliases, shown)) asked[field] = shown[field];
    return asked;
  };
  if (styleType === 'TEXT') {
    const boundVariables = bound(TEXT_FIELDS);
    const face = (reported.fontName ?? {}) as Partial<FontName>;
    const { fontFamily, fontStyle, ...rest } = asShown(props, boundVariables, {
      ...reported,
      fontFamily: face.family,
      fontStyle: face.style,
    });
    const named = weightNamesFace && boundVariables.fontWeight !== undefined;
    // A bound weight picks the face among the family's upright ones.
    const weighed =
      follows('fontWeight', boundVariables, reported) && weightOf(fontStyle) !== undefined && weightOf(face.style) !== undefined;
    return {
      ...rest,
      fontName: { family: fontFamily, ...(named || weighed ? {} : { style: fontStyle }) },
      boundVariables,
    };
  }
  if (styleType === 'EFFECT') {
    // `offsetX` and `offsetY` bind the two halves of one field.
    const flat = ({ offset, ...effect }: Shown & { offset?: Vector }): Shown => ({ ...effect, offsetX: offset?.x, offsetY: offset?.y });
    const shown = (reported.effects ?? []) as Shown[];
    return {
      effects: (props.effects as Shown[]).map((effect, index) => {
        const boundVariables = bound(EFFECT_FIELDS, index);
        const { offsetX, offsetY, ...rest } = asShown(flat(effect), boundVariables, flat(shown[index] ?? {}));
        return { ...rest, ...('offset' in effect ? { offset: { x: offsetX, y: offsetY } } : {}), boundVariables };
      }),
    };
  }
  return props;
}

/**
 * Whether what Figma reports holds every field `wanted` names: numbers within float32's tolerance, as a variable's are
 * compared, lists item by item, and an object's other keys, which Figma adds (a paint's `visible`), left alone.
 */
export function holds(reported: unknown, wanted: unknown): boolean {
  if (typeof wanted === 'number') return typeof reported === 'number' && numbersEqual(reported, wanted);
  if (Array.isArray(wanted))
    return Array.isArray(reported) && reported.length === wanted.length && wanted.every((item, index) => holds(reported[index], item));
  if (isPlainObject(wanted)) {
    const object = isPlainObject(reported) ? reported : {};
    return Object.entries(wanted).every(([key, item]) => holds(object[key], item));
  }
  return reported === wanted;
}

/** The fields Figma reports otherwise than `wanted`; a text style's binding is named by the field it binds. */
function changedFields(reported: Record<string, unknown>, wanted: Record<string, unknown>): string[] {
  const differ = (held: unknown, asked: unknown): string[] =>
    Object.entries(asked as Record<string, unknown>)
      .filter(([field, value]) => !holds((held as Record<string, unknown> | undefined)?.[field], value))
      .map(([field]) => field);
  const fields = differ(reported, wanted);
  return flatMap(fields, (field) =>
    field === 'boundVariables' ? differ(reported[field], wanted[field]).map((bound) => `${bound} binding`) : [field],
  );
}

export function buildStyleProps(value: unknown, tokenType: string, styleType: 'TEXT' | 'EFFECT' | 'PAINT'): Record<string, unknown> {
  switch (styleType) {
    case 'TEXT':
      return toTextStyleProps(value) as unknown as Record<string, unknown>;
    case 'EFFECT':
      return toEffectStyleProps(value) as unknown as Record<string, unknown>;
    case 'PAINT':
      return toPaintStyleProps(value) as unknown as Record<string, unknown>;
    default:
      throw new Error(`Unsupported style mapping ${styleType} for token type ${tokenType}`);
  }
}

interface BindableField {
  field: string;
  type: VariableResolvedDataType;
}

/** A typography member → the text style field of the same name. */
const TEXT_FIELDS: Record<string, BindableField & { field: VariableBindableTextField }> = {
  fontFamily: { field: 'fontFamily', type: 'STRING' },
  fontStyle: { field: 'fontStyle', type: 'STRING' },
  fontWeight: { field: 'fontWeight', type: 'FLOAT' },
  fontSize: { field: 'fontSize', type: 'FLOAT' },
  letterSpacing: { field: 'letterSpacing', type: 'FLOAT' },
  lineHeight: { field: 'lineHeight', type: 'FLOAT' },
};

/**
 * Whether a bound weight names the style's face by itself, as FigCraft's does: in FigCraft's own spelling, with the
 * nearest face where the family has none of that weight, and in place of a bound `fontStyle`.
 */
let weightNamesFace = false;
export function nameFaceByWeight(on: boolean): void {
  weightNamesFace = on;
}

/** A shadow layer's member → the effect field it binds to. `blur` is Figma's `radius`. */
const EFFECT_FIELDS: Record<string, BindableField & { field: VariableBindableEffectField }> = {
  color: { field: 'color', type: 'COLOR' },
  offsetX: { field: 'offsetX', type: 'FLOAT' },
  offsetY: { field: 'offsetY', type: 'FLOAT' },
  blur: { field: 'radius', type: 'FLOAT' },
  spread: { field: 'spread', type: 'FLOAT' },
};

/**
 * Whether the variable's value means exactly what Figma reads in this field.
 *
 * A bound field reads the variable's number as the unit the field is already
 * in, so a unitless `1.5` bound to a PERCENT line height would read as 1.5%. And
 * a font stack is written to its variable as one joined string, which no font
 * is called. Those members keep their value. This is not warned about: each is
 * an ordinary way to author a token, and it would warn on every plan.
 */
function meansTheSame(member: string, _value: unknown, props: Record<string, unknown>): boolean {
  switch (member) {
    case 'lineHeight':
    case 'letterSpacing':
      return (props[member] as { unit?: string } | undefined)?.unit === 'PIXELS';
    default:
      return true;
  }
}

/**
 * The bindings a style's members can carry, and why any cannot.
 *
 * A member binds when it is one whole reference (`memberOf`), its field is
 * bindable, the unit rule holds, and the target's variable already exists with
 * the field's type. The style phase runs after the variable phase and cannot
 * create variables, so a missing one is a warning, not a plan step. A variable a
 * dry run's variable plan would create (`pendingType`) is not missing: the real
 * run binds it, and the dry run, with no id to bind, says nothing. One that no
 * sync will make (`neverMade`) is said to be so.
 */
function planBindings(
  path: string,
  token: SnapshotToken,
  styleType: 'TEXT' | 'EFFECT' | 'PAINT',
  props: Record<string, unknown>,
  variableFor: (to: string) => IndexedVariable | undefined,
  pendingType: (to: string) => VariableResolvedDataType | undefined,
  neverMade: (to: string) => string | undefined,
  endOf: (to: string) => string,
): { bindings: StyleBinding[]; warnings: string[] } {
  const bindings: StyleBinding[] = [];
  const warnings: string[] = [];

  for (const [at, to] of Object.entries(token.memberOf ?? {})) {
    let spec: BindableField | undefined;
    let index: number | undefined;

    if (styleType === 'TEXT') {
      spec = TEXT_FIELDS[at];
      if (spec && !meansTheSame(at, (token.value as Record<string, unknown>)[at], props)) continue;
    } else if (styleType === 'EFFECT') {
      // `'0.color'` in a list of layers, `'color'` in a single one.
      const address = /^(?:(\d+)\.)?([^.]+)$/.exec(at);
      spec = address ? EFFECT_FIELDS[address[2]] : undefined;
      index = Number(address?.[1] ?? 0);
    }
    // A `fontStyle` member names the face, so the weight is not bound where it would name another.
    if (!spec || (spec.field === 'fontWeight' && weightNamesFace && (token.value as Record<string, unknown>).fontStyle !== undefined))
      continue;

    // A part folded into its rest's variable has none of its own: what it refers to is bound.
    const end = endOf(to);
    const variable = variableFor(end);
    const type = variable?.resolvedType ?? pendingType(end);
    if (!type) {
      const why = neverMade(end);
      warnings.push(
        `"${path}.${at}" refers to "${to}", ` +
          (why
            ? `${why}, so the value is written instead of a binding.`
            : 'which has no variable yet; sync variables first, then styles, to bind it.'),
      );
      continue;
    }
    if (type !== spec.type) {
      warnings.push(
        `"${path}.${at}" refers to "${to}", but that variable is ${type} and the field ` +
          `takes ${spec.type}, so the value is written instead of a binding.`,
      );
      continue;
    }
    if (!variable) continue;

    bindings.push({ field: spec.field, variableId: variable.id, ...(index !== undefined ? { index } : {}) });
  }

  return { bindings, warnings };
}

export class StyleSyncEngine {
  /**
   * Plans the styles for the document's **default** mode.
   *
   * Figma styles genuinely have no modes, so one mode has to be chosen — but the
   * choice used to be `getPermutations()[0]`, which follows declaration order
   * and ignores `default`. A document declaring `contexts: {dark, light},
   * default: 'light'` therefore had every one of its styles built from the dark
   * theme, and said so in a warning naming "dark" as if that were intended.
   *
   * `collectionName` names the base collection, as in the variable plan; a
   * member's variable is looked for in the collection its token lives in
   * (`utils/sum.ts`), by its stamp, else by name.
   *
   * A style is found by its stamp, and by name only to adopt one, never one that
   * is another token's: an adopted style is written whole, whatever its stamp
   * says, since that receipt is not this token's. A stamped style whose fields Figma reports otherwise than the
   * receipt was changed in Figma: drift, kept and said unless `overwriteDrift`. One a person renamed is given its
   * token's name back before anything is written, drifted or not, as a variable is: a component file finds it by that name.
   */
  async buildPlan(
    resolver: Resolver,
    conversionMap: TokenTypeConversionMap,
    collectionName: string = figmaCollectionNameFor(resolver),
    options: StylePlanOptions = {},
  ): Promise<SyncPlan> {
    const operations: Operation[] = [];
    // Apart, since they all run first: a new style may take a name one of them frees.
    const renames: Operation[] = [];

    // The sum, as the variable plan reads it: the default mode is the defaults of every modifier.
    const resolution = resolveSumModes(resolver);
    const { defaultMode, modeNames } = resolution;
    const snapshot = snapshotModes(resolution).find((s) => s.modeName === defaultMode);
    if (!snapshot) {
      return { operations };
    }

    if (modeNames.length > 1) {
      const others = modeNames.filter((name) => name !== defaultMode);
      operations.push({
        kind: 'WARNING',
        message:
          `Figma styles have no modes, so these are built from the document's default ` +
          `mode "${defaultMode}". Values in ${others.join(', ')} are not represented; ` +
          `use variables for anything that has to change per mode. A member bound to a ` +
          `variable is the exception: it follows that variable's modes.`,
      });
    }

    const styleIndex = await indexStyles();
    const figmaIndex = await indexFigmaCollections();
    const sum = buildSum(resolver, collectionName, conversionMap);
    const standing = standingOf(sum, figmaIndex);
    // The head of the target's variables, as the variable plan links a token:
    // its stamp first, then the name in the collection the variable lives in, unless that is another token's variable.
    const variableFor = (to: string): IndexedVariable | undefined => {
      const head = sum.variableByKey.get(to);
      if (!head) return undefined;
      const home = standing.get(head.collection);
      // A collection nothing may be written to (see `closedBecause`) is not bound to either.
      if (!home || closedBecause(home)) return undefined;
      const named = home.existing && getIndexedVariableByCollectionAndName(figmaIndex, home.existing.id, head.name);
      return (
        figmaIndex.variablesByToken[head.key]?.find((stamped) => stamped.variableCollectionId === home.existing?.id) ??
        (named && ownerOf(named, head.key, sum, figmaIndex) === undefined ? named : undefined)
      );
    };

    // A variable the dry run's variable plan would create for the target, by the head's collection and name.
    const pendingType = (to: string): VariableResolvedDataType | undefined => {
      const head = sum.variableByKey.get(to);
      return head && options.pending?.variables.find((v) => v.collection === head.collection && v.name === head.name)?.type;
    };

    // Why no variable sync would make one for the target, where that is so: to sync first would be no help.
    const neverMade = (to: string): string | undefined => {
      // A part that is folded away has no variable, and is not its rest.
      const token = sum.partsOf.has(to) ? undefined : tokenOfKey(sum, to);
      if (token?.routing.kind !== 'variable') return 'which does not become a variable';
      return skippedTokens({ sum, standing, figmaIndex }).has(token.path) ? 'which the variable sync skips' : undefined;
    };

    // Read at the first text style, once: a plan without one never asks.
    let listed: Awaited<ReturnType<typeof listFonts>> | undefined;

    // The token each style name is built from, by kind: the first in the document.
    const pathOfName = new Map<string, string>();
    for (const [path, token] of snapshot.pathToToken) {
      const route = conversionMap[token.type];
      if (route?.target !== 'style' || !route.styleType) continue;
      const name = keyOf(route.styleType, tokenPathToStyleName(path));
      if (!pathOfName.has(name)) pathOfName.set(name, path);
    }

    /** The styles the plan takes by their names, and those of them it writes, by the token their stamps name until then. */
    const adopted = new Set<string>();
    const taken: { token: string }[] = [];
    /** The tokens the plan builds no style for: what an earlier sync wrote for one, of another kind, stays. */
    const skipped = new Set<string>();

    for (const [path, token] of snapshot.pathToToken) {
      const route = conversionMap[token.type];
      if (!route || route.target === 'skip') {
        operations.push({
          kind: 'SKIP',
          reason: `"${path}": unsupported token type ${token.type || 'none'}`,
          path,
          cause: 'unsupported-type',
        });
        continue;
      }

      // A variable's token is the variable plan's: this plan lists only the tokens it is for (ruling 11b).
      if (route.target === 'variable') continue;

      if (!route.styleType) {
        operations.push({
          kind: 'WARNING',
          message: `Missing styleType route for token type ${token.type}`,
          path,
        });
        continue;
      }

      const styleName = tokenPathToStyleName(path);
      // As two variables of one name in a collection are (`sum.ts`): a component file could not tell the styles apart.
      const first = pathOfName.get(keyOf(route.styleType, styleName));
      if (first !== path) {
        operations.push({
          kind: 'SKIP',
          reason:
            `"${path}" and "${first}" are both the ${route.styleType.toLowerCase()} style "${styleName}"; ` +
            `"${path}" is skipped. Rename one of them.`,
          path,
          cause: 'refused-routing',
          reported: true,
        });
        skipped.add(path);
        continue;
      }

      const stamped = styleIndex.byToken[keyOf(route.styleType, path)];
      if (stamped && stamped.style.name !== styleName) {
        renames.push({ kind: 'RENAME_STYLE', styleId: stamped.id, name: styleName, path });
        operations.push({
          kind: 'WARNING',
          message: `The style of "${path}" was renamed "${stamped.style.name}" in Figma; it is named "${styleName}" again.`,
          path,
        });
      }

      const named = styleIndex.byNameAndType[keyOf(route.styleType, styleName)];
      // The style of another token of the document, renamed in Figma to this one's name, is still that token's, and is
      // named back first: this one gets its own.
      const owner = named?.stamp?.is.token;
      const owned =
        owner !== undefined &&
        styleIndex.byToken[keyOf(route.styleType, owner)] === named &&
        pathOfName.get(keyOf(route.styleType, tokenPathToStyleName(owner))) === owner;
      const found = stamped ?? (owned ? undefined : named);
      const styleId = found?.id;
      if (found && !stamped) adopted.add(found.id);

      // References nested inside a composite value — a typography token's
      // fontFamily, a shadow's colour — are already expanded: @toghen/lib owns
      // reference resolution, and the snapshot holds resolved values.
      // A malformed value fails this one token, not the plan. The plugin does
      // not register the core's validators, so this is where bad input is met.
      let props: Record<string, unknown>;
      try {
        // The core's own refusal is the reason: it names the token, the mode and the member.
        if (token.refused !== undefined) throw new Error(token.refused);
        props = buildStyleProps(token.value, token.type, route.styleType);
      } catch (err) {
        // A skip naming the token, the mode the style is built from and the reason: the plan goes on.
        operations.push({
          kind: 'SKIP',
          reason: `"${path}" cannot be built in ${defaultMode}: ${err instanceof Error ? err.message : String(err)}`,
          path,
          cause: 'cannot-build',
        });
        skipped.add(path);
        continue;
      }

      // A stack is a fallback: the first family Figma lists with the style asked for. A later one is said, and
      // leaves the family unbound, since the variable holds the first.
      let fellBack = false;
      let faceless = false;
      const asked = { ...props };
      if (route.styleType === 'TEXT') {
        const stack = fontStack((token.value as Record<string, unknown>).fontFamily);
        listed ??= await listFonts();
        // A text style takes its weight from its font style: the token's `fontStyle`, else the family's face at its weight.
        const { fontWeight, fontStyle } = token.value as Record<string, unknown>;
        const weight = fontStyle === undefined ? weightOf(fontWeight) : undefined;
        const choice = chooseFamily(stack, props.fontStyle as string, listed, weight);
        if (!choice) {
          operations.push({ kind: 'SKIP', reason: noFamilyReason(path, stack), path, cause: 'no-font', reported: true });
          skipped.add(path);
          continue;
        }
        props.fontStyle = choice.style;
        asked.fontStyle = choice.style;
        if (choice.passedOver.length > 0) {
          fellBack = true;
          props.fontFamily = choice.family;
          // The first family's spelling of the weight is not known here: the style's own is taken where it is that
          // weight, or the Regular a family without one gets.
          const held = (stamped?.style as TextStyle | undefined)?.fontName.style;
          if (weight !== undefined && held !== undefined && (held === 'Regular' || weightOf(held) === weight)) asked.fontStyle = held;
          operations.push({ kind: 'WARNING', message: fallbackNote(path, choice), path });
        }
        faceless = fontWeight !== undefined && fontStyle === undefined && (weight === undefined || weightOf(choice.style) !== weight);
        if (faceless)
          operations.push({
            kind: 'WARNING',
            message: `"${path}.fontWeight" is ${String(fontWeight)}, and "${choice.family}" has no face of that weight listed, so the style is "${choice.style}".`,
            path,
          });
      }

      const { bindings, warnings } = planBindings(path, token, route.styleType, props, variableFor, pendingType, neverMade, sum.endOf);
      for (const message of warnings) {
        operations.push({ kind: 'WARNING', message, path });
      }
      const written = bindings.filter(
        ({ field }) => !(fellBack && field === 'fontFamily') && !(faceless && weightNamesFace && field === 'fontWeight'),
      );

      if (stamped) {
        const reported = reportOf(stamped.style);
        const edited = editedFields(stamped.style, stamped.stamp?.receipt ?? {});
        // What this machine would write, or what one with the first family would: two machines with different
        // fonts each leave the other's style alone.
        const agrees =
          holds(reported, wantedOf(route.styleType, props, written, reported)) ||
          holds(reported, wantedOf(route.styleType, asked, bindings, reported));
        const skips = agrees ? edited.length === 0 : edited.length > 0 && !options.overwriteDrift;
        // A style that moved records its own id on its next write; one the plan does not write is stamped on its own.
        if (skips && stamped.moved) operations.push({ kind: 'STAMP', target: 'style', id: stamped.id, path });
        if (agrees && edited.length === 0) {
          operations.push({ kind: 'SKIP', reason: 'unchanged', path, cause: 'unchanged' });
          continue;
        }
        if (!agrees && edited.length > 0 && !options.overwriteDrift) {
          operations.push({
            kind: 'SKIP',
            reason: 'drifted',
            cause: 'drifted',
            message:
              `Changed in Figma since the last sync (${edited.join(', ')}). Figma no longer holds what was written, so this is a ` +
              `local edit — it is left alone rather than overwritten; pass --overwrite-drift to write the document's value.`,
            path,
          });
          continue;
        }
      }

      if (styleId) {
        const other = stamped ? undefined : found.stamp?.is.token;
        if (other !== undefined) taken.push({ token: other });
        operations.push({
          kind: 'UPDATE_STYLE',
          styleId,
          props,
          tokenPath: path,
          ...(written.length > 0 ? { bindings: written } : {}),
          changes: changedFields(reportOf(found.style), wantedOf(route.styleType, props, written, reportOf(found.style))),
        });
      } else {
        operations.push({
          kind: 'CREATE_STYLE',
          styleType: route.styleType,
          name: styleName,
          props,
          tokenPath: path,
          ...(written.length > 0 ? { bindings: written } : {}),
        });
      }
    }

    // A person's copy of a style this document's sync wrote is left alone, and listed.
    const document = `${sum.dsName}.`;
    for (const { copy, of, token } of styleIndex.copies) {
      if (token.startsWith(document))
        operations.push({
          kind: 'SKIP',
          reason: `"${copy.name}" (${copy.id}) is a copy of Toghen's "${of.name}", left alone`,
          path: token,
          cause: 'copy',
          reported: true,
        });
    }

    // As a variable is left over (`variableSyncEngine.ts`): no token of the default mode has a style of this kind. One whose
    // token only another context defines is not: the token is there. Nor is one whose token is skipped here, or by the variable plan. A document with no token says nothing: a mistake, more often than a wish.
    const isStyleOf = (token: string, styleType: StyleKind): boolean => {
      const held = snapshot.pathToToken.get(token);
      return held ? conversionMap[held.type]?.styleType === styleType : sum.tokenByPath.has(token);
    };
    const kept = unwritten({ sum, standing, figmaIndex });
    const left =
      sum.tokens.length === 0
        ? []
        : styleIndex.ours.filter(
            ({ style, styleType, token }) =>
              token.startsWith(document) && !adopted.has(style.id) && !isStyleOf(token, styleType) && !skipped.has(token) && !kept(token),
          );
    const removals = flatMap(left, ({ style, styleType, token }): Operation[] => {
      const copies = styleIndex.copies.filter(({ of }) => of.id === style.id).map(({ copy }) => copy);
      return [
        {
          kind: 'BREAKING',
          message: `The ${styleType.toLowerCase()} style "${style.name}" has no token any more; it is removed at the end of the run${copies.length > 0 ? `; ${keepsNoStamp(copies)}` : ''}.`,
        },
        {
          kind: 'DELETE_STYLE',
          styleId: style.id,
          styleName: style.name,
          tokenPath: token,
          ...(copies.length > 0 ? { strip: copies.map((copy) => copy.id) } : {}),
        },
      ];
    });
    if (options.prune === 'remove') return { operations: removals };

    operations.push(...takenFromOthers('style', taken, sum.dsName));
    operations.push(...leftOverNote('style', left.length, options.prune === 'list'));
    if (options.prune === 'list') operations.push(...removals.filter((op) => op.kind === 'BREAKING'));

    return { operations: [...renames, ...operations] };
  }

  summarizePlan(operations: Operation[]): StylePlanSummary {
    return {
      total: operations.length,
      creates: operations.filter((op) => op.kind === 'CREATE_STYLE').length,
      updates: operations.filter((op) => op.kind === 'UPDATE_STYLE' || op.kind === 'STAMP').length,
      skips: operations.filter((op) => op.kind === 'SKIP').length,
      skipsByCause: countSkipsByCause(operations),
      drifted: operations.filter((op) => op.kind === 'SKIP' && op.reason === 'drifted').length,
      warnings: operations.filter((op) => op.kind === 'WARNING').length,
      renames: operations.filter((op) => op.kind === 'RENAME_STYLE').length,
      breaking: operations.filter((op) => op.kind === 'BREAKING').length,
    };
  }
}
