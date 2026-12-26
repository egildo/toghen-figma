/**
 * Makes Figma agree with a component file: resolve, snapshot, diff, apply.
 *
 * `desired` is a component file already read, validated and expanded
 * (`file.ts` does that, from the file's text). Everything the members name is
 * addressed by name and resolved here, and a name that does not resolve stops the
 * run before its first write: the plugin does not roll back, so the engine
 * checks everything it can foresee first.
 *
 * Run one file at a time against a Figma file: two interleave.
 */

import { diff, diffArtboard, type Receipts } from '../../shared/components/diff.js';
import type { GridPlacement, Layer, Value } from '../../shared/components/model.js';
import type { Desired, Report, RunOptions, Step } from '../../shared/components/steps.js';
import { applyCreateArtboard, applyCreateSet, meets, shownDefault, type Applied, type AppliedArtboard } from './apply.js';
import { noteTouched, pageOf } from './endOfRun.js';
import { ComponentRunError } from './errors.js';
import { alphaMovedOf, expectedOf, type Wiring } from './receipt.js';
import { bindAlpha, plannedValueLines } from './fieldWriter.js';
import { preferredOf, resolve, type Resolved } from './resolve.js';
import { copiesFinder, keepsNoStamp, outermost, stampOn, updateStamp } from './stamp.js';
import { applyArtboardUpdate, applyUpdate, keepsChildren, type Updated, type UpdatedArtboard } from './update.js';
import { builtNode, takeArtboardSnapshot, takeSnapshot } from './snapshot.js';
import { fingerprintOf } from './fingerprint.js';
import { getState } from '../runtimeState.js';
import { documentNameOf } from '../utils/resolverModes.js';

const refusal = (step: Step): step is Extract<Step, { kind: 'REFUSE_FOREIGN' }> => step.kind === 'REFUSE_FOREIGN';

/** What writes a run's steps into another file than Figma's: the command line's FigCraft target (`cli/figcraftApply.ts`). */
export interface ComponentWriter {
  createSet(step: Extract<Step, { kind: 'CREATE_SET' }>, resolved: Resolved): Promise<Applied>;
  update(setId: string, steps: Step[], desired: Desired, resolved: Resolved): Promise<Updated>;
  createArtboard(step: Extract<Step, { kind: 'CREATE_ARTBOARD' }>, resolved: Resolved): Promise<AppliedArtboard>;
  updateArtboard(frameId: string, steps: Step[], desired: Desired, resolved: Resolved): Promise<UpdatedArtboard>;
  /** What the plan needs that this writer does not build, one line each: a run, a dry run included, stops on any. */
  refuses(desired: Desired, steps: Step[], resolved: Resolved): string[];
  /** Whether a paint bound to a colour takes the colour's alpha too (`bindAlpha`). */
  bindsAlpha?: boolean;
}

let writer: ComponentWriter | undefined;

/** Sends every run's steps to `next` instead of Figma's API; `undefined` puts Figma's back. */
export function writeComponentsWith(next: ComponentWriter | undefined): void {
  writer = next;
  bindAlpha(next?.bindsAlpha ?? false);
}

/** Stops the run, before it writes or reports a plan, when the writer cannot build what the plan needs. */
function refuseUnbuilt(desired: Desired, steps: Step[], resolved: Resolved): void {
  const lines = writer?.refuses(desired, steps, resolved) ?? [];
  if (lines.length > 0) throw new ComponentRunError(`will not build "${desired.component.name}": nothing was written`, lines);
}

/**
 * What Figma's own writer does not build. A preferred value by name: Figma takes preferred values by published key, and
 * whether it takes a resolved component's key, a local one's included, waits for a measurement in the desktop app. Two
 * layers in one cell of a grid, which FigCraft holds and Figma throws at (typed). A size below 0.01, which Figma throws
 * at too, and FigCraft takes and rounds to two decimals, which its own writer refuses (measured 24 December 2026,
 * 0.21.0). `maxLines` on a text that does not end in an ellipsis, which Figma drops with no error (measured §14).
 */
function refusedInFigma(desired: Desired): string[] {
  const lines: string[] = [];
  for (const property of desired.component.properties) {
    const named = preferredOf(property).find((value) => 'name' in value) as { loc?: { line: number } } | undefined;
    if (named)
      lines.push(
        `"${desired.component.name}": the preferred values of "${property.name}" by name are not written in Figma until measured in the desktop app; name them by key${named.loc ? ` (line ${named.loc.line})` : ''}`,
      );
  }
  const say = (layer: Layer, field: string, what: string): void => {
    const loc = layer.fieldLoc?.[field] ?? layer.loc;
    lines.push(`"${desired.component.name}": ${what}${loc ? ` (line ${loc.line})` : ''}`);
  };
  const check = (layer: Layer): void => {
    const what = `${layer.kind} "${layer.address}"`;
    for (const field of ['width', 'height']) {
      const size = layer.fields[field] as Value | undefined;
      if (size?.kind === 'literal' && (size.value as number) < 0.01)
        say(layer, field, `${what} has ${field}=(literal)${size.value}, and Figma holds no size below 0.01`);
    }
    if (layer.fields.maxLines !== undefined && (layer.fields.textTruncation as { value?: unknown } | undefined)?.value !== 'ENDING')
      say(layer, 'maxLines', `${what} has maxLines, which Figma drops without textTruncation=ENDING`);
    const cells = layer.children.map(({ fields }) => fields.grid && { rowSpan: 1, columnSpan: 1, ...(fields.grid as GridPlacement) });
    layer.children.forEach((child, index) => {
      const cell = cells[index];
      const first = cell && layer.children.find((_, at) => at < index && meets(cells[at]!, cell));
      if (first)
        say(
          child,
          'grid',
          `${first.kind} "${first.address}" and ${child.kind} "${child.address}" share a cell of the GRID "${layer.address}", and Figma holds one layer in a cell`,
        );
    });
    layer.children.forEach(check);
  };
  for (const member of desired.members) check(member.tree);
  // A layer that several members share is said once.
  return [...new Set(lines)];
}

/** Stops a real run whose plan holds a step it refuses. A dry run says it (`describe`). */
function stopOnRefusal(name: string, steps: Step[]): void {
  const lines = steps.filter(refusal).map((step) => step.message);
  if (lines.length > 0) throw new ComponentRunError(`will not build "${name}": nothing was written`, lines);
}

/** What a plan says about what it leaves alone, what it overwrites and what it breaks, for the report. */
function describe(steps: Step[]): Pick<Report, 'notes' | 'breaking' | 'warnings' | 'drifted'> {
  const notes: string[] = [];
  const breaking: string[] = [];
  const warnings: string[] = [];
  let drifted = 0;
  for (const step of steps) {
    if (step.kind === 'LEAVE') notes.push(step.message);
    if (step.kind === 'LEAVE' && step.what === 'drift') drifted++;
    // A real run stops at a refusal, so a dry run says it.
    if (step.kind === 'OVERWRITE' || refusal(step)) warnings.push(step.message);
    if ('breaks' in step && step.breaks) breaking.push(step.breaks);
  }
  return { notes, breaking, warnings, ...(drifted > 0 ? { drifted } : {}) };
}

/**
 * Each step that deletes a node names the person's copies of it, and of what is in it, whose stamps it strips once it
 * runs; its own row says so (decisions, *A copy whose original Toghen removes*). A copy is named by the first step that
 * removes what it copies, so a layer deleted inside another is said once.
 */
async function withStrips(steps: Step[]): Promise<void> {
  let copiesOf: ReturnType<typeof copiesFinder> | undefined;
  // A layer the file moved out of one it removes stays, and what is in it goes by steps of its own.
  const moved = new Set<string>();
  for (const step of steps) if (step.kind === 'MOVE_LAYER') moved.add(step.nodeId);
  const named = new Set<string>();
  for (const step of steps) {
    if (step.kind !== 'DELETE_MEMBER' && step.kind !== 'DELETE_LAYER' && step.kind !== 'REPLACE_LAYER') continue;
    const node = (await figma.getNodeByIdAsync(step.kind === 'DELETE_MEMBER' ? step.memberId : step.nodeId)) as SceneNode | null;
    if (!node) continue;
    copiesOf ??= copiesFinder();
    const copies = copiesOf(node, step.kind !== 'REPLACE_LAYER' || !keepsChildren(step.layer, node), moved).filter(
      (copy) => !named.has(copy.id),
    );
    if (copies.length === 0) continue;
    for (const copy of copies) named.add(copy.id);
    step.strip = copies.map((copy) => copy.id);
    const said = keepsNoStamp(outermost(copies));
    if (step.breaks) step.breaks = `${step.breaks}; ${said}`;
    else if (step.kind === 'DELETE_LAYER') step.message = `removes "${step.address}"; ${said}`;
  }
}

/** What the diff compares each layer's receipt with: the receipt the file's value would leave. */
const receiptsOf = (resolved: Resolved, wiring: Wiring, options: RunOptions): Receipts => ({
  expected: (layer) => expectedOf(layer, resolved, wiring),
  alphaMoved: (layer, existing) => alphaMovedOf(layer, existing, resolved),
  component: (ref) => resolved.componentSource(ref),
  preferred: (value) => {
    const node = resolved.preferred(value);
    return node ? { type: value.type, key: node.key } : value;
  },
  defaultComponent: (ref) => {
    try {
      return resolved.component(ref).id;
    } catch (_missing) {
      // A component the run cannot find is said by the write that needs it; here it only means the default is set again.
      return undefined;
    }
  },
  ...(options.overwriteDrift ? { overwriteDrift: true } : {}),
});

/** Tells the end of the run which page a set or an artboard is on, the run's page for one yet to be made. */
async function noteSet(existingId: string | undefined, page: PageNode): Promise<void> {
  const node = existingId === undefined ? null : await figma.getNodeByIdAsync(existingId);
  noteTouched(node ? pageOf(node) : page);
}

/**
 * Applies an update to the set or the artboard `id`. One that fails partway leaves it half-written, which the
 * fingerprint of the run before no longer describes: it goes, so the next run reads it whole even when told to skip.
 */
async function updating<T>(id: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    try {
      const node = await figma.getNodeByIdAsync(id);
      // An empty fingerprint is none: the stamp keeps no fingerprint.
      if (node) updateStamp(node as SceneNode, { fingerprint: '' });
    } catch (_unread) {
      // The fingerprint is for the next run; the step's own error is the one to report.
    }
    throw error;
  }
}

export async function run(desired: Desired, options: RunOptions = {}): Promise<Report> {
  // A real run builds against what is in the file. A name only a plan said would exist would be a binding to nothing.
  if (options.pending && !options.dryRun) {
    throw new ComponentRunError(`will not build "${desired.component.name}": nothing was written`, [
      'pending names are for a dry run: a real run resolves against what the file holds, and the steps before it have made those names',
    ]);
  }
  if (!writer) {
    const refused = refusedInFigma(desired);
    if (refused.length > 0) throw new ComponentRunError(`will not build "${desired.component.name}": nothing was written`, refused);
  }
  // Under dynamic-page access a page's contents are not there until it is loaded, and the snapshot reads every page.
  // Page by page, not loadAllPagesAsync(): a measured choice, and it loads only what the snapshot reads.
  // The searches then run page by page too (findInEveryPage): the plugin may not search the document itself.
  for (const page of figma.root.children) await page.loadAsync();

  const resolved = await resolve(desired, options);
  // What this run would write, hashed: a set or an artboard whose stamp holds the same is left unread when the run
  // was told to skip what has not changed, and a real run that finishes one stamps it (`finish`).
  const fingerprint = await fingerprintOf(desired, resolved, options.page);
  const { resolver } = getState();
  const document = resolver && !options.noDocument ? documentNameOf(resolver) : undefined;
  if (options.skipUnchanged && fingerprint !== undefined) {
    const built = await builtNode(desired);
    const held = built && stampOn(built);
    // One that does not record this document is read once more, and the run that finishes it records it.
    if (built && held?.fingerprint === fingerprint && (document === undefined || held.document === document))
      return {
        ...(desired.artboard ? { artboard: true as const } : {}),
        dryRun: !!options.dryRun,
        steps: [],
        setId: built.id,
        created: [],
        updated: [],
        deleted: [],
        pending: [],
        ...describe([]),
        unchanged: true,
      };
  }
  const finish = async (id: string | undefined): Promise<void> => {
    const node = id === undefined || fingerprint === undefined ? null : await figma.getNodeByIdAsync(id);
    if (node) updateStamp(node as SceneNode, { fingerprint, ...(document !== undefined ? { document } : {}) });
  };
  if (desired.artboard) return runArtboard(desired, resolved, options, finish);
  const snapshot = await takeSnapshot(desired.component.name);
  const wiring: Wiring = {
    keys: new Map((snapshot.set?.definitions ?? []).map((definition) => [definition.name, definition.key])),
    defaults: new Map(),
  };
  for (const property of desired.component.properties) {
    if (property.type !== 'BOOLEAN' && property.type !== 'TEXT') continue;
    try {
      wiring.defaults.set(property.name, shownDefault(resolved, property));
    } catch (_pending) {
      // A default's variable a dry run only expects: a field wired to it reads as moved, and is written.
    }
  }
  const steps = diff(desired.members, desired.component, snapshot, receiptsOf(resolved, wiring, options));
  await withStrips(steps);
  refuseUnbuilt(desired, steps, resolved);
  const report: Report = {
    dryRun: !!options.dryRun,
    steps,
    created: [],
    updated: [],
    deleted: [],
    pending: resolved.pending,
    ...describe(steps),
  };
  report.notes.push(...resolved.notes);

  if (options.dryRun) {
    // What the run would write as a value is said before it runs (R10).
    report.warnings.push(...plannedValueLines(desired.component.name, resolved, steps));
    await noteSet(snapshot.set?.id, resolved.page);
    return report;
  }

  stopOnRefusal(desired.component.name, steps);

  // Breaking steps are listed in a dry run and a gate in a real one: only someone who read them and said so takes them.
  if (report.breaking.length > 0 && !options.allowBreaking) {
    throw new ComponentRunError(
      `will not change "${desired.component.name}": ${report.breaking.length} step${report.breaking.length === 1 ? '' : 's'} would break instances, and nothing was written; pass --allow-breaking to take ${report.breaking.length === 1 ? 'it' : 'them'}`,
      report.breaking,
    );
  }

  const create = steps.find((step): step is Extract<Step, { kind: 'CREATE_SET' }> => step.kind === 'CREATE_SET');
  if (create) {
    const applied = await (writer ? writer.createSet(create, resolved) : applyCreateSet(create, resolved));
    report.setId = applied.setId;
    noteTouched(resolved.page, applied.setId);
    report.created.push(...applied.created);
    report.warnings.push(...applied.warnings);
  } else if (snapshot.set) {
    const setId = snapshot.set.id;
    const applied = await updating(setId, () =>
      writer ? writer.update(setId, steps, desired, resolved) : applyUpdate(setId, steps, desired, resolved),
    );
    report.setId = snapshot.set.id;
    await noteSet(snapshot.set.id, resolved.page);
    report.created.push(...applied.created);
    report.updated.push(...applied.updated);
    report.deleted.push(...applied.deleted);
    report.warnings.push(...applied.warnings);
  }
  await finish(report.setId);
  return report;
}

/**
 * An artboard: snapshot its frame by stamp, plan the difference, and apply it.
 *
 * The gates are the set's: a layer the file stopped producing is removed, which is a breaking step, so a real run
 * that has one stops before its first write unless it was told to take it. A layer without our stamp is never touched.
 */
async function runArtboard(
  desired: Desired,
  resolved: Resolved,
  options: RunOptions,
  finish: (id: string | undefined) => Promise<void>,
): Promise<Report> {
  const [member] = desired.members;
  const snapshot = await takeArtboardSnapshot(member.name);
  const steps = diffArtboard(member, snapshot, receiptsOf(resolved, { keys: new Map(), defaults: new Map() }, options));
  await withStrips(steps);
  refuseUnbuilt(desired, steps, resolved);
  const report: Report = {
    artboard: true,
    dryRun: !!options.dryRun,
    steps,
    created: [],
    updated: [],
    deleted: [],
    pending: resolved.pending,
    ...describe(steps),
  };
  report.notes.push(...resolved.notes);
  if (options.dryRun) {
    report.warnings.push(...plannedValueLines(member.name, resolved, steps));
    await noteSet(snapshot.artboard?.id, resolved.page);
    return report;
  }

  stopOnRefusal(member.name, steps);
  if (report.breaking.length > 0 && !options.allowBreaking) {
    throw new ComponentRunError(
      `will not change "${member.name}": ${report.breaking.length} step${report.breaking.length === 1 ? '' : 's'} would remove layers, and nothing was written; pass --allow-breaking to take ${report.breaking.length === 1 ? 'it' : 'them'}`,
      report.breaking,
    );
  }

  const create = steps.find((step): step is Extract<Step, { kind: 'CREATE_ARTBOARD' }> => step.kind === 'CREATE_ARTBOARD');
  if (create) {
    const applied = await (writer ? writer.createArtboard(create, resolved) : applyCreateArtboard(create, resolved));
    report.setId = applied.frameId;
    noteTouched(resolved.page, applied.frameId);
    report.created.push(...applied.created);
    report.warnings.push(...applied.warnings);
  } else if (snapshot.artboard) {
    report.setId = snapshot.artboard.id;
    // A run with nothing to change does not even switch pages.
    if (!steps.some((step) => step.kind !== 'LEAVE' && step.kind !== 'OVERWRITE')) {
      await finish(report.setId);
      return report;
    }
    const frameId = snapshot.artboard.id;
    const applied = await updating(frameId, () =>
      writer ? writer.updateArtboard(frameId, steps, desired, resolved) : applyArtboardUpdate(frameId, steps, desired, resolved),
    );
    await noteSet(snapshot.artboard.id, resolved.page);
    report.created.push(...applied.created);
    report.updated.push(...applied.updated);
    report.deleted.push(...applied.deleted);
    report.warnings.push(...applied.warnings);
  }
  await finish(report.setId);
  return report;
}
