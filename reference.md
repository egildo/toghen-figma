# @toghen/figma — Reference

> **Audience:** developers and contributors.
> For the user manual, see [guide.md](https://codeberg.org/Toghen/figma/src/branch/main/guide.md).
> For architecture and internals, see [specs.md](https://codeberg.org/Toghen/figma/src/branch/main/specs.md).

---

## Contents

- [Words used here](#words-used-here)
- [Message protocol](#message-protocol)
  - [UI → Main (Requests)](#ui-main-requests)
  - [Main → UI (Responses)](#main-ui-responses)
  - [The payload shapes](#the-payload-shapes)
  - [Document state and sync state are different questions](#document-state-and-sync-state-are-different-questions)
  - [The load](#the-load)
  - [The token graph](#the-token-graph)
  - [What the selection is bound to](#what-the-selection-is-bound-to)
  - [Bound layers](#bound-layers)
  - [The window's two sizes](#the-window-s-two-sizes)
  - [Templates kept in the file](#templates-kept-in-the-file)
  - [The lock](#the-lock)
  - [Recently loaded design systems](#recently-loaded-design-systems)
  - [Coverage rules](#coverage-rules)
  - [The check before a run](#the-check-before-a-run)
  - [The end of a run](#the-end-of-a-run)
  - [Running from the command line](#running-from-the-command-line)
- [The command line: `toghen-figma`](#the-command-line-toghen-figma)
  - [The entry](#the-entry)
  - [Commands](#commands)
  - [Options](#options)
  - [A mistake in the command line](#a-mistake-in-the-command-line)
  - [Order of component steps](#order-of-component-steps)
  - [A run](#a-run)
  - [Into FigCraft](#into-figcraft)
  - [Headless](#headless)
  - [Libraries in Figma](#libraries-in-figma)
  - [Libraries in FigCraft](#libraries-in-figcraft)
- [Operation types](#operation-types)
  - [Variable sync operations](#variable-sync-operations)
  - [Style sync operations](#style-sync-operations)
  - [Binding operations](#binding-operations)
  - [Plan-only operations](#plan-only-operations)
  - [Plan consistency](#plan-consistency)
  - [Drift](#drift)
  - [One comparison, two readers — `main/utils/correspondence.ts`](#one-comparison-two-readers-main-utils-correspondence-ts)
  - [Correspondence states](#correspondence-states)
  - [Operation summary](#operation-summary)
  - [One row per thing that happened](#one-row-per-thing-that-happened)
- [Conventions JSON schema](#conventions-json-schema)
  - [Field reference](#field-reference)
  - [Pattern tokens](#pattern-tokens)
  - [Variable type values](#variable-type-values)
  - [Validation rules](#validation-rules)
- [Supported node properties](#supported-node-properties)
  - [Spacing & layout](#spacing-layout)
  - [Radius](#radius)
  - [Stroke & opacity](#stroke-opacity)
  - [Color](#color)
  - [Text](#text)
  - [Custom properties](#custom-properties)
- [Token type → Figma target map](#token-type-figma-target-map)
- [Figma token adapter](#figma-token-adapter)
  - [What an export is, and is not](#what-an-export-is-and-is-not)
  - [`toFigmaValue(value, type, unit?)` → Figma-compatible value](#tofigmavalue-value-type-unit-figma-compatible-value)
  - [`fromFigmaValue(figmaValue, type, resolveAliasName?)` → token-compatible value](#fromfigmavalue-figmavalue-type-resolvealiasname-token-compatible-value)
- [Figma style adapter](#figma-style-adapter)
- [Permutation utilities](#permutation-utilities)
- [Stamps on variables and styles](#stamps-on-variables-and-styles)
- [The stamp](#the-stamp)
- [Component files](#component-files)
  - [`readComponentFile(text, source?, inputs?): ComponentFile`](#readcomponentfile-text-source-inputs-componentfile)
  - [The model](#the-model)
  - [The field table](#the-field-table)
  - [The field writer](#the-field-writer)
  - [The file](#the-file)
  - [`readBlueprint(text, source?, inputs?): Blueprint`](#readblueprint-text-source-inputs-blueprint)
  - [`blueprintNeeds(blueprint): BlueprintNeeds`](#blueprintneeds-blueprint-blueprintneeds)
  - [`run(desired, options): Promise<Report>`](#run-desired-options-promise-report)

---

## Words used here

Each is said in full where the link goes. The component model's own words, component, part, modifier, are [lib's](https://codeberg.org/Toghen/lib/src/branch/main/model.md).

- **The sum**: the collections a document builds in Figma, one for its base and one per modifier and per folded part axis, whose modes add up instead of multiplying into every combination ([specs](https://codeberg.org/Toghen/figma/src/branch/main/specs.md#variables-per-modifier-the-sum)).
- **To fold**: to keep a part axis of the components, such as `state`, in a collection of its own with a mode per part, so that one variable carries every part. An axis that does not fold stays in the path, one variable per part ([Axis collections](#axis-collections-and-a-component-s-layout)).
- **A chain**: the variables of a token two or more modifiers define, each in one modifier's collection and pointing at the next. Each is a link; the last has the token's own name, the earlier ones `<path>--<modifier>` ([Variable sync operations](#variable-sync-operations)).
- **A stamp**: the mark Toghen keeps on each object it writes, saying what the object is, so that a run finds it again whatever its name ([The stamp](#the-stamp)).
- **A receipt**: the part of a stamp that holds, for each field Toghen wrote, a hash of what Figma reported right after. A field that reports something else since was changed by hand, which is drift ([Drift](#drift)).
- **A stray**: a stamped member of a component that is outside any set ([The end of a run](#the-end-of-a-run)).

---

## Message protocol

All messages between the UI thread and main thread follow this structure:

```typescript
{ type: string, payload?: any }
```

The main thread handles requests one at a time, in the order they came; `CANCEL_OPERATION` and `RESIZE_UI` run at once, beside the one in progress (`main/dispatcher.ts`).

### UI → Main (Requests)

| Message Type | Payload | Description |
|---|---|---|
| `LOAD_DOCUMENT` | `{ files: { path, text }[], entry: string \| string[], name?: string, overrides?: Overrides, dryRun?: boolean }` | Load through the core's `load` (see [*The load*](#the-load)): `entry` is a resolver document, one token file, or several in order, among `files`; `name` names a token file collection; `overrides` maps a `$ref` as written to the location to read instead. `dryRun`, sent by the command line's `--dry-run`, turns an older build's root record into stamps in memory only (`migrateRootRecord`) |
| `GET_DOCUMENT_STATE` | — | Ask what document is loaded, if any |
| `GET_SYNC_STATE` | — | Ask what **this file** records about having been synced |
| `INSPECT_CORRESPONDENCE` | — | Read Figma back and report where every token stands |
| `GET_TOKEN_GRAPH` | — | Ask for the loaded document's tokens as a graph: values per mode, what each points to and what points to it |
| `GET_RECENTS` | — | Ask which design systems this user loaded before |
| `LOAD_RECENT` | `{ key: string }` | Load one of them again, from its stored bundle. A key no longer in the list answers with the list as it is now (`RECENTS`) and an `ERROR`, `"<key>" is no longer in your recents. Load the file again.` |
| `FORGET_RECENT` | `{ key: string }` | Drop one entry from the list |
| `EXPORT_DOCUMENT` | `{ includeExtensions: boolean, contexts?: Record<string, string> }` | Export one combination's tokens to JSON: one context per modifier, each at its default when not named. Only that combination is resolved. An unknown modifier or context is an error |
| `LOAD_CONVENTIONS` | `{ json: string }` | Load a conventions JSON file |
| `GET_CONVENTIONS` | — | Ask how many conventions are loaded |
| `PLAN_VARIABLE_SYNC` | `{ collectionName?: string, allowBreaking?: boolean, overwriteDrift?: boolean, prune?: 'list' \| 'remove' }` | Generate variable sync plan. `allowBreaking` lets the plan carry the steps that lose something in Figma (a removed context's mode); `overwriteDrift` plans each drifted mode as a `SET_VARIABLE_VALUE` with the document's value, and reports no drift. `prune: 'list'` adds a `BREAKING` row for each variable of this document's sync that no token has any more; `prune: 'remove'` answers with those rows and a `DELETE_VARIABLE` for each, and nothing else. The screen sets none of them; the command line's `--allow-breaking`, `--overwrite-drift` and `--prune` do |
| `EXECUTE_VARIABLE_SYNC` | — | Execute variable sync plan. A plan that would leave a collection with more modes than Figma allows is an error before the first write: `Nothing was written: "hue" would hold 11 modes, and Figma allows 10. The mode "c9" has to go first, which loses its values: run toghen-figma with --allow-breaking, or delete the mode in Figma and plan again.` |
| `PLAN_STYLE_SYNC` | `{ collectionName?: string, overwriteDrift?: boolean, pending?: Pending, prune?: 'list' \| 'remove' }` | Generate style sync plan. `collectionName` is the base collection's name, the one `PLAN_VARIABLE_SYNC` was given, so a style's members are bound to the variables that plan put there; the document's name when absent. `overwriteDrift` plans a style changed in Figma since the sync wrote it as an `UPDATE_STYLE`, and reports no drift. `pending`, sent by a dry run, holds the variables its variable plan would create ([`Pending`](#run-desired-options-promise-report); only `variables` is read): a member that refers to one is checked for its type and planned with no binding, and no warning says the variable is missing. `prune` as for the variables, with a `DELETE_STYLE` for each style |
| `EXECUTE_STYLE_SYNC` | — | Execute style sync plan |
| `AUDIT_SELECTION` | `{ scope }` | Hold the bindings of every layer in scope, at any depth, against the conventions. Needs conventions loaded |
| `PLAN_SCAFFOLD` | `{ query, scope }` | Plan the variables the conventions name and the file has not, and their bindings, on the layers `query` matches. Needs conventions loaded. A new variable goes in the file's first local collection; in a file with none, in a new one named for the document (`resolved` with none loaded), with one mode, `default` |
| `EXECUTE_SCAFFOLD` | — | Execute scaffold plan |
| `PLAN_APPLY_BINDINGS` | `{ query, scope, nodeId?, property? }` | Plan binding-only operations, on variables the file has. Needs conventions loaded. With `nodeId`, only that node, and with `property` as well, only that property: the Apply pane's one-click **Bind** |
| `EXECUTE_APPLY_BINDINGS` | — | Execute apply-bindings plan |
| `PLAN_APPLY` | `{ tokens, field?, scope, kinds }` | Plan Apply: a token or a group's tokens on the layers of `kinds` (`'frames' \| 'instances' \| 'components'`) in `scope`. Answered by `PLAN_READY`, `planType: 'apply'`. See [Apply a token to layers](#apply-a-token-to-layers) |
| `EXECUTE_APPLY` | — | Execute the apply plan, through the field writer; no stamp is written |
| `READ_SELECTION_BINDINGS` | `{ scope }` | Read what the selected layers (or the page, or the file) are bound to, property by property |
| `SELECT_NODES` | `{ ids }` | Select these layers on the current page and bring them into view. Answered by the `SELECTION_CHANGED` the new selection raises; when none of them is on that page, by an `ERROR`, and the selection stays as it was |
| `COUNT_BOUND_LAYERS` | `{ variableName }` | Find the layers on the **current page** bound to the variables of that name |
| `GET_TEMPLATES` | — | Ask which component files are kept in this file |
| `KEEP_TEMPLATE` | `{ fileName, text, replaces? }` | Keep a component file or a blueprint in this file, under its component's name or its page's. A file that does not read is refused with its problems, and so is an artboard file, whose inputs only the command line gives. So is a blueprint whose name a kept component has, or a component whose name a kept blueprint has: `<file> was not kept: "<name>" is already kept from <other file>, and a blueprint and a component cannot share a name here. Forget that one first.` `replaces` names a kept template the file takes the place of, when its name differs |
| `FORGET_TEMPLATE` | `{ name }` | Stop keeping one |
| `PLAN_BUILD` | `{ name }` | Run a kept template's engine as a dry run. Answered by `COMPONENT_RUN` |
| `EXECUTE_BUILD` | `{ name, allowBreaking? }` | Run it for real. Answered by `COMPONENT_RUN`, then `TEMPLATES` |
| `GET_FIGMA_COLLECTIONS` | — | List existing Variable Collections |
| `GET_LOCK` | — | Ask for the lock (see [*The lock*](#the-lock)). Answered by `LOCK` |
| `DISCOVER_VARIABLES` | — | Match every variable the kept files bind against the enabled libraries' variables, by collection and name, and write the keys found. Answered by `PLAN_READY` (`planType: 'discovery'`), then `LOCK` |
| `LOCK_PICK` | `{ library }` | Write what the one selected layer holds from a library under `library`: an instance's component (its set, for a variant) and the layer's text and effect styles, each only when remote. Answered by `LOCK`, or `ERROR` with `INVALID_PICK` |
| `LOCK_FORGET` | `{ library }` | Drop a library's entry. Answered by `LOCK` |
| `SET_BUILD_OVERRIDES` | `{ overrides: Overrides }` | Replace Build's overrides map; an empty name or value is dropped, and an empty map removes it. Answered by `LOCK` |
| `LOOK_UP_NEEDS` | `{ name }` | Look up one kept blueprint's needs by the locator's dry pass, which imports and writes nothing (see [*The Build pane's look*](#the-build-pane-s-look)). Answered by `NEEDS`, or `ERROR` with `INVALID_TEMPLATE` when no blueprint of that name is kept |
| `PLAN_RELINK` | — | A dry build of every kept file, keeping only the swaps a relink would make and a line per library they import from. Answered by `PLAN_READY` (`planType: 'relink'`). Nothing executes it: each file's Build does |
| `LIBRARY_KEYS` | — | In a library file: its own keys and publish status (see [*The lock*](#the-lock), *From the library file*). Answered by `LIBRARY_KEYS_READ`. The command line sends it; the screen does not |
| `LOCK_WRITE` | `{ library: string; entry: LockedLibrary }` | In a target file: write `entry` as `library`'s, replacing that library's entry whole. Answered by `LOCK`, or `ERROR` with `INVALID_PICK` for an empty name or an entry not in `LockedLibrary`'s shape. The command line sends it |
| `GET_SELECTION` | — | Request current selection info |
| `RUN_COMPONENT` | `{ text, fileName, options, inputs? }` | Make Figma agree with one component file: the plugin reads the text, evaluates and checks it against the loaded design system, then runs the engine with the `RunOptions`. `inputs` is what an artboard file reads with `(input)`: the tokens of the document the command line resolved, nested by path, each leaf its resolved `$value`; a component file ignores it. The same entry a kept template's build uses (`main/components/file.ts`, `runComponentFile`). A problem is reported as `<fileName>:<line>:<column> <message>`. Sent by the command line |
| `CHECK_COMPONENTS` | `{ files: { fileName, text }[], names?, inputs?, dryRun?, allowBreaking?, prune?, noDocument? }` | Read and check every file, writing nothing ([The check before a run](#the-check-before-a-run)). Answered by `COMPONENTS_CHECKED`, or `ERROR` with every problem. Sent by the command line before it syncs anything |
| `FINISH_COMPONENTS` | `{ dryRun?, allowBreaking? }` | The end of a run, once, after its last component or artboard step: removes the strays when `allowBreaking`, and, when the check had `prune`, the sets and artboards no file declares, then restacks Toghen's sets and artboards on each page the run created or changed one on (`main/components/endOfRun.ts`, the rules in `shared/components/stack.ts`). With `dryRun` it only says, per page, which sets the restack at today's sizes would move and which were moved by hand. Answered by `COMPONENTS_FINISHED`. Sent by the command line, and by a template build from the screen |
| `CANCEL_OPERATION` | — | Abort the active operation; the plan is kept, so re-planning is the resume |
| `RESIZE_UI` | `{ width, height, remember? }` or `{ mode }` | Resize the plugin window. With a size, a drag of the grip; `remember` ends it and persists the size under the window's current mode. With `mode` (`narrow` or `wide`), the window switch: that mode's remembered size is applied and the mode is stored |

**`scope`** is a `QueryScope`, `type QueryScope = 'selection' | 'page' | 'file'`. `AUDIT_SELECTION`, `PLAN_SCAFFOLD`, `PLAN_APPLY_BINDINGS`, `PLAN_APPLY` and `READ_SELECTION_BINDINGS` take it.

**`query`** picks layers by name, among those in scope at any depth. It names layers; the Apply pane's query, sent as `tokens`, names tokens ([Apply a token to layers](#apply-a-token-to-layers)).

| `query` | What it matches |
|---|---|
| empty, or `**` | every layer |
| a text with no `*` | the layers whose whole name it is, as written: no other character is special |
| a text with `*` | the same, each `*` standing for any run of characters but `/` |

Where nothing matches, the plan is one `SKIP`, `no nodes matched query`.

### Main → UI (Responses)

| Message Type | Payload | Description |
|---|---|---|
| `DOCUMENT_LOADED` | `DocumentStatePayload & { report?: PlanPayload; changed?: string[] }` | A document was loaded. `report`, `planType: 'load'`, holds the load's rows, one per collision and per unused key of the map; absent when there are none. `changed` is there only when the document already loaded is loaded again (the same name, or, with no name, the same file): the paths of the tokens that changed, or that refer to one that did, at any distance, and of those added and removed. The screen takes them out of the Tokens pane's last look and keeps the rest |
| `DOCUMENT_STATE` | `DocumentStatePayload` | Answer to `GET_DOCUMENT_STATE`. `loaded: false` when there is none |
| `SYNC_STATE` | `SyncStatePayload` | What the file records about being synced |
| `CORRESPONDENCE` | `InspectionPayload` | Where every token stands, as of `checkedAt` |
| `TOKEN_GRAPH` | `TokenGraphPayload` | The document's tokens as a graph. Answers `GET_TOKEN_GRAPH`, and is posted after every `DOCUMENT_LOADED` |
| `RECENTS` | `RecentDocumentSummary[]` | Design systems this user loaded before, newest first |
| `DOCUMENT_EXPORTED` | `{ json, filename }` | Export ready for download |
| `CONVENTIONS_LOADED` | `{ count: number }` | Conventions loaded. A validation failure arrives as `ERROR` with code `INVALID_CONVENTIONS` |
| `PLAN_READY` | `PlanPayload`: `{ planType, operations, summary? }` | Plan ready for review, for any of the five planning commands, the rows of a discovery (`planType: 'discovery'`), and a relink plan (`planType: 'relink'`) |
| `OPERATION_PROGRESS` | `{ completed, total, currentLabel }` | Execution progress update |
| `OPERATION_COMPLETE` | `OperationSummary` | Execution completed |
| `AUDIT_RESULT` | `{ nodes: NodeAuditResult[] }` | What each layer in scope is bound to, against the conventions ([The audit's answer](#the-audit-s-answer)) |
| `SELECTION_BINDINGS` | `SelectionBindingsPayload` | Answer to `READ_SELECTION_BINDINGS` |
| `BOUND_LAYERS` | `{ variableName, ids, pageName }` | Answer to `COUNT_BOUND_LAYERS`: the bound layers on the current page |
| `WINDOW_MODE` | `{ mode }` | Which of the two remembered sizes the window is at, `narrow` or `wide`. Posted when the window opens and after the switch |
| `TEMPLATES` | `TemplatesPayload` | The kept component files, summarised. Answers `GET_TEMPLATES`, and follows every keep, forget and build |
| `FIGMA_COLLECTIONS` | `FigmaCollectionPayload[]` — `{ id, name, modes, variableCount }` | Variable Collections, their modes, and how many variables each holds |
| `LOCK` | `Lock` | The lock, as stored. Answers `GET_LOCK`, and follows every discovery, pick, forget, write and change of the overrides map |
| `NEEDS` | `NeedsPayload` | What a look found of one blueprint's needs, dated. Answers `LOOK_UP_NEEDS` |
| `LIBRARY_KEYS_READ` | `LibraryKeys` | What a library file says of its own keys. Answers `LIBRARY_KEYS` |
| `SELECTION_CHANGED` | `{ ids, names, count, pageId }` | Selection changed, or answered by `GET_SELECTION`. A change of page raises it too, and `pageId`, the page in view, says so |
| `COMPONENTS_FINISHED` | `{ removed: string[], moved: string[], notes: string[] }` | Answer to `FINISH_COMPONENTS`: one line for each thing removed, moved or noticed ([The end of a run](#the-end-of-a-run)) |
| `COMPONENTS_CHECKED` | `{ files: number, strays?: string[], orphans?: string[], undeclared?: string, kept?: string, taken?: string[] }` | Answer to `CHECK_COMPONENTS` when no file has a problem; otherwise it is an `ERROR` with `problems`. `files` is how many were checked. `strays`, the members outside any set, one breaking line each, and `orphans`, the sets and artboards no file declares (with `prune` only), are present when there are some; unless the check was for a dry run or `allowBreaking`, they are `problems` instead. `undeclared`, without `prune` only, is one note that counts and names the same sets and artboards; absent when there are none. `kept`, with `prune` and `noDocument` only, is one warning that counts and names those left alone because their stamps name a document. `taken` holds one warning for each other token document that built sets or artboards these files declare, which the run is about to take; absent when there are none, and with `noDocument` |
| `COMPONENT_RUN` | `{ component: string, report: CompactReport }` | Answer to `RUN_COMPONENT`: the engine's `Report` with each step summarised ([`CompactReport`](#the-report-over-the-socket)). A run the engine stopped arrives as `ERROR` with `problems` |
| `ERROR` | `{ message, code, commandType, problems? }` | Any command that could not complete. `problems` is present for `COMPONENT_RUN_FAILED`, every reason the engine stopped, and for `INVALID_TEMPLATE` from `KEEP_TEMPLATE`, every problem of the file: one per entry, with the headline in `message` |

> There is one `PLAN_READY` for all five planning commands (`PLAN_VARIABLE_SYNC`, `PLAN_STYLE_SYNC`, `PLAN_SCAFFOLD`, `PLAN_APPLY_BINDINGS`, `PLAN_APPLY`). It carries `planType`, which is what lets the shared result surface name what it is showing. No `SCAFFOLD_READY` or `APPLY_BINDINGS_READY` response exists.

### The payload shapes

```typescript
type ErrorCode = 'INVALID_DOCUMENT' | 'INVALID_CONVENTIONS' | 'NO_RESOLVER' | 'NO_PLAN' | 'FIGMA_API_ERROR' | 'COMPONENT_RUN_FAILED' | 'INVALID_TEMPLATE' | 'INVALID_PICK' | 'INVALID_QUERY';

interface ErrorPayload { message: string; code: ErrorCode; commandType: string; problems?: string[] }

interface DocumentStatePayload {
  loaded: boolean;              // false when there is no document; the rest is then placeholder
  name: string;
  description?: string;         // the document's root description
  tokenCount: number;
  modifiers: Record<string, string[]>;   // modifier name → its contexts
  modes: string[];              // the sum's modes: the defaults, then each other context on its own; never every combination
  modifierDefaults: Record<string, string>;   // modifier name → its default context; the export's controls start there
  defaultMode: string;          // the mode with no context chosen: the first of `modes`
  // version?, fileName?, composition?, styleCount, collections?: see *Document state and sync state are different questions*, below
}

interface PlanPayload { planType: 'variable_sync' | 'style_sync' | 'scaffold' | 'apply_bindings' | 'load' | 'discovery' | 'apply' | 'relink'; operations: Operation[]; summary?: PlanCounts }  // PlanCounts: see *Plan-only operations*

/** One shape, used twice: files in Load, Figma objects in Build. A name as written → what to use instead. */
type Overrides = Record<string, string>;
interface ProgressPayload { completed: number; total: number; currentLabel: string }
interface SelectionPayload { ids: string[]; names: string[]; count: number; pageId: string }  // pageId: the page in view
interface FigmaCollectionPayload { id: string; name: string; modes: Array<{ modeId: string; name: string }>; variableCount: number }  // how many local variables it holds

type CorrespondenceState = 'current' | 'drifted' | 'outdated' | 'absent' | 'adopted' | 'blocked' | 'not_inspected';
interface ModeReport { mode: string; present: boolean; documentValue: string | null; figmaValue: string | null; agrees: boolean | null }
interface TokenReport { path: string; type: string | null; state: CorrespondenceState; note?: string; variableName?: string; modes: ModeReport[] }
interface InspectionPayload { checkedAt: string; collectionName: string; tokens: TokenReport[]; counts: Record<CorrespondenceState, number> }
```

What each `ErrorCode` says:

| Code | When | Commands |
|---|---|---|
| `INVALID_DOCUMENT` | the document does not load, a recent asked for is no longer in the list, a modifier or context to export is unknown, or a look at Figma failed | `LOAD_DOCUMENT`, `LOAD_RECENT`, `EXPORT_DOCUMENT`, `INSPECT_CORRESPONDENCE` |
| `INVALID_CONVENTIONS` | the conventions file is refused ([Validation rules](#validation-rules)); or none is loaded, `Load conventions before …` | `LOAD_CONVENTIONS`; `AUDIT_SELECTION`, `PLAN_SCAFFOLD`, `PLAN_APPLY_BINDINGS` |
| `NO_RESOLVER` | the command needs a loaded design system and there is none | the two syncs' plans and executes, `PLAN_APPLY`, `INSPECT_CORRESPONDENCE`, `GET_TOKEN_GRAPH`, `EXPORT_DOCUMENT`, `DISCOVER_VARIABLES` |
| `NO_PLAN` | the plan last made is not the one this command executes, or there is none | every `EXECUTE_…` but `EXECUTE_BUILD` |
| `FIGMA_API_ERROR` | a command threw, whatever threw it; `Unknown command: <type>`; or the file refused to store a template or the lock | any |
| `COMPONENT_RUN_FAILED` | the check found problems, or the engine stopped a run; every reason is in `problems` | `CHECK_COMPONENTS`, `RUN_COMPONENT`, `PLAN_BUILD`, `EXECUTE_BUILD` |
| `INVALID_TEMPLATE` | a file cannot be kept, no template of that name is kept, or a blueprint was asked to build | `KEEP_TEMPLATE`, `PLAN_BUILD`, `EXECUTE_BUILD`, `LOOK_UP_NEEDS` |
| `INVALID_PICK` | the selected layer has nothing to pick, or the entry to write is not in the lock's shape | `LOCK_PICK`, `LOCK_WRITE` |
| `INVALID_QUERY` | Apply was given no token or group it can write, or a field that does not go with it | `PLAN_APPLY` |

#### The audit's answer

```typescript
interface NodeAuditResult { nodeId: string; nodeName: string; bindings: AuditedBinding[] }   // one per layer in scope; no bindings where no convention takes its type
interface ExpectedBinding {
  convention: PropertyConvention;   // the item of the conventions file: see *Field reference*
  variableName: string;             // its pattern, filled in for this layer
  property: string;
  exists: boolean;                  // a local variable of that name and of the convention's type is in the file
  variableId?: string;
  isBound: boolean;
}
interface AuditedBinding extends ExpectedBinding { status: 'missing_variable' | 'unbound' | 'ok' }
```

- `missing_variable`: no local variable of the expected name and type.
- `unbound`: there is one, and the property is not bound to it.
- `ok`: bound to it.

`PropertyConvention` is an item of the conventions file, with the fields of the [Field reference](#field-reference).

`SyncStatePayload` and `RecentDocumentSummary` follow below; `Operation` and `OperationSummary` are under [Operation types](#operation-types); the component shapes (`Component`, `Compact`, `RunOptions`, `CompactReport`) under [Component files](#component-files). The states of a `TokenReport` are explained under [Correspondence states](#correspondence-states).

### Document state and sync state are different questions

`DocumentStatePayload` describes the **JSON that was loaded**: its name,
description, token count, modifiers, mode names, and the mode it resolves to
with no context chosen. Five more fields say where it came from and let the Sync
pane say what the document would build in Figma without asking Figma anything:

```typescript
interface DocumentStatePayload {
  // …the fields above…
  version?: string;   // the system's own, as Resolver.getDeclaredVersion() reads it
  fileName?: string;  // the entry's file name, or its files' names in order (a recent keeps it)
  composition?: Composition; // what the load read and how; present whenever `loaded` is
  styleCount: number; // tokens the conversion map sends to a style rather than a variable
  /**
   * The collections the sum builds, base first, then one per modifier, then one
   * per folded part axis, each with its modes and how many variables would live in it. Absent when the sum
   * cannot be built (a modifier with no default); the plan says why.
   */
  collections?: Array<{ name: string; modifier?: string; axis?: true; modes: string[]; variableCount: number }>;
}
```

The screen matches `collections` by name against `FIGMA_COLLECTIONS`, whose
entries carry `variableCount`, to draw one row per collection: what the document
would build beside what the file holds. `loaded: false` says "there is no document".

### The load

`LOAD_DOCUMENT` calls `load(entry, { read, name, overrides })` from `@toghen/lib` ([its reference](https://codeberg.org/Toghen/lib/src/branch/main/reference.md)), with `read` a lookup among `files` by `path`. The plugin reads no file itself: a file that is not among them is the core's error, naming the reference and the document that holds it. So is a file that is there more than once, under one `path` with different texts; copies with one text are one file. The document `load` returns is built into a `Resolver`.

Every failure, the core's or the resolver's, is an `ERROR` with `INVALID_DOCUMENT` and the message as thrown: a file that is neither a resolver document nor a token file is named in the core's words (`… points to no group of tokens in "list.json"`, `… is not JSON`).

```typescript
interface Composition {
  form: 'resolver' | 'tokens';      // a resolver document, or token files wrapped in one
  entry: string | string[];         // as the load was given it
  reads: Array<{ ref: string; holder: string; location: string; overridden: boolean }>;  // LoadResult['reads']
  overrides?: { map: Overrides; hash: string; unused: string[] };  // present only when a map was given
  fromBundle?: true;                // loaded again from a recent's bundle; `reads` are those of the load that stored it
}
```

`form` is `resolver` when `entry` is one file whose JSON has a `resolutionOrder` array, the core's own test, and `tokens` otherwise. `fileName` is the entry's file name, or its files' names in order, joined by `, `.

**The load's rows.** `load` returns `collisions`: a token path two sources of one set, or of one modifier context, both give a `$value`. Each is one operation in `DOCUMENT_LOADED`'s `report` (`planType: 'load'`), and each key of the map that matched no reference is one more:

| What | Operation |
|---|---|
| A collision whose values differ | `WARNING`, `path` the token path, `message`: `Given a value by "<file>", "<file>" in set "<set>"; the last wins.` (or `in context "<context>" of modifier "<modifier>"`) |
| A collision whose values are equal as written | `NOTE`, `message`: `<path> is given the same value by "<file>", "<file>" in …` |
| An unused key of the map | `WARNING`, `message`: `The overrides map's key "<key>" matched no reference, so nothing was read in its place.` |

The rows ride on `DOCUMENT_LOADED` rather than on a `PLAN_READY` of their own: the command line takes the first `PLAN_READY` after its next command as that command's plan, and a second message could arrive first. Nothing executes a `load` report, and a load clears the plan the main thread kept. The screen shows it in the result surface headed `load`, with no create or update counts. `GET_DOCUMENT_STATE` carries the composition and never the report.

`SyncStatePayload` describes the **Figma file**: whether any of its variables and styles carries a Toghen stamp, how many do, and, once a document is loaded, how much of that document they cover. A stamp holds no time, so it does not say when.

```typescript
interface SyncStatePayload {
  hasRecord: boolean;               // some variable or style is stamped
  recordedCount: number;            // stamped variables and styles, other documents' included
  documentTokenCount: number | null; // null with no document loaded
  coveredCount: number | null;
  partialCount: number | null;      // stamped in some of a token's modes
  recordNames: string[];            // whose stamps they are: see below
}
```

`recordNames` says whose stamps they are, with no document loaded: the leading
segment of every token they name, each once. A lookup path starts with the
document's name, which is also the name of the base collection a variable sync
writes, so a file synced from one document holds one name and a file two
documents were synced into holds both. The screen names them in the empty
state ("This file holds a record from …") so someone reopening a file knows
which document to load.

`main/utils/syncState.ts` builds it from the stamps, and the plugin posts it on `GET_SYNC_STATE`, after a document loads, and after either sync executes. The last case is needed because a run changes the stamps, and a status left reading the old numbers is exactly the failure the reporting exists to prevent.

**Coverage counts stamps held, not values still current.** A token whose
document value has changed since the last sync is still counted; the stamp
exists, the document moved, and *Plan* is what says so. Answering "is it up to
date" here would mean a second dirty check to keep in step with the engine's.

### The token graph

The Tokens pane draws the document as a browser of groups and tokens, and a
token's detail names what it points to and what points to it. That is the
document's own shape, so it comes from the document and needs no look at Figma;
`CORRESPONDENCE` says where each token stands in Figma, and the screen merges
the two by path.

```typescript
interface TokenGraphPayload {
  modes: string[];              // the sum's modes, the default first
  tokens: TokenGraphEntry[];
}

interface TokenGraphEntry {
  path: string;                 // the lookup path, `Acme.color.brand.primary`
  type: string | null;          // the default mode's `$type`
  group: string;                // the path without its last segment
  valueByMode: Record<string, string | null>; // for display; null where the mode has no value
  references: string[];         // lookup paths it points to, in any mode, first hop
  referencedBy: string[];       // lookup paths that point to it
  codeSyntax: string;           // `--color-brand-primary`, by lib's cssPropertyName
}
```

Built by `main/handlers/tokenGraph.ts` from the document's sum
(`resolveSumModes`: the defaults and each context on its own).
`references` comes from
lib's `referencesOf`, which reports what each value and each member of a
composite refers to, qualified with the collection; `referencedBy` is its
inverse. A value is written for reading, not comparing: a colour as hex, a
dimension with its unit, a font list joined, a composite named by its parts.
Comparison stays `CORRESPONDENCE`'s.

### What the selection is bound to

The Apply pane reads `READ_SELECTION_BINDINGS`, whose scope chooses the layers.

```typescript
interface SelectionBindingsPayload {
  scope: QueryScope;
  readAt: string;
  nodes: Array<{
    id: string;
    name: string;
    kind: string;                  // the node's type, `FRAME`, `TEXT`, `INSTANCE`…
    /** The kept template that built the set this node belongs to, matched by its stamp. */
    builtFrom: { template: string; fileName: string; kept: string } | null;
    properties: Array<{
      property: string;            // `fills[0].color`, `cornerRadius`, `paddingLeft`…; a radius or stroke weight bound on all its parts to one variable is named once, `cornerRadius`, `strokeWeight`
      bound: { variableName: string; tokenPath: string | null } | null;
      literal: string | null;      // the value it holds, when it is not bound
      suggestion: string | null;   // the token path the loaded conventions would bind
      declaredBy: string | null;   // the template whose file sets this field on this layer
    }>;
    /** Every field the field table lists, with a token column, for the layer's kind; none for a kind the table has not. */
    fields: Array<{
      field: string;               // a field of the table: `fills`, `cornerRadius`, `paddingLeft`, `textStyle`…
      bound: { name: string; tokenPath: string | null } | null;   // the variable (a paint's first bound one) or the style, by name; null when plain
      holds?: string | null;       // plain only, not on a style field: what it holds, as `literal` reads it (a number, a string, a solid first paint as hex); null where it is no one value
    }>;
  }>;
  more?: number;                   // layers in scope past the 200 one answer carries
}
```

`fields` reads each field as the receipt does (`reportField`), with the layer's kind as Apply takes it (`applyKindOf`):
an instance and a component definition are frames. Apply writes no stamp, so a field it wrote as a value reads as plain.

A property is listed when it is bound, when a loaded convention names it for
the node, or when it is the first solid fill or stroke. `tokenPath` is the
token the bound variable's stamp names; a variable with no stamp has none. `suggestion` is what `PropertyMapper` would bind, translated to a token
path the same way. `declaredBy` reads the layer's stamp: the fields a
template's file set on it. Where each bound token stands is not in the payload:
the main thread holds no picture, so the screen takes the state from the Tokens
pane's last look, by token path, and says *not inspected* where it has none.
The page and file scopes walk `QueryEngine`'s roots; the file scope loads every
page, which `documentAccess: dynamic-page` makes slow on a large file.

### Bound layers

`COUNT_BOUND_LAYERS` scans the **current page only**: under `dynamic-page` a
whole-file scan would load every page. A layer counts when any of its bound
variables is one of the variables of that name (a chain's links share none):
any paint's, a gradient stop's, an effect's, a layout grid's, a text range's
and an instance property's included. The screen says "12 layers on this page", never a file-wide
number it did not read.

### The window's two sizes

The window remembers two sizes, per user on one machine in `figma.clientStorage` under
`windowSizes`, and the status bar's switch moves between them:

```typescript
interface WindowSizes {
  mode: 'narrow' | 'wide';
  narrow: { width: number; height: number }; // 460 × 720 until dragged
  wide: { width: number; height: number };   // 980 × 620 until dragged
}
```

A grip drag resizes the window and, at its end, is remembered as the current
mode's size. A size stored under the old `windowSize` key, from before the
switch, is read once as the narrow size. Nothing else needs telling: the Tokens
browser lays itself out from its own width, so it follows the switch unasked.

### Templates kept in the file

A component file can be kept in the Figma file, so a set can be planned and
built again from the plugin's screen without the command line. Kept in shared
plugin data under `toghen/templates`, as JSON. Figma caps one entry at 100 kB, so
the JSON is split over several numbered entries, at most eight, with an index
(`main/utils/shardedData.ts`):

```typescript
interface KeptTemplate { name: string; fileName: string; text: string; kept: string }

interface TemplatesPayload {
  lookedAt: string;
  templates: Array<{
    name: string;                  // the component's name, or a blueprint's page, which is the key
    fileName: string;
    kept: string;
    characters: number;
    members: number;
    axes: Array<{ name: string; values: string[] }>;
    properties: Array<{ name: string; type: string }>;
    tokenGroups: string[];
    /** The set Toghen built from it, on any page; null when there is none. A person's copy is not counted. Always null for a blueprint. */
    builtInto: { page: string; setId: string } | null;
    /** Whether the set differs from the file. Always null: nothing compares them yet. */
    differs: boolean | null;
    /** Errors reading it against the loaded design system, or none. */
    problems: string[];
    /** A blueprint's needs as it declares them, before any look; absent for a component file. */
    needs?: { tokens?: BlueprintTokens; libraries: string[]; components: Array<{ name: string; satisfied: boolean }> };
  }>;
}
```

A file is read with `readComponentFile` against the loaded design system, the
same pure reader the command line uses, so a file that names axes from a
modifier needs the document loaded to read. A file with errors is refused, with
every problem as `<file>:<line>:<column> <message>` in an `ERROR` whose code is
`INVALID_TEMPLATE`. `PLAN_BUILD` and `EXECUTE_BUILD` run `runComponentFile`, the
entry `RUN_COMPONENT` runs: a new set goes on the current page, and one that
exists is changed where it is. A build the engine stops arrives as `ERROR` with
`COMPONENT_RUN_FAILED`, as there.

A build from the screen is a run of its own. It first looks for strays, stamped
members outside any set, on every page. `EXECUTE_BUILD` without `allowBreaking`
stops on them before it writes: `will not build "Card": a member is outside any
set, and nothing was written; pass allowBreaking to remove it`, with a line for
each in `problems`. Then the end of the run follows the build, as
`FINISH_COMPONENTS` does it. The one `COMPONENT_RUN` carries both: each stray is a
`REMOVE_STRAY` step and a breaking line, and what the end of the run moved or
noticed is among the notes.

`differs` stays `null`: nothing asks yet, though a dry run could answer it, since
it plans a patch only for a field a receipt says to write. The screen therefore
says *not compared* rather than guessing.

A file whose name ends in `.blueprint.kdl` is a blueprint, read with
[`readBlueprint`](#readblueprint-text-source-inputs-blueprint) and kept under its
page's name; one with errors is refused the same way. A blueprint and a component
file cannot be kept under one name: the second is refused with `INVALID_TEMPLATE`,
naming the first. Its row has no axes, properties or token groups, and `members`
counts the members of every body; `needs` lists what it names, from
`blueprintNeeds`, a component by `name` or as `(key)"…"`. `PLAN_BUILD` and
`EXECUTE_BUILD` refuse a blueprint with `INVALID_TEMPLATE`: it is not built as a
whole yet.

#### The Build pane's look

`LOOK_UP_NEEDS { name }` answers with `NEEDS`:

```typescript
interface NeedsPayload {
  name: string;                    // the blueprint, by the name it is kept under
  lookedAt: string;
  tokens?: BlueprintTokens & { state: 'loaded' | 'differs' | 'not loaded'; detail?: string };
  libraries: Array<{ name: string; state: 'in the lock' | 'missing'; by?: LockedLibrary['by']; readAs?: string }>;
  components: Array<{
    name: string;
    state: 'satisfied' | 'found' | 'from a library' | 'by key' | 'would swap' | 'missing' | 'problem';
    library?: string;
    detail?: string;
  }>;
  notes: string[];                 // a body whose dry pass stopped, so what it would swap is not known
}
```

- **tokens**: the blueprint's entries held against the loaded `Composition` by
  their files' names (the last segment of each path, in order), and whether a
  map was loaded with it. `loaded` with a map says its hash; the plugin cannot
  read the map the blueprint names, so the two are not compared.
- **libraries**: each `library` line, read through the overrides map (`readAs`
  when it is), `in the lock` with who wrote the entry, or `missing`.
- **components**: each name the bodies use, answered by `locateComponent` in
  `main/components/resolve.ts`, the order every build uses: `found` in this
  file, `from a library` through a declared library's lock entry, `by key` when
  the overrides map sends it to a key (or the blueprint writes one: a look
  imports nothing, so a key is not checked), `missing`, or `problem` (two of that
  name here, in this file and in a library, or in two libraries). A name a body
  of the blueprint defines is `satisfied`. A found one reads `would swap` when a
  dry build of the blueprint's bodies (`RunOptions.libraries` its `library`
  lines) plans a `SWAP_COMPONENT` to it.

`PLAN_RELINK` runs the same dry build over every kept file, a component file as
`PLAN_BUILD` runs it and each body of a blueprint with its libraries, and
answers `PLAN_READY` with `planType: 'relink'`: a `SWAP_COMPONENT` operation
per step of that kind, a `WARNING` per file or body the engine stopped on, and a
`NOTE` per library the swaps import from (a key imports only once the library
is published and its update accepted in this file, which the plugin cannot
see). With no swap, one `NOTE` says so. `summary: { swaps, libraries, stopped }`.

### The lock

What each name a file uses from a library resolved to, on the file's root: shared plugin data `toghen/lock`,
sharded as kept templates are (`main/utils/lockStore.ts`). It holds keys, never what Toghen wrote: no hash, no
time, no receipt. Why, and what fills it: `specs.md`, *The lock*.

```typescript
interface Lock {
  libraries: Record<string, LockedLibrary>;     // keyed by library name, as Figma names it
  overrides?: Overrides;                        // Build's map: a name as written → the name to use instead, or (key)"…"
}

interface LockedLibrary {
  fileKey?: string;                             // only where a run could read it; never guessed
  path?: string;                                // FigCraft: the library's .figcraft file, as an older run wrote it; read, and ignored
  id?: string;                                  // FigCraft: the id the library's file keeps, which a move keeps
  by: 'discovery' | 'build' | 'command line' | 'person';   // who wrote the entry last
  components: Record<string, { key: string; set: boolean }>;   // a component's name as files write it
  styles: Record<string, { key: string; kind: 'TEXT' | 'EFFECT' | 'PAINT' }>; // a token path
  variables: Record<string, string>;            // "<collection>/<variable name>" → key
}
```

In FigCraft, `--use` writes a library's entry before the run checks its files, and a check that stops the run leaves it: the entry records the library's own listing, true either way. A `--figcraft-file` whose run stops is not saved, so the entry goes with the rest.

A key is Figma's (forty hex digits), or in FigCraft `<library id>:<asset id>`: the sixteen hex digits FigCraft gives
the library, and the library's own id for the asset (a component's or set's node id in the library file,
`VariableID:n`, `S:n`). In FigCraft an entry is keyed by the library file's name without `.figcraft`, and written from
the using file's `library.list {assets}` (`lockedFrom` in `cli/figcraftLibrary.ts`): every component and set by name,
every text, effect and paint style by the token path its name spells, every variable by `<collection>/<name>`. The
entry holds the library's `id` and no `path`: every run is given the path again, by `--library` or `--use`. An entry
an older run wrote with a `path` is still read, and the path is ignored; the next run that writes the entry drops it.

`Overrides` is the load's type, `Record<string, string>`. In Build's map a key is a component's name, a token path,
or a library's name as a blueprint writes it; a value is a name, or a key written `(key)"…"` as a component file
writes one. A damaged or missing record reads as `{ libraries: {} }`.

`RunOptions.libraries?: string[]` names the libraries a run's file declares (a blueprint's `library` lines). A
component or artboard file alone declares none, so its names resolve in the file only, unless its caller passes
them. The overrides map applies to every run.

**Discovery's rows**, `PLAN_READY` with `planType: 'discovery'` and `summary: { found, choices, 'not found' }`, one
row per token the kept files bind:

| What happened | Row |
|---|---|
| one enabled library has it | `NOTE`, `{<path>}: "<collection>/<name>" in library "<library>".` |
| two have it, the overrides map silent | `WARNING`, `path`, `"<collection>/<name>" is in "<a>" and "<b>": a choice, so nothing was written for it. Name the one to use in the overrides map, as (key)"…".` |
| two have it, the map names one | `NOTE`, `{<path>}: "<collection>/<name>" is in "<a>" and "<b>", and the overrides map names the one to use.` |
| none has it | `NOTE`, `{<path>}: no enabled library has "<collection>/<name>".` |
| the kept files bind no token | `NOTE`, `No kept file binds a token, so there was nothing to look for.` |
| the document has no such variable | `NOTE`, `{<path>} is not a variable of the loaded design system, so no library was looked in for it.` |

A key the lock already holds for the variable is dropped from every library when two have it, and, when none has it,
from the enabled ones only: a library that is not enabled lists nothing, and its keys still import.

With no document loaded, discovery is an `ERROR` with `NO_RESOLVER`.

**The locator's messages** (`main/components/resolve.ts`), among a run's problems, pending lines and notes:

| When | Where | Text |
|---|---|---|
| the map replaced a name | notes | `<what> is read as "<name>"` or `as (key)"…"`, `, as the overrides map says` |
| a declared library the lock has no entry for | notes; where a name could not be resolved, after the problems, and not counted among them | `library "<name>" is declared, and the lock holds nothing for it: …` |
| a name in this file and in a declared library | problems | `<what> is in this file (<what is here>) and in library "<library>": a name found in both stops the build; rename one, or name the one to use in the overrides map` |
| a name in two declared libraries | problems | `<what> is in libraries "<a>" and "<b>": name the one to use in the overrides map, as (key)"…"` |
| a dry run | pending | `<what>: would import "<collection>/<name>" from library "<library>"` (a style by its name; a component as `the component` or `the component set "<name>"`) |
| an import failed | problems | `<what>: <from> did not import: not published, or not this key: publish the library, then accept its update in this file` |
| a library has variables and no document is loaded | problems | `<what> may be a library's, …: load its resolver document` |
| a `modes` collection in this file and in a declared library | problems | `<what>: the collection "<collection>" is in this file and in library "<library>": a name found in both stops the build; rename one` |
| a `modes` collection in two declared libraries | problems | `<what>: the collection "<collection>" is in libraries "<a>" and "<b>": a name found in two stops the build; rename one, or declare only one of them` |
| a `modes` collection nowhere | problems | `<what>: no local variable collection named "<collection>" (this file has "<x>", "<y>"), and library "<library>" holds none`; `(this file has none)` for a file with no collection, `and libraries "<a>" and "<b>" hold none` for two, `and no library is declared` for none |
| a library's collection in Figma, a dry run as a real one | problems | `<what>: a library collection's mode ("<collection>" in library "<library>") is not measured in Figma yet; pin it on FigCraft, or use a local collection` |
| FigCraft refused a library collection's mode | the step's error | FigCraft's own message, then `; this batch pinned a library collection's mode at <what>` |

`<what>` is `token {<path>}`, `text style {<path>}`, `effect style {<path>}`, `component "<name>"` or `modes <collection>=<mode>`, with the line.
A `(key)` written in a file that does not import ends with the same words.

**From the library file.** `LIBRARY_KEYS`, sent to the plugin in a library file, answers what that file knows of its
own keys, each with what `getPublishStatusAsync()` says of it:

```typescript
type PublishState = 'UNPUBLISHED' | 'CURRENT' | 'CHANGED';

interface LibraryKeys {
  fileKey?: string;   // figma.fileKey, only where it reads: a private plugin, or a development one with enablePrivatePluginApi
  components: Record<string, { key: string; set: boolean; status: PublishState }>;          // stamped sets (and a stamped component outside a set), by the name files write
  styles: Record<string, { key: string; kind: 'TEXT' | 'EFFECT' | 'PAINT'; status: PublishState | undefined }>; // styles the style sync stamped, by the token path their name spells
  variables: Record<string, { key: string; status: PublishState }>;                         // every local variable, "<collection>/<variable name>"
  warnings?: string[];                                                                      // what the file could not say (a style's status, where Figma gives styles no getPublishStatusAsync); the command line prints each
}
```

A person's copy of a stamped set or style is left out (`sortOut`). Every local variable is listed, stamped or not, as
discovery would list a published library's. The command line turns it into a `LockedLibrary` (the statuses dropped,
`by` its own) and sends it to the plugin in the target file with `LOCK_WRITE`. A published plugin would read no
`fileKey`: `enablePrivatePluginApi` holds only for a private or development plugin.

### Recently loaded design systems

```typescript
interface RecentDocumentSummary {
  key: string;          // the document's `name`, or the filename when it has none
  name: string;
  version?: string;     // the system's own version — see below
  description?: string;
  tokenCount: number;
  modes: string[];
  modifiers?: string[]; // the modifier names; absent in entries kept before they were stored
  fileName?: string;    // fallback label only
  loadedAt: string;     // ISO
}
```

`main/utils/recentStore.ts` keeps the last five in `figma.clientStorage`, **per user on one machine, not per file**: the same argument that put the window size there. Recents are a property of someone's working habits, and storing them in the file would publish one person's in-progress token documents to everyone with access to it.

**Each entry holds the bundle and the composition, not the files.** A plugin cannot re-read a file from disk: the UI gets a `File` at the moment of picking and nothing afterwards. A list holding only names could be read and not used. An entry (`RecentDocument` in `recentStore.ts`) is the summary plus `document`, the `ResolverDocument` the core's `load` returned, every file it read already inlined, and `composition`, what that load read.

`LOAD_RECENT` builds the resolver from the bundle through the same tail as a fresh load: one way in, one set of behaviours to keep correct. Its payload's composition is the stored one with `fromBundle: true`, and it carries no `report`: the collisions were reported when the files were loaded. `RECENTS` carries summaries only; the bundles stay on the main thread, which is the side that can store them and the only side that needs them.

An entry kept before the core loaded documents holds the document's text as `json` and no composition. `loadRecents` reads it as a resolver document, once, with the composition `{ form: 'resolver', entry: <fileName or key>, reads: [] }`, and writes the list back in the new shape; one whose `json` does not parse is dropped.

**`version` is the system's own**, read via `Resolver.getDeclaredVersion()` from `$extensions` on a set or modifier. It is *not* the document's `version` field, which the Resolver spec fixes at `"2025-11-01"`: that would put the same string on every row and distinguish nothing. Most documents declare none, and the row omits it.

Figma documents 5 MB of `clientStorage` per plugin, kept on the user's machine and not synced, and the typings say that `setAsync` "will reject with an error message if storage failed".

The plugin enforces no budget of its own: it attempts the write, and if Figma refuses it, drops the oldest entry and attempts again, down to the one just loaded; when that one does not fit even alone, it is left out, with any older version of it, and the others stay. A recents list is a convenience, and it must never be the reason a load fails.

### Coverage rules

A token counts as covered when the variable stamped for it, in the collection it lives in, holds a receipt for **every mode that token has a value in**, not every mode the document declares; a chain, when every link is. A token contributed only by `dark` is complete with one receipt. A style-backed token is covered by a style stamped for it: Figma styles have no modes.

### The check before a run

`CHECK_COMPONENTS` reads each file, evaluates it and checks it, and writes nothing.

| In the payload | What it does |
|---|---|
| `names` | checks too that every token and style a file names is in the loaded design system |
| `inputs` | the values an artboard file takes |
| `dryRun`, `allowBreaking` | with either, a stray, and with `prune` a set or an artboard with no source, is no problem: it is carried in the answer, in `strays` or `orphans` |
| `prune` | the files are the whole system: each set and artboard frame Toghen made, not a copy, that none of them declares is one breaking line, as a stray is, and the end of the run removes it. Not one whose stamp names another token document |
| `noDocument` | the run was given no token document, whatever the plugin holds from an earlier load. With `prune`, each set or artboard whose stamp names a document is left alone, and `kept` says why |

**The layout.** The payload has no layout of its own: the plugin reads each file's `layout` from its text, and remembers the token groups of the files with `layout=parts` for the loaded document (each check replaces the list), so the variable sync that follows keeps those components' axes in the path. A sync that did not check the files first lays every component out folded.

**What the overrides map replaces.** A token Build's overrides map replaces is not refused for being missing from the design system, one the sync skips, or a folded part, since the run looks for the other name. One the run reads from the design system first must be in it all the same: a token on `effects`, a line height, a letter spacing, or a field Figma cannot bind.

**What it reads of the Figma file.** It reads the stamped set of each file that checked clean, and a set Figma reports as broken is a problem, with the lines a run would stop with. It finds the strays, members outside any set, on every page: one breaking line each.

### The end of a run

`COMPONENTS_FINISHED` carries the lines the command line prints.

| In | The line | When |
|---|---|---|
| `removed` | `removed "x" (id)` | a stray was removed |
| `removed` | `removed the set "Gone" (12:3) from page "Old"` | a set, or `the artboard`, with no source was removed |
| `removed` | either line, then `; its copy "x" (id) keeps no stamp` | a person had copied what was removed |
| `moved` | `moved "Dot" to 0, 7381` | the restack moved a set |
| `notes` | `page "Components": a run would restack "B", "C"` | a dry run: the sets that would move at today's sizes, with no positions |
| `notes` | `page "Components": "H" was moved by hand and would be left where it is` | a dry run |
| `notes` | `page "Old" holds nothing now; it is left as it is` | the removals emptied a page |
| `notes` | `"H" was moved by hand and overlaps "Dot"; it was left where it is.` | a set moved by hand overlaps something |
| `notes` | `"x" (id) is a copy of Toghen's member "x", outside any set, left alone` | a person's copy of a member is outside any set |

### Running from the command line

The plugin's UI can also be the other end of a socket, so that a process on the same machine sends these commands instead of a person. It is in `ui/bridge.js`, and the command line's end is in `cli/bridge.ts`. [specs.md](https://codeberg.org/Toghen/figma/src/branch/main/specs.md#the-command-line) says why.

- **The UI connects only when the person asks**, from the Source card of the Load pane, to `ws://localhost:3055`, the one address the manifest names under `devAllowedDomains`. It retries once a second after the socket closes, until the person disconnects or the command line refuses the code.
- **Pairing.** Nothing is sent or relayed before the UI has given the code the command line printed ([Pairing](#pairing)).
- **From the socket to main.** After pairing, every message the socket sends is a `Command` and goes to the main thread exactly as the screen's own commands do: the same dispatcher, the same handlers.

  The dispatcher runs them one at a time, the screen's and the socket's in the order they came, except `CANCEL_OPERATION` and `RESIZE_UI`, which run at once; the command line asks one question at a time and takes the first answer of the type it expects, which is why a person pressing a button at the screen during a run could confuse it.
- **From main to the socket.** Every response the main thread posts goes to the screen, as it always did, and to the socket as well. The command line reads the ones it asked for and ignores the rest (`SELECTION_CHANGED`, `SYNC_STATE`, `RECENTS`, `OPERATION_PROGRESS`). A command is answered by its own response, or by an `ERROR` whose `commandType` names it.
- **The screen sees what the command line did.** Plans, progress and outcomes of a command the command line sent are in the shared result surface, whose header says `from the command line`; a component run is shown by its counts and a row for each thing that breaks, was left, was noticed or was counted as pending.
- **No rollback.** A plugin's writes are not rolled back when a run fails, and `figma.triggerUndo()` cannot stand in: it was measured reverting past the last `commitUndo()`, which would take a person's earlier work with it ([measured behaviour](https://codeberg.org/Toghen/figma/src/branch/main/.reference/figma/measured_behaviour.md#a-plugin-reached-from-a-local-process)). `RUN_COMPONENT` stops before its first write for everything the engine can foresee (see *`run`*), so a run that fails after writing leaves what it wrote, and the next run, which reconciles by stamp (Toghen's marker in a node's shared plugin data), completes it.

#### Pairing

The UI's first message is `{ "pair": "<code>" }`, the code the person typed from what the command line printed (compared without case, dashes or spaces). An accepted code is answered with `{ "paired": true }`. After five wrong codes in one run the command line stops.

| What happens | The socket is closed with | And then |
|---|---|---|
| the command line does not know the code | `4001` | the UI stops trying and says so |
| what arrives is not a message (text that is not a JSON object, or an `ERROR` with no `payload`), paired or not | `4001` | the same, and it does not count as a wrong code |
| a second connection gives the right code | `4002`, on the first | the second takes its place |

**A second window.** A request the first was answering is refused at once, `another plugin window paired with the same code and took the place of the one answering, so its answer will not come`, and the first window's UI stops trying, its Source card offering the code field again, so the two windows do not take the place from each other in turn.

**Two files.** A run with `--library` listens for two codes, one per file (`serve(port, { library, target })` in `cli/bridge.ts`): a connection pairs as the file whose code it gave, the five wrong codes are counted across both, and each file's code is kept in its own file (the target's in the pairing file, the library's beside it, with `.library` added).

**The code** is eight characters from an alphabet without look-alikes, written `XXXX-XXXX`. It is kept in `~/.toghen/figma-pairing` (directory `0700`, file `0600`), and the plugin keeps it only in memory, so closing the plugin ends the pairing: the next run finds nobody with the old code and makes a new one.

#### What a dry run is told

`pendingNames(operations, collections)` in `shared/pendingNames.ts` turns the operations of a variable plan and a style plan, with the existing collections' `{ id, name }` (as `FIGMA_COLLECTIONS` answers), into the `Pending` a component dry run takes:

- the variables a `CREATE_VARIABLE` would make, by collection name, full name and type;
- the text and effect styles a `CREATE_STYLE` would make, by name;
- the variables a plan removes because their token moves to another collection (a `BREAKING` row with `moved`), by collection name and full name, as `removed`;
- the variables a `RENAME_VARIABLE` names back after a person renamed them, and the styles a `RENAME_STYLE` does, by id and name, as `renamed`; of two names for one id, the last is the one it has;
- the modes a `CREATE_COLLECTION` or an `ADD_MODE` would make, by collection name and mode name.

A `CREATE_VARIABLE` names its collection by id, which is an existing one's or the symbolic id of a `CREATE_COLLECTION` in the same operations; a variable whose collection is neither is left out. Paint styles are not kept, since no component file names one.

---

## The command line: `toghen-figma`

The package declares one command, `toghen-figma` (`cli/bin.mjs`, `cli/main.ts`). A repository that depends on it runs it with `pnpm toghen-figma …`, or from a script of its package.json. Relative paths are resolved against the directory it runs in, `process.cwd()`. Under pnpm, as a command or in a script, that is the folder of the nearest package.json, whichever folder it was typed in, unless the script changes folder first; with `npx toghen-figma`, it is where it was typed. `INIT_CWD` is not read.

**A path in a message is as it was typed**, wherever a person typed it: an entry, a component or artboard file, `--overrides`, `--input`, `--figcraft-file`, `--library`, `--use`. Lib and FigCraft are still sent the path made absolute. A path nobody typed is printed as it is: a folder the run derives from a typed one, a location lib's `load` names, a path FigCraft lists.

So a message reads the same on every machine, and `<path>` in the messages below is the path as typed. A file the command cannot read gives Node's reason without the path Node appends to it, `ENOENT: no such file or directory`, since the message names the file already: `<file> cannot be read: ENOENT: no such file or directory`.

```
toghen-figma variables <entry.json>… [--name <name>] [--overrides <map.json>] [--collection <name>] [--dry-run] [--allow-breaking] [--overwrite-drift] [--prune] [--verbose] [--figcraft <port> | --figcraft-file <path.figcraft>] [--library <library>]
toghen-figma components <file>… [--resolver <entry.json>] [--name <name>] [--overrides <map.json>] [--input <document>] [--page <name>] [--dry-run] [--allow-breaking] [--overwrite-drift] [--skip-unchanged] [--prune] [--verbose] [--figcraft <port> | --figcraft-file <path.figcraft>] [--library <library> | --use <library>…]
toghen-figma sync <entry.json>… <file>… [--name <name>] [--overrides <map.json>] [--collection <name>] [--input <document>] [--page <name>] [--dry-run] [--allow-breaking] [--overwrite-drift] [--skip-unchanged] [--prune] [--verbose] [--figcraft <port> | --figcraft-file <path.figcraft>] [--library <library> | --use <library>…]
toghen-figma check <entry.json>… <file>… [--name <name>] [--overrides <map.json>] [--input <document>]
toghen-figma members <entry.json>… <file>… [--name <name>] [--overrides <map.json>] [--input <document>]
toghen-figma lock <library name>
toghen-figma lock <library.figcraft> (--figcraft <port> | --figcraft-file <path.figcraft>) [--dry-run]
```

`--library` and `--use` do not go together. `toghen-figma --help`, or `-h`, prints the usage, with a few lines on each option, on standard output and exits 0. A reader that closes early, as in `toghen-figma … | head`, stops nothing: the rest of the output is dropped, the run goes on to its end, and the exit code is the run's.

### The entry

Every positional argument ending in `.json` is the entry of the core's `load`, in the order given: one is a string (a resolver document or a token file), several a list of token files. The others are component and artboard files. `variables`, `sync`, `check` and `members` need an entry; `components` refuses one, taking its design system from `--resolver`.

An entry that does not load stops the command, exit code 1, before a run listens, with lib's message. The message comes after the entry as typed, `<entry>: <message>`, unless it names a file of the entry already, at the location lib read: then it is printed alone.

| What is wrong | The line |
|---|---|
| a `$ref` within the document resolves to nothing | `tokens.resolver.json: $ref "#/nowhere" could not be resolved within the document.` |
| token files that share no folder, and no `--name` | `<entry>: the token files "<absolute path>", "<absolute path>" share no folder to take a name from; give --name.` (lib asks for its `options.name`; the command, for its flag) |
| the entry cannot be read | `the entry document "<absolute path>" could not be read. ENOENT: no such file or directory` |
| the entry is not JSON | `the entry document "<absolute path>" is not JSON. …` |
| a file of a list of token files cannot be read | `the entry's token file "<absolute path>" could not be read. ENOENT: no such file or directory` |

### Commands

| Command | What it does |
|---|---|
| `variables` | Loads the entry, pairs with the plugin, syncs the variables and then the styles |
| `components` | Reads each file from disk, pairs with the plugin, has the plugin check them, and runs each with `RUN_COMPONENT`. It assumes the variables and styles are in the file; Figma checks the names when the engine resolves them, with the file's line. With `--resolver`, nothing is synced |
| `sync` | The whole run: all of the above, in order |
| `check` | The check of step 3 of [a run](#a-run), in Node, with no plugin and no Figma file. Exit code 0 when no file has an error, 1 otherwise; warnings never change it. See [What `check` checks](#what-check-checks) |
| `lock` | No build. In Figma, pairs a plugin in the library file and one in the target, and copies the library's keys into the target's lock (`by: 'command line'`). In FigCraft, enables the `.figcraft` library in the target (the file shown, or the `--figcraft-file`), accepts its updates and writes the lock from the target's listing; `--dry-run` says what waits and writes nothing. |
| `members` | Loads the entry and reads each file as `check` does, with no plugin, and prints what a build would make as JSON. Exit code 1 when a file has an error or cannot be read, 0 otherwise. See [What `members` prints](#what-members-prints) |

#### What `check` checks

It loads the entry with lib's `load` and builds the resolver from the document it returns, then reads each file. It checks each file's own problems, and every token and style it names, a property's default and what an instance's `set` gives included, held against the design system. It prints each problem and warning to standard error as `<file>:<line>:<column> <message>`, then `N files read: no errors` (or `N errors`, and `M warnings`) to standard output.

The names are held against the sum the variable sync makes, built once after every file's `layout=parts` is read, whatever the order of the files. After `<file>:<line>:<column> `, the line of a token that is refused:

| The token | The line |
|---|---|
| a part folded into its rest's variable, which has no variable of its own | `token {chip.solid.hover.ink} is the "hover" part of "chip.solid.ink", which is one variable with a mode per "interaction": name {chip.solid.ink}; the member pins the mode (a tokens= axis, or modes interaction=hover)` |
| its variable is of another type than the field binds: a duration in FigCraft too, where its variable is a number | `token {motion.quick} is a TIMING variable, but a dimension or opacity needs a FLOAT one` |
| its type is none the field takes: a shadow on `fills`, a colour on `effects`, a dimension on `textStyle`, `dashPattern` or `maxLines` | `token {elevation.low} is a shadow, and "fills" takes a color or a gradient` |
| on `dashPattern`, a stroke style that is a keyword | `token {edge.dashed} is "dashed", and "dashPattern" takes lengths` |
| on `opacity`, it is not an opacity | `token {scale.half} is bound to opacity but is not an opacity; declare figma.scopes ["OPACITY"] on it` |
| on another field, it is an opacity | `token {fade.half} is an opacity, bound to width` |
| it has no value at the defaults, on a field that takes a style or the token's value | `token {glow} has no value in roomy, which the file is built from` |
| the sync skips it | `token {s.a.b} is skipped by the sync: …`, with the sync's reason |
| a gradient, a shadow or a style Figma cannot take, such as one that holds `currentColor` | `… is skipped by the sync: "Kit.lift" cannot be built in default: it holds currentColor, which Figma cannot hold.` |

**What the sync skips** has nothing to bind. A token whose value or type no variable holds (`currentColor` with no `figma.value`, a colour computed from it, a number written as text, a token with no value in some context, a `strokeStyle`) has no variable. The second of two tokens with one name in Figma has none of its own, nor a style, and the name would find the other's.

**What passes.** A part a modifier varies keeps its own variable. A token the sync skips passes where the run reads it at the design system's defaults and needs no variable or style of it, whatever its type is in another context: a gradient on `fills` or `strokes`, a shadow on `effects`, a line height or a letter spacing written as its value, a field Figma cannot bind.

A token is held against every field a file writes it on, by the types of the field table. A run holds it against the same ones, so what `check` passes, no run refuses for its type.

What only Figma knows, such as a variable that is ambiguous between collections, stays the dry run's.

The names are held at the design system's defaults. A value written in place that Figma cannot take in a pinned mode alone passes here, and the run stops at that file. One that Figma cannot take at the defaults is refused here, though every layer that names it stands in a mode where it can.

#### What `members` prints

To standard output, one JSON array: per file, in the order given, `{ file, component, artboard?, members, problems }`. `component` is the file's `Component` (absent when the file holds none), `members` its `Member[]` as the build would make them (none for a file with an error) and `problems` its `Problem[]`; the types are those of [Component files](#component-files) (`shared/components/model.ts`). It does not hold names against the design system: that is `check`.

### Options

"All three" are `variables`, `components` and `sync`. A mistake in an option stops the command before anything is opened, exit code 1 ([A mistake in the command line](#a-mistake-in-the-command-line)).

| Option | Commands | What it does | Beside it, and the exit code |
|---|---|---|---|
| `--name <name>` | all but `lock` | `options.name` of `load`, and `name` of `LOAD_DOCUMENT`: the collection's name for token files, the name of their common folder when absent | A resolver document ignores it. Token files that share no folder need it, else exit 1; so does a real run of token files with `--prune` and `--allow-breaking` ([Removing what has no source](#removing-what-has-no-source)). With `components` it is read only beside `--resolver` |
| `--overrides <map.json>` | all but `lock` | A JSON object read from the file, `options.overrides` of `load` and `overrides` of `LOAD_DOCUMENT`: a `$ref` as written → the location to read instead | With `components` it is read only beside `--resolver`. A file that is not one JSON object stops the run before it listens, exit 1: `--overrides <file> must hold one JSON object: …` |
| `--collection <name>` | `variables`, `sync` | `collectionName` for `PLAN_VARIABLE_SYNC` and `PLAN_STYLE_SYNC`: the base collection's name, the document's when absent | See [A collection under another name](#a-collection-under-another-name) |
| `--resolver <entry.json>` | `components` | The entry, loaded into the plugin first, that a file's `(modifier)` axes and `tokens=` are answered from | A file that needs one and gets none stops with a problem, exit 1 |
| `--page <name>` | `components`, `sync` | `RunOptions.page`: the page a new set or artboard goes on; the current page when absent | A page the file does not have stops each component, exit 1: `no page named "<name>" in this file` |
| `--input <document>` | `components`, `sync`, `check`, `members` | The resolver document an artboard file's `(input)` is answered from, bundled by lib's `load` and resolved at the default contexts, its tokens nested by path with each leaf its resolved `$value`. See [artboard files](https://codeberg.org/Toghen/figma/src/branch/main/component-files.md#artboard-files) | Refused when no artboard file is among the files. A document that does not resolve stops the run before it waits for the plugin, exit 1 |
| `--dry-run` | all three; `lock` in FigCraft | Plans every step and writes nothing. Its `LOAD_DOCUMENT` carries `dryRun`, so an older build's root record is read in memory and left in the file. See [What a dry run is told](#what-a-dry-run-is-told) | The exit code is the real run's: 1 when a check fails, a plan or a component stops, a breaking step is listed without `--allow-breaking`, or a component's plan holds a `REFUSE_FOREIGN`. It is 1 too when `--prune` lists something, with `--allow-breaking` or not. The stop for a missing `--name` is a note here, and changes no exit code. See [The exit code of a dry run](#the-exit-code-of-a-dry-run) |
| `--overwrite-drift` | all three | `overwriteDrift` of both plans and of `RunOptions`: every drifted mode and style, and every component or artboard field edited by hand since Toghen wrote it, is written with the document's value | Without it a hand edit is kept and reported, and the exit code stays 0 |
| `--allow-breaking` | all three | `RunOptions.allowBreaking` for components, and `PLAN_VARIABLE_SYNC`'s `allowBreaking` | Without it a run with a breaking step exits 1, a dry run too. In the variable plan: `Variable sync will not run: N step(s) would lose something in Figma, and nothing was written; pass --allow-breaking to take it` |
| `--prune` | all three | The files given are the whole system: what no file declares, and what no token has, is listed as breaking, and removed at the end of the run | It removes only beside `--allow-breaking`; without it a real run that lists anything exits 1. A dry run that lists anything exits 1. With token files, a real run with both needs `--name`, else exit 1. See [Removing what has no source](#removing-what-has-no-source) |
| `--skip-unchanged` | `components`, `sync` | `RunOptions.skipUnchanged`: each set and artboard whose stamp holds the fingerprint of what this run would write is left unread, `<name>: unchanged, its fingerprint the same; not read` (` (dry run)` after the name in a dry run). One whose stamp does not name the run's token document is read | A change made by hand in one left unread is not looked for. In FigCraft, a dry run with it reads an artboard's layers only where it compares that artboard |
| `--verbose` | all three | Lists every skip and what each write changes. See [What `--verbose` adds](#what-verbose-adds) | |
| `--figcraft <port>` | all three; `lock` | Runs into the file FigCraft shows, through its control socket on `127.0.0.1:<port>`, instead of through the plugin, with no pairing ([Into FigCraft](#into-figcraft)) | Not with `--figcraft-file`. A port nothing answers on: exit 1 |
| `--figcraft-file <path.figcraft>` | all three; `lock` | Runs the same into a `.figcraft` file with no app, through a headless `figcraft-cli mcp`, and saves it once the run has completed ([Headless](#headless)) | Not with `--figcraft`. A path not ending in `.figcraft` is refused. A run that exits 1 saves nothing |
| `--library <library>` | all three | Builds in the library file and writes the target's lock (specs, *A run with a library*). In Figma, the library's name as Figma names it, and two plugins pair ([Libraries in Figma](#libraries-in-figma)); in FigCraft, its `.figcraft` file ([Libraries in FigCraft](#libraries-in-figcraft)) | Not with `--use`. A build that fails exits 1 and leaves the target's lock as it was |
| `--use <library>` | `components`, `sync` | As often as needed: the libraries a file's names may come from through the lock, `RunOptions.libraries` for every file run. In Figma, the library's name as the lock holds it; in FigCraft, its `.figcraft` file | Not with `--library`. In FigCraft a file that does not exist exits 1. See [Using a library in FigCraft](#using-a-library-in-figcraft) |

#### A collection under another name

The style plan is given the same `--collection` as the variable plan, so its bindings find the variables that plan made. A second name makes a second copy of every base token, and a later component build then finds each name in two collections and stops. After a document is renamed, giving its old collection's name here keeps that collection and takes its variables over; the component build that stops says so.

#### Sets another document built

A set or an artboard that a file of the run declares, and whose stamp names a token document other than the run's, is taken by the run. The check says so before anything is written, dry or real, in one line for each other document, with ten names at most:

`warning: 1 set and 1 artboard are built from the token document "Kit": "Card", "Board"; this run takes them, and they count as built from this run's document from now on. If both documents are built into this file, each run takes them back.`

It changes no exit code, and nothing of what is written. There is none for a set that names no document, nor in a run with no token document, which keeps the record. `--skip-unchanged` does not skip such a set.

#### Removing what has no source

With `--prune` the files given are the whole system for the file the run writes (`prune` of `CHECK_COMPONENTS`).

- **Sets and artboards.** Each one Toghen made there that no file declares is listed as `breaking: <line>`. A real run stops before its first write without `--allow-breaking`, and with it removes them at its end, leaving a page it empties.
- **Another document's** are left alone, by the listing and by the note: those whose stamps name a token document other than the run's. One that names none is any run's. A `components` run without `--resolver` has no document, so it lists and removes only those that name none.
- **Without `--prune`**, `components` and `sync` print one `note:` for the same sets and artboards, before the plans, dry or real. It counts them all and names ten, sets first, then `and N more`. It changes no exit code. The screen does not show it.
- **Variables and styles.** `variables` and `sync` also send both plans `prune: 'list'`, which lists each variable and style no token has any more. Without `--allow-breaking` they stop the run before its first write, the styles too. A real run with it in which every step succeeded ends with a plan of each with `prune: 'remove'`, styles first.

- **Token files need `--name` to remove anything.** With none, their document has the name of their folder, which another system's may have too. A real run with `--prune` and `--allow-breaking` stops before it pairs or opens a file, for one token file as for several, and in `components` for those of `--resolver`. A resolver document ignores `--name` and is not stopped.

| When | The line | Exit code |
|---|---|---|
| a real run with `--prune` and `--allow-breaking`, of token files with no `--name`; on standard error | `--prune with --allow-breaking needs --name here, and nothing was written: the token files were given with no --name, so the name in use, "tokens", is only that of their folder. Another system whose folder has the same name would count as the same one, and what it built would be removed too. To keep the name in use, pass --name "tokens".` | 1 |
| a dry run with `--prune` of the same files, with `--allow-breaking` or not | `note: a run with --prune and --allow-breaking will need --name "tokens": the token files were given with no --name, so the name in use is only that of their folder.` | unchanged |
| a real run without `--allow-breaking` finds variables or styles | `The sync will not run: 2 steps would lose something in Figma, …` | 1 |
| a dry run finds sets or artboards | `N sets and artboards have no source; a run with --prune and --allow-breaking removes them.` (`one set or artboard has…` for one) | 1 |
| a dry run finds variables or styles | `one variable and one style have no token; a run with --prune and --allow-breaking removes them.` | 1 |
| a step of the run failed | `… with no token were not removed: the run did not complete.` | 1 |
| no `--prune`, and there are sets or artboards no file of the run declares | `note: 1 set and 1 artboard are declared by no file of this run: "Gone", "Old"; if these files are the whole system, --prune lists them, and with --allow-breaking removes them.` (`1 set is … lists it … removes it` for one) | unchanged |
| `--prune` on `components` without `--resolver`, and a set or artboard no file declares names a document | `warning: 1 set is declared by no file of this run and is left alone: "Gone"; it was built from the token document "Kit", and this run has no token document, so it cannot tell that it is its own; pass --resolver with that document to list or remove it.` | unchanged |
| each removal | `removed the style "lead"`, `removed the variable "pad" of "Demo"` | 0 |

#### What `--verbose` adds

- Every skip of a plan, the unchanged ones too, as `unchanged: <path>`, with no list cut at ten.
- Every style a plan writes: `create <path>`, `update <path>: <fields>` (the fields that differ, a text style's binding as `<field> binding`) or `restamp <path>`.
- Every patch of a component set, `patch <member> <address>: <fields>`, a field whose receipt is only taken again marked `(restamp)`.

#### Using a library in FigCraft

A real run first enables each `--use` file in the target and writes its lock entry again from the target's listing (`by: 'command line'`); a dry run does neither. The entry's name is the file's, without `.figcraft`.

| When | The line |
|---|---|
| a library is enabled | `Using <path>: the lock in "<target>" holds "<name>", N components · N styles · N variables.` |
| it has updates the target has not accepted | `<path> has N updates for "<target>" not accepted: a run with --library accepts them, or lock does.` |
| the file does not exist, in a real run and a dry one, before anything is opened; exit code 1 | `--use <path>: there is no file <absolute path>; nothing was written` |

The entry is written before the files are checked, and stays if the run then stops; in a `--figcraft-file`, a run that stops saves nothing, so it does not.

### A mistake in the command line

It is said on one line of standard error, followed by the whole usage text, exit code 1, before anything is read or opened.

| What is wrong | The line |
|---|---|
| no command, or one it does not know | `no command given`, `unknown command <command>` |
| an option the command does not take | `unknown option --bogus for variables` |
| an option with no value, or whose value begins with `--` | `--name needs a value` |
| no entry | `no entry given: a resolver document or token files (.json)` |
| an entry given to `components` | `components takes the design system with --resolver; <entry> is not a component file` |
| a blueprint, given to any command that reads files | `<file> is a blueprint, the component and artboard files of one page in one document, and no command reads one: the plugin's Build pane keeps it, checks it and lists what it needs; give each component and artboard as its own file` |
| no component file | `no component file given`; for `sync`, `no component file given; variables syncs the tokens alone` |
| anything but `.json` files given to `variables`; a single dash too, `-x`, is read as a file | `variables takes the entry and nothing else; sync runs component files too` |
| `--input` with no artboard file | `--input is read only when an artboard file (<name>.artboard.kdl) is among the files; none is` |
| a `--figcraft` that is not a whole number from 1 to 65535 | `--figcraft takes the port FigCraft's control socket listens on, a number; got <value>` |
| a `--figcraft-file` of another kind | `--figcraft-file takes a .figcraft file, which the run saves; got <path>` |
| `--figcraft` with `--figcraft-file` | `--figcraft and --figcraft-file do not go together: one runs into the app, the other into a file with no app` |
| `--use` with `--library` | `--use and --library do not go together: …` |
| in FigCraft, a `--library`, a `--use` or `lock`'s library of another kind | `--library takes the library's .figcraft file with --figcraft or --figcraft-file; got <path>` |
| there, a share link | `--library <link> names a team library on a figcraft-server, which reaches outside this machine and is not built: name a .figcraft file` |
| `lock` with none, or more than one | `lock takes the library's name, as Figma names it, and nothing else`; in FigCraft, `lock takes the library's .figcraft file, and nothing else` |
| `lock --dry-run` in Figma | `lock --dry-run is FigCraft's: in Figma, lock writes nothing a dry run could hold back` |

### Order of component steps

Component files run first, then artboard files, whatever order they were given in, since an artboard instantiates what the components made. When more than one file is given, each runs after every file that defines a component it names by name (an instance's `component=`, an `INSTANCE_SWAP` default, a preferred value): `orderFiles` in `shared/components/order.ts`, over what `namesOfFiles` (`main/components/file.ts`) reads of each file.

Ties keep the typed order, so only a file with a dependency moves; a name a `--use` library's lock entry holds is no dependency; an artboard defines nothing, so artboards stay last. A component named only by an instance's `set` value is not counted. Real runs and dry runs take this order, in Figma and in FigCraft.

Files that name each other in a cycle stop the run after the check and before the variable plan, on standard error, exit code 1: `the component files name each other in a cycle, so none of them can be built first: a.component.kdl → b.component.kdl → a.component.kdl; nothing was written`.

A dry run passes each file the sets the files before it would create or change (a report holding a `CREATE_SET`, `ADD_PROPERTY`, `DELETE_PROPERTY`, `RENAME_AXIS`, `CREATE_MEMBER` or `DELETE_MEMBER`) as `pending.components` ([`run`](#run-desired-options-promise-report), *`pending`*), so a dry run resolves an instance of a set the same run builds, and does not refuse one that uses a value, a property or a slot the same run adds. A dry run lists an artboard's layers as created, patched, replaced, moved, removed or swapped.

A variable plan that stopped (its `WARNING` carries `stops: true`: the base collection built by an earlier sync) stops the whole run, a dry run included, with `Variable sync stopped, so nothing was written and no style or component was run.` and exit code 1.

### A run

In this order, each step printing what it did:

1. **Read from disk.** The entry is loaded by lib's `load`, every path made absolute against the working directory, and each file it reads is kept with its text. Each component file is read as text. A file that cannot be read stops the command, exit code 1, before it listens. So does [a removal of token files with no `--name`](#removing-what-has-no-source).
2. **Pair.** The command listens on `ws://localhost:3055` (loopback only) and waits for the plugin ([Pairing](#pairing)). If a code was kept by an earlier run it first waits `pairedWaitMs` (3 seconds) for the plugin paired with it, which reconnects by itself; if none comes it makes a new code, writes it to the file, prints it and waits without a limit. The command reports a taken port and stops, exit code 1.
3. **Check, with nothing written.** `LOAD_DOCUMENT`, then `CHECK_COMPONENTS` ([below](#what-is-loaded-and-checked)). Any problem stops the run, exit code 1, before a sync writes anything.
4. **Variables.** `PLAN_VARIABLE_SYNC`, printed as [a plan](#how-a-plan-is-printed), then `EXECUTE_VARIABLE_SYNC`. A step with a failed operation stops the run, exit code 1.
5. **Styles.** The same with `PLAN_STYLE_SYNC` and `EXECUTE_STYLE_SYNC`. A dry run sends the plan the variables its variable plan would create, as `pending`.
6. **Each component file**, one at a time, in the order above, with `RUN_COMPONENT` carrying its text, name and options, and its [report](#how-a-report-is-printed) printed. After a run the engine stopped, the command goes on to the next file, with the exit code set to 1.
7. **The end of the run.** `FINISH_COMPONENTS`, once: strays removed when `--allow-breaking`, then the restack; a line each for what was removed, moved and noted. The check in step 3 lists the strays as `breaking:` lines, and stops the run without the flag; it prints [the note](#removing-what-has-no-source) of what no file declares too, and [a warning](#sets-another-document-built) for each other document whose sets the run takes.
8. **What no token has any more**, with `--prune` and `--allow-breaking` when no step failed: `PLAN_STYLE_SYNC` and `PLAN_VARIABLE_SYNC` again, each with `prune: 'remove'` and executed.
9. **Exit.** The socket is closed with the normal code, and the plugin, which retries, finds the next run by itself. Any other connection to the port, such as a browser tab's, is dropped, so it does not keep the command from ending. The exit code is 0 when every step succeeded and 1 when a check failed, a breaking step was not allowed, Figma refused a step, or the plugin went away.

With `--dry-run`, steps 4 and 5 stop after the plan. Between them the command sends `GET_FIGMA_COLLECTIONS`, once, and gives the style plan `pending` from `pendingNames` over the variable plan; step 6 gives each component's dry run `pending` over both plans.

#### The exit code of a dry run

A dry run goes through every step whatever it finds, and exits as the run after it would, but for one stop: where `--prune --allow-breaking` needs `--name`, it prints a note and exits by what it lists. It ends with a line on standard error for each reason of its own:

| When | The line | Exit code |
|---|---|---|
| a `breaking:` line, of a plan, a set, an artboard or a stray, without `--allow-breaking` | `A run without --allow-breaking stops at what is listed as breaking.` | 1 |
| the same with `--allow-breaking` | none | 0 |
| a set or an artboard whose plan holds a `REFUSE_FOREIGN`, such as a file that drops its `layoutMode`, with `--allow-breaking` or not | `A run does not build Chip: its warnings say why.` (`Chip, Badge: their warnings…` for more) | 1 |
| `--prune` lists something | [its own lines](#removing-what-has-no-source) | 1 |

With `--library`, a dry run that exits 1 says no more of the target, as a build that did not complete.

#### What is loaded and checked

`LOAD_DOCUMENT` carries the files the load read, by their absolute paths, the entry as absolute paths, and `name` and `overrides` when given; the plugin loads them again with the same `load`, so its screen shows the composition and the plugin's own collision rows, and adds the bundle to Recents. Each row of the answer's `report` is printed as `warning: <path> — <message>` or `note: <message>`.

`CHECK_COMPONENTS` carries every file's text and name. The plugin reads, evaluates and checks each file; for `sync` it also checks that every token and style a file names is in the loaded design system (in any mode, as the file writes it, `space.md`), and is not a part the fold took into its rest's variable (as `check` does). It also reads each component's set already in the Figma file, and names one Figma reports as broken. The command prints each problem to standard error as `<file>:<line>:<column> <message>`.

#### How a plan is printed

1. **A summary line**, `Variable plan: 3 creates · 0 updates · 239 skips (180 unchanged · 40 cannot be written · 19 unsupported type)`: the skips by cause, most frequent first, in the words of [A skip's cause](#a-skip-s-cause), then `modes`, `renames`, `scopes`, `warnings` and `breaking` when not zero (`drifted` only beside a plan that gives no causes, since the causes count it).
2. **The rows to read**: each warning, drifted path, breaking line, reported skip as `skipped: …` and note as `note: …`.
3. **The other skips**, cause by cause: `unchanged` is counted and not listed, and every other cause's rows are printed as `skipped: <reason>`, ten per cause, then `…and N more; --verbose lists them`: the counts are whole, only the list is cut.
4. **After a real run**, `Variable sync: N applied · N skipped`, with `· N failed` and `· N cancelled` when not zero. Each reported skip follows a second time, as `skipped: <reason>`: it is the plan's, not another problem. Each reason a step failed for has a line of its own, `failed: <reason>`, with ` (N operations)` where several failed for it.

`applied` counts every operation that ran, a new variable's code syntax among them, so it is more than the plan's creates and updates. `skipped` counts skips, failed prerequisites and cancellations, not warnings, notes or breaking rows ([Operation summary](#operation-summary)).

#### How a report is printed

First the counts: steps (every step but the `RELAYOUT` that ends a set's plan, so an unchanged set counts 0, as an unchanged artboard does), created, updated, deleted, and breaking and drifted when not zero.

| The run | The line | What it counts |
|---|---|---|
| real | `Chip: 3 steps · 0 created · 1 updated · 0 deleted`, or `… · 0 deleted · 2 drifted` | what was done |
| a dry run of a set | `Chip (dry run): 3 steps · 1 would create · 1 would update · 0 would delete` | from its steps, as its real run would: the members a `CREATE_SET` or a `CREATE_MEMBER` makes, the members a write step names (`CREATE_LAYER`, `REPLACE_LAYER`, `MOVE_LAYER`, `PATCH_LAYER`, `SWAP_COMPONENT`, `DELETE_LAYER`), and the `DELETE_MEMBER`s |
| a dry run of an artboard | `Page (dry run): 4 steps · 3 would create · 1 would update · 0 would delete` | the layers it would make (every layer of a new artboard, its frame included), patch or swap, and remove |

An artboard's run then prints its layers, one line each; a set's, with `--verbose`, one line per patch, `  patch <member> <address>: <fields>`. Then a line each for `pending`, `breaking`, `warning` and `left`; a reader's warning is among them as `warning: <file>:<line>:<column> …`.

A run the engine stopped prints `<file>: was not built: …` (`was not planned` in a dry run) and every problem to standard error, once each (an error with no list of problems, such as one of FigCraft's own, is that line alone).

### Into FigCraft

With `--figcraft <port>` the command connects to FigCraft's control socket, prints `Writing into "<file>" in FigCraft on port <port>.`, and runs `LOAD_DOCUMENT` and steps 4 and 5 with the plugin's own handlers in its own process (`openFigcraft` in `cli/figcraft.ts`, a `Bridge` like the plugin's). How to start FigCraft for a run is in the [guide](https://codeberg.org/Toghen/figma/src/branch/main/guide.md#syncing-into-figcraft).

The socket speaks newline-delimited JSON, `{id, method, params, timeoutMs}` answered by `{id, ok, result | error}`, with ten minutes for each answer in place of FigCraft's one, each reply given to the request its `id` names. A request after FigCraft closed the connection, as its idle timeout does, is refused, `FigCraft closed the connection`, with FigCraft's last refusal after it where there was one. A port with nothing listening stops the run, exit code 1, with `Nothing answered on 127.0.0.1:<port>: … Start FigCraft with --control <port>.`

#### The control token

From 0.19.0 FigCraft makes a token at each launch and refuses a connection whose first request does not carry it as `token`. The command sends `FIGCRAFT_CONTROL_TOKEN` when it holds 32 characters or more, as FigCraft requires, else what `<port>.token` holds, in the folder `FIGCRAFT_CONTROL_DIR` names or else in `control/` in FigCraft's settings folder (`tokenFile` in `cli/figcraft.ts`): the one `FIGCRAFT_CONFIG_DIR` names, else `~/Library/Application Support/FigCraft` on macOS, `%APPDATA%\FigCraft` on Windows and `$XDG_CONFIG_HOME/FigCraft` or `~/.config/FigCraft` elsewhere.

With neither it sends none, and an older FigCraft asks for none. A token refused stops the run before it reads the file, exit code 1: `FigCraft closed the connection: this FigCraft control channel needs its token: …`. The token is never printed: where an answer of FigCraft's repeats it, `<token>` stands in its place.

#### What is read

A `figma` that offers only what the variable and style plans read: local collections and variables, from `variable.list`; local text, effect and paint styles by id and name, from `style.list`; the fonts, from `text.fonts`. `figmaView` in `cli/figcraftFile.ts` gives them Figma's shapes: types `COLOR`, `FLOAT`, `STRING`, `BOOLEAN`, `EASING`; an alias `{type: 'VARIABLE_ALIAS', id}`; a variable listed without scopes at `ALL_SCOPES`; the first mode the default; a style with the fields `reportOf` reads, from the value `style.list` gives it (below).

Anything else the handlers ask for throws `The FigCraft target does not offer figma.<name>.` The document root's shared plugin data and client storage last the run; a variable's and a style's are its stamp, from the record (below).

#### What is written

Each operation is `translate(op, held?)` in `cli/figcraftFile.ts`, run as one `command.batch` labelled with `labelForOperation(op)`:

| Operation | FigCraft commands |
|---|---|
| `CREATE_COLLECTION` | `variable.createCollection {name, modes}` |
| `ADD_MODE` · `DELETE_MODE` | `variable.addMode {collection, name}` · `variable.removeMode {collection, mode}`; the default mode is never removed |
| `CREATE_VARIABLE` | `variable.create {collection, name, type}`, then `variable.update {variable: {$step: 0}, scopes}` |
| `SET_VARIABLE_VALUE` | `variable.set {variable, mode, value}`: a colour as `{r, g, b, a}` in 0–1, an easing as `{customBezier: {x1, y1, x2, y2}}`, an alias as `{alias: id}` |
| `RENAME_VARIABLE` · `SET_CODE_SYNTAX` · `SET_VARIABLE_SCOPES` | `variable.update` with `name`, `codeSyntax: {WEB}` or `scopes` |
| `DELETE_VARIABLE` | `variable.delete {variable}` |
| `CREATE_STYLE` | `style.create {type, name, value}`, then `style.bind {style, field, variable}` per binding |
| `UPDATE_STYLE` | `style.bind {style, field}` for each field FigCraft lists as bound, `style.update {style, value}`, then the bindings |
| `RENAME_STYLE` · `DELETE_STYLE` | `style.update {style, name}` · `style.delete {style}` |
| `STAMP` | none: the stamp goes into the record |
| `BIND_VARIABLE` · `APPLY_TOKEN` | refused: `Binding layers is not built for FigCraft yet; the FigCraft target syncs variables and styles.` |

The values, as FigCraft takes them:

- **A text style** is `{fontFamily, fontStyle, fontSize, lineHeight, letterSpacing, case, decoration}`: a length in `PIXELS` is a number, in `PERCENT` a string such as `"150%"`, `AUTO` is `"auto"`; case and decoration in lower case (`smallCaps`).
- **An effect** is `{type: dropShadow | innerShadow, color, offset: [x, y], radius, spread, visible, blend}`.
- **A gradient** is `{type: 'gradient', kind, stops: [{color, position}], from, to}`, where `from` and `to` are the ramp's ends in the layer: the inverse of Figma's `gradientTransform` applied to (0, ½) (to (½, ½) for a radial, angular or diamond gradient) and to (1, ½).
- **A style binding's field** is FigCraft's: a text style's `fontSize`, `lineHeight`, `letterSpacing`, `fontFamily`, `fontStyle`, `fontWeight`, an effect's `effects/<index>/<field>`. A bound weight names the face by itself, so the plan compares the family alone, and binds a weight only where the family lists its face and the token has no `fontStyle` (`nameFaceByWeight(true)` while a FigCraft run lasts).

Read back, `style.list` gives:

- a text style's value under `style` as `{font_family, font_style, font_size, line_height, letter_spacing, case, decoration}`, a length as `{unit: pixels | percent | auto, value}`;
- an effect style's `effects` with `offset: [x, y]` and `show_behind`;
- a paint style's `paints` with `from`, `to` and `width`, the third handle;
- `bound`, the bound fields by FigCraft's name, each listing its variable's value.

`figmaView` reads them as Figma reports a style: `fontName`, `lineHeight` and `letterSpacing` in Figma's units, case, decoration, effect types and blend modes in upper snake case (`smallCaps` is `SMALL_CAPS`), an effect's `offset` as `{x, y}`, a bound field as `{type: 'VARIABLE_ALIAS', id}` under `boundVariables` (an effect's on the effect), and a gradient's `gradientTransform` rebuilt from `from` and `to`, its square taken as a square, as Toghen writes it.

#### The file a run is pinned to

Each batch is `[doc.switch {index}, command.batch {steps}, doc.list]` with the window from `window.list` when FigCraft reports one. A tab that no longer holds the pinned file stops the run, the file known by the `id` `doc.list` gives it (FigCraft 0.18.1), or by its name and path where it gives none: that operation fails with `FigCraft no longer has "<file>" at the tab it was in …`, and every later one fails with the same message, unsent.

#### Where the stamps are kept

FigCraft's variables and styles hold no data, so their [stamps](#the-stamp) are kept in one record in the data of a page, `cli/figcraftRecord.ts`. The page is the one whose data holds the key `toghen`, whatever its name; the first run that writes a stamp, never a dry run, makes it, a divider named `-toghen` (a line in the pages list, never opened, so the page shown stays shown).

The key holds JSON, `{"stamps": {"<object id>": {"of": string, "stamp": Stamp}}}`: `stamp` is the stamp `setStamp` writes, and `of` what it was written on, `variable <resolvedType> <collection id>` or `style <type>`.

The record is read once when the run begins (`page.list`, then `node.get` on each page) and answered through each listed variable's and style's `getSharedPluginData`, `setSharedPluginData` and `getSharedPluginDataKeys` (`toghen`, `stamp` only).

The executor stamps what it does in Figma, reading each object back through this `figma`, once the run's last write is in: one `variable.list` and one `style.list` for all of them.

At its first read the run drops each entry whose object is gone or whose `of` no longer matches, since FigCraft gives a new object the highest id in use plus one; a `DELETE_VARIABLE` drops its entry at once.

The record is written back when the run closes, as one undo step labelled `Toghen stamps` (`node.set {ids: [page], props: {pluginData: {toghen}}}`), only if the run stamped anything; a run that fails partway writes it too. A record that cannot be written is said on the error output: `The stamps were not written into FigCraft: …`.

#### How layers are read

`CHECK_COMPONENTS`, `RUN_COMPONENT` and `FINISH_COMPONENTS` run the plugin's own handlers too. Before each, the target reads the pinned file's layers: `page.list`, then `node.get {id}` a level at a time, since `node.get` lists a layer's children one level down, and only figcraft-cli 0.21.0 answers a `depth` (0.15.1 and 0.20.0 refuse one, measured). `sceneOf` in `cli/figcraftScene.ts` gives them as Figma nodes, which `figma.root.children`, `figma.currentPage` and `figma.getNodeByIdAsync` answer:

| Figma | FigCraft's `node.get` |
|---|---|
| `layoutMode`, `itemSpacing`, `counterAxisSpacing`, `padding…`, `primaryAxisAlignItems`, `counterAxisAlignItems`, `layoutWrap` | `layout: {mode, gap, crossGap, padding: [t, r, b, l], mainAlign, crossAlign, wrap}` |
| `layoutSizingHorizontal` · `Vertical`, `layoutPositioning` | `sizing: {horizontal, vertical}` in upper case, `absolute` |
| `cornerRadius` and the corners, `strokeWeight` and the sides | `cornerRadius` (a number or four), `strokeWeight`, `strokeSides: [t, r, b, l]` |
| `fills`, `strokes` | a hex colour as `{r, g, b}` and the paint's opacity, times the colour's alpha unless the paint is bound (FigCraft paints a bound colour with the variable's value in the layer's mode, alpha in the colour, and multiplies it by the paint's own opacity); a paint's variable from `fills/<i>/color` (or `fill` for the first) in `boundVariables` |
| `boundVariables` | the flat map, `gap` as `itemSpacing`, `crossGap` as `counterAxisSpacing`, `cornerRadius` and `strokeWeight` as their parts, a text field as a range (`[alias]`), `componentProperties/<name>` under `componentProperties` |
| a text's fields, `textStyleId`, `effectStyleId` | `characters`, `fontFamily` and `fontStyle` as `fontName`, a length `"Auto"`, `"150%"` or pixels as `{unit, value}`, enums in upper case, a `textAlignVertical` of `middle` as `CENTER`; `styles.text`, `styles.effect` |
| an instance's main and `componentProperties` | `mainComponent`, and `componentProperties: {name: value}` typed from the main's definitions, a variant from its name |
| a set's `componentPropertyDefinitions`, `defaultVariant` | its members' `componentPropertyDefinitions` keyed by name (each lists the set's own, but for a component a person moved in), the variant axes from the members' names; the member in the top-left corner. Two members of one combination, or a name that is not one beside others, throw Figma's `Component set "…" has existing errors` |
| shared plugin data | the layer's data, `<namespace>.<key>` (`toghen.stamp`); left out inside an instance, and on an instance stamped as a member |
| gradient paints, `effects`, `layoutGrids` | a gradient `{type: "gradient", kind, stops: [{color, position}], from, to}` as Figma's `GRADIENT_<KIND>` with its transform from the ramp's ends; `effects` (`dropShadow`, `innerShadow`, `layerBlur`) and `grids` (`kind`, `align`, `count`, `gutter`, `offset`, `size`, `color`) in Figma's shapes, each part's variable from `fills/<i>/stops/<j>/color`, `effects/<i>/<part>`, `layoutGrids/<i>/<count \| gutter \| offset \| size>` |
| grid layout, wrap | `layout.columnTracks` · `rowTracks` (`{sizing: fixed \| fill \| hug, value}`) as `FIXED` · `FLEX` · `HUG`; `gap` and `crossGap` in a grid as `gridColumnGap` and `gridRowGap`; `gridCell: {row, column, rowSpan, columnSpan, alignH, alignV}` as the anchor, the spans and `gridChild…Align`; `layout.contentAlign` as `counterAxisAlignContent` |
| `dashPattern`, `strokeJoin`, `constraints`, `blendMode` | `dashes`, `strokeJoin`, `constraints` (`left` `right` `leftRight` `center` `scale`, `top` `bottom` `topBottom`), `blend` (`pass through`, `plusDarker`, `plusLighter`, else camel case) and a line's `startCap` and `endCap` as `strokeCap`, mixed when they differ (`lineArrow`, `triangleArrow`, else camel case; `TRIANGLE_FILLED` has no match and is refused; listed only on a layer with a stroke), each as Figma spells it |
| a text's `maxLines`, `paragraphSpacing`, `paragraphIndent`; `isExposedInstance` | the same names; `exposedInstance`. Each is left out at its default, and read as it |
| `componentPropertyReferences`, `explicitVariableModes` | `propertyReferences: {visible \| characters \| mainComponent \| slot: property}` on a main's layers; `variableModes: {collection id: mode id}`, a `--use` library's collection (`<library id>:<collection id>`) as `library:<library>/<collection>` and its mode by name, from the lock and the copy |
| a slot | a frame with `slot: "<name>"` as a `SLOT`, in a main and in its instances; a definition `{type: "slot"}` as `SLOT`, its `preferred` ids as Figma's preferred values, each by the key the view gives that component or set, and its `settings` (`minItems`, `maxItems`, `preferredOnly`, `fillItems`, `showEmpty`, from 0.21.0) as `minChildren`, `maxChildren`, `allowPreferredValuesOnly`, `stretchChildOnInsert`, `displayEmptyByDefault`; what fills an instance's slot is the instance's own, its layer data read as its own |
| the fields FigCraft takes and does not report | `toghen.unreported`, below |

**`toghen.unreported`**, written by the apply, holds what FigCraft takes and does not report: `{fields?: {field: value as Figma holds it}}` on a layer, `{slots?: {name: {description?, slotSettings?, native?}}}` on a set, where `native: true` says that FigCraft took the settings, which are then read from there. `fields` holds, all as the file gives them (`UNREPORTED_FIELDS` in `cli/figcraftApply.ts`):

- `blendMode`, `cornerSmoothing`, `constraints`;
- what a stroke is like, for a layer with no stroke: `strokeWeight` and the four sides, `strokeAlign`, `strokeJoin`, `strokeCap`, `dashPattern`;
- a grid's cell, for a child hidden or absolute: `grid`, `gridChildHorizontalAlign`, `gridChildVerticalAlign`.

Each is read back from there where `node.get` reports nothing and its silence does not give the value: with no `blend` a layer is `NORMAL` or `PASS_THROUGH`, and with a rounded corner and no `cornerSmoothing` it has 0.

#### What FigCraft refuses

The run hands its steps to the component writer (`writeComponentsWith`, `main/components/run.ts`), `figcraftWriter` in `cli/figcraftApply.ts`. Each step is one batch, `page.select` first.

Before the plan is reported or written, `refuses` lists what the writer does not build and, in every member, what FigCraft never settles on, with its line in the file. That file is not built, in a dry run too: the run prints `will not build "<component>": nothing was written` and one line each, then goes on to the next file and exits 1. A line about a layer begins `"<component>" <address>: `, one about a property `"<component>": `:

| The file writes | The line |
|---|---|
| any other field the writer has not | `the field <name> is not built in FigCraft yet` |
| `strokeCap=TRIANGLE_FILLED` | `the line cap TRIANGLE_FILLED has no match in FigCraft, whose one triangle is ARROW_EQUILATERAL` |
| `textCase=SMALL_CAPS_FORCED` | `the text case SMALL_CAPS_FORCED has no match in FigCraft, whose one small caps is SMALL_CAPS` |
| `textTruncation` | `textTruncation is not built in FigCraft, whose truncation is a text's sizing (textAutoResize "truncate"), not Figma's ending` |
| `component=(key)"…"` with a Figma key | `a component named by a Figma key is not built in FigCraft, whose keys are <library id>:<asset id>; name the component, and declare its library with --use`, in a dry run; a real run looks the key up first and says `component key "…" (line n) is neither a published component nor a published component set: …` |
| `preferred … key="…"` | `the preferred values of "<property>" name Figma's published keys, which FigCraft does not hold; name the components with name=` |
| a `TEXT` or `BOOLEAN` property whose default is a token | `the default of "<property>" is a token, which FigCraft does not bind to a property yet` |
| more than two decimals on `width`, `height`, `x`, `y`, `rotation`, `lineHeight` or `letterSpacing` | `width is 10.125, and FigCraft keeps two decimals, so every run would write it again; write width=(literal)10.13` |
| there, a token written as its value, such as a unitless line height | `lineHeight follows {type.leading}, written as 133.333%, and FigCraft keeps two decimals, so every run would write it again; give the token a value that needs no more` |
| `rotation=-180` | `rotation is -180, which FigCraft keeps as 180, so every run would write it again; write rotation=180` |
| a turned layer (no multiple of 180) the file shows, that fills one axis, with a `(literal)` size on the other | `it is turned, has layoutSizingHorizontal=FILL and gives its height, which FigCraft changes as the layer fills, so every run would write it again; give it a width in place of FILL, or drop the height or the rotation` |
| a layer that fills the axis its frame hugs, along the flow or in a grid | `it fills the width of "<frame>", which hugs it, and FigCraft fixes one of the two, so every run would find it changed; give "<frame>" a width in place of HUG, or "<address>" in place of FILL` |
| a `(literal)` `width` or `height` outside its `minWidth`, `maxWidth`, `minHeight` or `maxHeight`, that limit a token, read in the modes the layer stands in (below) and to two decimals, as FigCraft keeps it, on a layer a layout holds: its own, or the one it stands in, an instance's slot included, where the file shows it and does not place it by hand | `width is 30, under its minWidth {space.lg}, which is 40, and FigCraft keeps the limit, so every run would write it again; write a width of at least 40, or drop one of the two` |
| a minimum over its maximum on one axis, one of the two `(literal)` and the other a token, read in the modes the layer stands in, on any layer. Two tokens settle, and are taken | `its minWidth is {space.lg}, which is 40, and its maxWidth is (literal)30, and FigCraft keeps no minimum over a maximum, so every run would find it changed; change one of the two` |
| `maxLines` beside `maxHeight` | `it has maxLines and maxHeight, and FigCraft keeps one of the two, so every run would find it changed; drop one` |

**The modes a layer stands in** are the ones it pins with `modes`, then those of the layers around it. An instance takes the pins of the component it shows, a set's variant included, before those around it, and what fills its slot takes the pins between the component's root and the slot. A collection that nothing pins is read at its default. Where a pin makes the value another than the default, the line says so: `which is 40 in density=compact`. Where the modes cannot be known, as for an instance in a dry run whose component the same run would make, only a token with one value in every mode is read.

#### What each step sends

| Step | FigCraft commands |
|---|---|
| `CREATE_SET` | per member `frame.create {name}`, its fields, its layers (`frame.create`, `text.create`, `node.create {type: "line"}`, `instance.create {component, parent}`, each named and given its fields, an instance its properties before them; an instance emptied of the `toghen.stamp` and `toghen.unreported` it copies from its main), `component.create`, `component.makeSlot {id, name}` per `SLOT` layer; then `component.combineVariants`, each member named again (combining names one without `=` `Property 1=Default`), the set named, `component.addProperty` per property, `component.bindProperty` per wired layer. |
| `CREATE_ARTBOARD` | the frame and its layers as above; then, as a second batch, what fills the new instances' slots, each layer made with the instance's slot layer as its parent |
| `ADD_PROPERTY` · `EDIT_PROPERTY` · `DELETE_PROPERTY` · `RENAME_AXIS` | `component.addProperty` · `component.editProperty {default, preferred}`, each where it changed, then, for an `INSTANCE_SWAP`, `variable.bind` for the layout grids of the instances that follow it, for a `TEXT` `node.set {x, y}` for the texts that do, and `instance.setProperties` for each stamped instance of the set that shows the last default · `component.deleteProperty` · `component.editProperty {name, newName}` |
| `CREATE_MEMBER` | every new member in one batch, `Add members to <component>`: built as above, given each of the set's properties (`component.addProperty {id: <the member>}`), wired, moved off the set's top-left corner, whose member FigCraft takes for the default, then `node.reparent`ed after the members there |
| `CREATE_LAYER` | the layer made, then `node.reorder`; a `SLOT` layer by `component.makeSlot` where the set has no such property, which gives it to every member, else by `component.bindProperty {layer, property, field: "slot"}`, `makeSlot` refusing a property that exists. A layer that went with its instance's slot, when the instance took another component or variant, is made again, with what it holds |
| `REPLACE_LAYER` | as `CREATE_LAYER`, then the old one is deleted, its children, or the ones in `rescue`, moved out before with `node.reparent` |
| `MOVE_LAYER` | `node.reparent {parent, index}`, then the `rotation`, `x` and `y` the layer had, since FigCraft keeps its place on the canvas. The `index` counts the parent's children as the run's earlier steps left them, without the layer that moves |
| `PATCH_LAYER` · `SWAP_COMPONENT` | `instance.swap` for a swap, to the variant nearest to the one shown (`variantFor`), the new component's defaults for the old one's (`instance.setProperties`), an instance's properties, then the fields the patch writes, with every field of the instance nobody changed by hand when a property is written, then what a person changed and those writes took (`giveBack`: a sizing a size fixes, an instance's own fields another variant drops), then its name again |
| `DELETE_MEMBER` · `DELETE_LAYER` | `edit.delete`; nothing for a layer that went with its parent or its slot. In an artboard, a layer directly in an instance's slot that nothing is moved out of goes before every other step, and a replaced one before its replacement is made, since the slot may be full |

**A slot's settings.** Where a slot has settings, `CREATE_SET` is followed by a batch `Limit the slots of <component>`: `component.editProperty` with the five of each slot, and the record. An update sends it after its steps, where one changed them or made a slot or a member, or where the record holds settings without `native`.

#### How a field is written

| The field | How |
|---|---|
| a plain value | `node.set` (`layout`, `gap`, `crossGap`, `sizingH`, `mainAlign`, `clip`, `textAlign`…, in FigCraft's spelling) |
| a token bound | `variable.bind`; a paint as a stand-in black, then `fills/<i>/color`, whose alpha is the token's: no opacity is written beside it |
| a width or a height, which fixes its axis | before the sizing the file declares for it |
| a text style or an effect style | `style.apply` |
| a mode | `variable.setMode`, a patch taking off first every mode the layer holds (`variable.setMode {mode: null}`) |
| a mode of a `--use` library's collection | `library.setVariableMode {library, collection, mode, ids}`, which copies the collection in (linked, read-only) and checks the mode's name |
| a wired field | its default and `component.bindProperty` |
| a field taken off its property | `component.bindProperty {property: null}`, before its value is written or its instance swapped |
| an instance's properties | `instance.setProperties`, a token's by `variable.bind {field: componentProperties/<name>}` |

**A field FigCraft keeps as one value with parts** (the four corners, the four sides, a paint list, `effects`, `grids`) is written whole first and its parts bound after, since a value written to it lets every part's variable go. A layer with a corner of its own writes the four corners as a list and binds each corner, never `cornerRadius`; one with a side of its own does the same with the sides and `strokeWeight` (a side written lets a bound `strokeWeight` go too).

A patch to a corner or a side writes the four again, each from the file, or as the layer has it where a person changed it or the file gives it no value (0, for the sides of a layer given its first weight).

**What a patch lets go.** A patch first lets go every variable the layer holds under a field it writes, and a size's where it has the layer hug, fill or size itself on that axis (`variable.bind {variable: null}`, by the names `node.get` gives: `gap`, `fills/<i>/color`, `effects/<i>/<part>`, `componentProperties/<name>`). A value equal to the one shown, or one in `effects`, in `grids` or in an instance's property, would leave it bound.

**Last**, the receipts, the layout of the members (`placeMembers`) and the set's receipt are written through the view, as one batch labelled `Toghen stamps`.

### Headless

With `--figcraft-file <path.figcraft>` the command starts `figcraft-cli mcp --headless` as a child process, with one `--automation-read-root` and one `--automation-write-root` for each folder that holds the target, a `--library` or a `--use`, and, where one of them is a symbolic link, for the folder of the file it leads to: the binary named by `FIGCRAFT_CLI`, else `figcraft-cli` on the PATH, with this process's environment.

It speaks MCP's newline-delimited JSON-RPC 2.0 over the child's stdio (`headless` in `cli/figcraft.ts`, a `Control` like the socket's), and everything after the connection is *Into FigCraft* above, unchanged.

**Start.** `initialize` with protocol `2025-06-18`, whose answer's `serverInfo.version` must be `0.19.0` or later, then `notifications/initialized`. The command prints `Writing into <path> headless, with figcraft-cli <version>.` What stops the run, exit code 1, before anything is opened:

| When | The line |
|---|---|
| the version is older | `<cli> is <version>: a headless run needs figcraft-cli 0.19.0 or later.` |
| the CLI refuses the flag | `<cli> takes no --headless: a headless run needs figcraft-cli 0.19.0 or later.` |
| the binary is not there | `<cli> was not found: put figcraft-cli on the PATH, or name it with FIGCRAFT_CLI.` |
| it does not start | `<cli> did not start: <reason>` |

**The file.** When a file is there, `open_file {path}` opens it, with the path made absolute against the working directory. When none is, the session's untitled file is written, renamed first by `file.rename {name}` to the file's name without `.figcraft`, as the save would name it, so a first run's lines name it as later runs do: for `app.figcraft`, `Enabled <path> in "app"`, not `in "Untitled"`. The rename is the session's alone: a dry run leaves nothing on disk. A FigCraft that refuses `file.rename` keeps `Untitled` until the save names it; the run goes on.

**Waits.** `initialize` is waited for 60 seconds, as long as FigCraft's control socket waits for a request, and every later request 10 minutes, as long as the socket lets one ask for (`HEADLESS_WAITS` in `cli/figcraft.ts`). What ends the session, and the run with it, exit code 1:

| When | The line |
|---|---|
| a request is not answered by then | `<cli> mcp did not answer <command> within <s> s, so the session was stopped` |
| a line on the child's standard output is not JSON, which MCP's stdio does not allow | `<cli> mcp wrote what is not MCP on its standard output: "<line>"` |
| the child ends by itself | `<cli> mcp ended (exit <code>): <what it wrote on standard error>`, or the signal's name in place of the exit code |

A request after the session ended is refused with the message that ended it, never sent.

**Requests.** `engine.execute {command, params}` goes as `tools/call run_command {command, params}`. The tool's text is the command's result as JSON; `isError: true` is a refusal, as the socket's `ok: false`, with its text as the message. Any other method (`window.list`) is refused in the command line: there is no window, so the pin names none.

**Save.** Once every step succeeded, and never in a dry run: the stamps are written ([Where the stamps are kept](#where-the-stamps-are-kept)), then `save_file {path}` with the path made absolute, and the command prints `Saved <path>.` A run that stopped partway saves nothing and says `<path> was not saved: the run did not complete.`, after what stopped it, a document that does not load and a library that does not open among them; the file on disk is as it was, and one that was not there is not made.

What could not be saved stops the run before it connects or reads FigCraft, exit code 1, whether it is the `--figcraft-file` or a `--library` the run builds:

| When | The line |
|---|---|
| its folder does not exist | `<flag> <path>: the folder <folder> does not exist, so the run could not save the file there; nothing was written` |
| it is a link to a file that does not exist | `<flag> <path>: a link to a file that does not exist, and FigCraft saves nothing through one; nothing was written` |
| it is in a folder the command may not open | the system's reason in that place |

A save that fails all the same is the run's error, exit code 1.

**Fonts.** The child sees the machine's fonts, as the app does. `FIGCRAFT_NO_SYSTEM_FONTS=1` in the environment reaches it and narrows them to FigCraft's own; `text.fonts` lists what is left, and the style plan reads that.

### Libraries in Figma

With `--library <name>`, or `lock <name>`, two plugins pair, one in the library file and one in the target ([Pairing](#pairing)). `--library` builds in the library file first; `lock` builds nothing. Then the command reads the library's keys (`LIBRARY_KEYS`) and writes them as the library's entry in the target's lock (`LOCK_WRITE`). Publishing the library and accepting its update are a person's steps. What is printed, in this order:

| When | The line |
|---|---|
| the keys are read | `Library "X": N components · N styles · N variables · file key <key>`, or `· no file key (only a private or development plugin reads it)` |
| a component is not published as it is now | `"<name>" is not published as it is now (<status>): publish the library, then accept its update in the target file.` |
| a style is not | `The <kind> style "<name>" is not published as it is now (<status>): publish the library, then accept its update in the target file.` |
| the library file could not say something | `warning: <line>` |
| variables are not | `N variables are not published as they are now: publish the library, then accept its update in the target file.` (`1 variable is not published as it is now: …` for one) |
| the lock is written | `The lock in the target file holds "X", written by the build.`, or `… by the command line.` from `lock` |
| a dry run, exit code 0 | `Dry run: the lock in the target file was not written.` |
| the build failed, exit code 1 | `The lock in the target file was not written: the build in the library file did not complete.` |
| the target refused the entry, exit code 1 | `The lock in the target file was not written: <reason>` |

`<status>` is a `PublishState`, `UNPUBLISHED` or `CHANGED`. The key of a thing not published is in the lock all the same, and imports once a person has published the library and accepted its update.

### Libraries in FigCraft

With `--library <library.figcraft>` beside `--figcraft` or `--figcraft-file`:

**Two files over one connection.** The target is pinned as above. The library is pinned by its path (`pinPath`): `file.open` (headless: `open_file`, a second document in the same session), whose answer's `index` is its tab whether it was open already or not. The tab is never found by `doc.list`'s `path`, which FigCraft lists only to a call that names no agent, and so never to a headless session's. A file that does not exist is `file.new`, named after it, at the `index` it answers, with no path until the run saves it; the save's `file.save {path}` answers the path it wrote.

The target's path is what `doc.list` lists for it, or the `--figcraft-file`. Each pinned file has its own bridge (`bridgeOn`); each request makes its own `figma` and writers the global ones.

The command prints `Building the library <path>, in "<tab>".`, or `…, a new file.` A target that is the library stops the run, `The target is the library <path> itself: show, or name, the file that uses it.`

**Then, after the build completed:** the library's record is written, then `library.publish` in a batch labelled `Publish library`, then `file.save {path}` in a batch of its own, and once it is saved: `Published the library <path> as version N, and saved it.` A library with nothing new since its last version is still saved, and the line is `The library <path> is already published as version N: nothing to publish.`

In the target, `library.add {path}` (`Enable library`), `library.updates`, and `library.acceptUpdates {ids: [the library's id]}` (`Accept library updates`) when that library has any: `Enabled <path> in "<target>", and accepted N updates from it.` or `…, with no update to accept.`

Then `LOCK_WRITE` with the entry from the target's `library.list {assets: true}`: `The lock in "<target>" holds "<name>" (<path>), written by the build: N components · N styles · N variables.` Headless, the target is saved after that.

**A build that did not complete:** `The library was not published and the lock in the target was not written: the build in the library did not complete.` Nothing is published, saved or enabled. A run stopped while it opens the two files says the first half of it, `The library was not published and the lock in the target was not written.`, from `lock` `The lock in the target was not written.`; a dry run says neither.

**`lock` with a file that is not there** stops before it connects, a dry run too, exit code 1: `lock <path>: there is no file <absolute path>; nothing was written`.

**A dry run** publishes, saves, enables and accepts nothing, and writes no lock. It looks for the library in the target's `library.list {assets: true}` by the id the target's lock holds for it, and by its path when the lock holds none, so a library whose folder moved is found where it is enabled. It prints one of these, each after `Dry run: `:

| When | The line |
|---|---|
| the library is not enabled | `<path> is not enabled in "<target>"; a run would enable it.` |
| FigCraft lists it at another path | `"<target>" has the library at <the path FigCraft lists>; a run would point it at <path>.` |
| FigCraft cannot read it | `"<target>" cannot read <path>: <FigCraft's reason>`; from `lock`, exit code 1, as the run |
| updates wait there | `"<target>" has N updates from <path> waiting; a run would publish the library first, then accept them.` |
| the same, from `lock`, which publishes nothing | `…waiting; a run would accept them, then write the lock.` |

Then `Dry run: the library was not published or saved, and the lock in the target was not written.`, and from `lock` `Dry run: the lock in the target was not written.` A file it made is closed (`file.close {force: true}`).

**Resolving through a library** (`--use`). `figma.importComponentByKeyAsync` and `importComponentSetByKeyAsync` run `library.import {library, component: <asset id>}` in a batch labelled `Import library component`. The copy is read with `node.get` by id, with what is in it, and is viewed outside every page as a remote main whose `key` is the one imported.

`figma.variables.importVariableByKeyAsync` runs `library.importVariable` (`Import library variable`) and answers the copy from `variable.list`. `figma.importStyleByKeyAsync` answers the copy from `style.list`, or, before it exists, from the library's listing, with the copy's id `<library id>:S:n`. The writer applies such a style with `library.applyStyle {library, style: <asset id>, ids}`.

A key not in FigCraft's form is `… with key "<key>" not found: a FigCraft key is <library id>:<asset id>, and a Figma key names nothing in FigCraft`.

**The record** on the divider holds, beside `stamps`, `root` (the root's shared plugin data, by `<namespace>/<key>`, which holds the lock) and `copies` (a copy's id → the key it was imported by). Both are read when a run begins and written when it ends; an old record reads as holding neither.

---

## Operation types

Operations are the atomic units of work. `runOperations` (`main/engines/batchRunner.ts`) carries out a plan, and `executeOperation` (`main/engines/operationExecutor.ts`) each operation of it.

### Variable sync operations

| Operation | Description | Symbolic Inputs |
|---|---|---|
| `CREATE_COLLECTION` | Create a new Variable Collection | — |
| `ADD_MODE` | Add a mode to an existing collection | `collectionId` |
| `CREATE_VARIABLE` | Create a new Variable. From the variable sync it carries `scopes`, the fields its token is for ([Scopes](#scopes); none for a `TIMING` or an `EASING` variable), and `tokenPath`, the key its stamp names, so the variable is stamped as soon as it exists. From `PLAN_SCAFFOLD` it carries neither: the variable is offered to every field and has no stamp | `collectionId` |
| `SET_VARIABLE_SCOPES` | Write the `scopes` of an existing variable: its purpose changed, or it still holds what older Toghen wrote (`ALL_SCOPES`, or `LETTER_SPACING` for a letter spacing). Not breaking. Planned for scopes a designer changed only with `overwriteDrift`. Counted as `scopes` | `variableId` |
| `SET_VARIABLE_VALUE` | Set variable value for a mode; the value may be a `VariableAlias`, to a variable in any collection | `collectionId`, `variableId`, and `value.id` when the value is an alias |
| `DELETE_VARIABLE` | Remove a variable the sync wrote: one no token has any more, with `prune: 'remove'`, or one the document now places in another collection, when the request allows breaking ([A variable removed](#a-variable-removed)) | `variableId`, optional `after`, optional `strip` (the copies' ids) |
| `DELETE_MODE` | Delete a mode its modifier no longer has (`removeMode`); planned only when the request allows breaking, last in the plan, after every value is written; or before the collection's `ADD_MODE`s, where it would hold more than 10 modes until then, which its `BREAKING` row says: `…; it is deleted before "c20" is added, since Figma allows 10 modes`. Refuses the collection's first (default) mode | `collectionId`, `modeId` |
| `BREAKING` | A row that runs nothing (`moved` marks a variable move, `"checkbox/background" moves from "Demo" to "state"; the old variable is removed.`): a step that would lose something in Figma, listed whether or not the plan carries it. The batch runner treats it like a warning; the summary counts it as `breaking` | — |
| `SET_CODE_SYNTAX` | Write a variable's web code syntax, `var(<name>)`, the name from lib's `cssPropertyName` (a chain link's from the CSS link rule); on every created variable, and on an existing one that lacks it. Not counted in the plan summary | `variableId` |
| `RENAME_VARIABLE` | Give an existing variable the name the document now gives its token, when the value is unchanged but the name is not (the collection-prefixed name of an earlier sync, say). Every one runs before the first `CREATE_VARIABLE`, which may take the name it frees. A variable that holds the name another rename asks for has two: the first sets it aside as `<name> (being renamed)`. Counted as `renames` | `variableId` |
| `STAMP` | `{ target: 'variable' \| 'style', id, path }`: write the stamp of a variable or style Toghen wrote that moved (its stamp names another id) again, with the object's own id, and change nothing else. Planned, in the variable and the style plan, only where nothing else the plan writes to the object stamps it. Counted as `updates` | — |

A plan writes the **sum**: a base collection named after the document with one mode, `default`, and one collection per modifier with a mode per context Figma gets, the default first. The rules:

- **Collection.** Which collection a token's variable goes in comes from lib's `contextsOf`. A token that two or more modifiers define is a chain of aliases (each variable points at the next), whose earlier links are variables named `<path>--<modifier>`.
- **Not written.** The plan reports a hole and a `$type` that varies as warnings and writes neither. So it does a reference to a token with no value in a context, which only a token inherited through `$extends` can be: `"ds.small.glow" refers to "ds.button.glow", which has no value at the defaults, and a hole is not filled or guessed, so it is not written.` A context that changes only part of a composite is lib's refusal: one `WARNING` with `stops: true`.
- **A value lib refuses,** in a context that another modifier covers at its default, is one `WARNING` that names the token and where the value is written, as `<modifier>=<context>`; the token alone is not written, also where another is computed from it: `lib cannot read this token across contexts: Token "ds.space.md" (mode "density=compact"): '4em' cannot be computed: an em is a fraction of the font size, which only the element has.` The context is not named where the value is a set's. A refused value that nothing covers stops the load, whose message names a context of each modifier: `(mode "compact/light")`.
- **References written as values.** Where a reference cannot be an alias, its `WARNING` ends with the contexts, other than those the cell is for, where the value is wrong: `The document gives it another value in theme=dim.`, `Its value cannot be computed in theme=dark.`, or both. Two contexts that only together make it wrong are joined by ` with `: `theme=dark with density=compact`. It ends without them where the value is right everywhere.
- **Symbolic ids** are `$col:<collection>`, `$mode:<collection>/<mode>` and `$var:<collection>/<name>`.

Why, and the rules in full, are in [specs.md](https://codeberg.org/Toghen/figma/src/branch/main/specs.md#variables-per-modifier-the-sum).

#### The modes of a collection

A collection holds at most 10 modes (`MAX_MODES`, fixed; the file's plan is not read and no flag changes it). The check runs in the variable plan, so a dry run finds it: one `WARNING` with `stops: true` per collection over the limit, `"hue" has 14 contexts for Figma and Figma allows 10 modes per collection; keep at most 10 of them in figma.include.`, and nothing is written.

**`figma.include`.** `$extensions["com.toghen"].figma.include` on a modifier lists the contexts Figma gets, in any order; the modes keep the document's order, default first. CSS is unchanged.

Refused, stopping the plan and naming the modifier: a value that is not a list of names, a name that is not one of the modifier's contexts, a list without the default.

A value in a left-out context is not written; a token defined only in left-out contexts and with no base has no variable and is not reported; a chain writes no link for them.

A context taken out of the list later is a `BREAKING` mode removal gated by `allowBreaking`, as a context removed from the document is; one put in is an `ADD_MODE`.

#### Collections the file already has

- **A collection with the base collection's name that holds a mode other than `default`** comes from an older sync's layout. The plan is that one warning and nothing else, and it never writes to the collection. No other collection is read that way.
- **A collection named after one of the document's modifiers** is the sum's own. A mode in it that the modifier no longer has is listed as `BREAKING` (the message, with example names, reads `the mode "dark" of collection "theme" is gone: values in it are lost, and a frame or variant pinned to it falls back to "light"`) and deleted only when `PLAN_VARIABLE_SYNC` carries `allowBreaking`. One whose default mode is a context the modifier no longer has is closed: one warning, nothing written.
- **A collection holding variables stamped for this document's tokens, named after no collection of the sum,** is reported and left alone. Its modifier, or the last part of its axis, is gone. A component file's lookup and Apply's pass over the variable a token has there, where the token's own is in the file or, in a dry run, in the plan. They still count it where the collection's one mode is `default`: it may be the base, synced under another `--collection` name.
- **A collection a library of the file already names** stops the plan in FigCraft, which keeps one collection of a name in a file: `This file uses a library that has a collection named "theme", and FigCraft keeps one collection of a name in a file. To write these variables into the library, name it with --library; or sync under another collection name.`
- **An enabled library that already has the variables** stops the plan in both targets, though nothing of it is in the file yet (`heldByLibraries`, `main/utils/enabledLibraries.ts`): one `WARNING` with `stops: true`.
  - *When it is asked:* the file has no variable stamped for this document, and of the document's collections at least one holds none of its variables by name.
  - *What stops:* a library with a variable of the same collection and name, in such a collection. `This file has enabled the library "Kit", which already has "Kit/gap", "theme/surface". A sync would make them here a second time, and a component that uses the library would find each name twice. To write these variables into the library, name it with --library; to use the library's, run the components command with --use; to give this file a set of its own, disable the library in it first.` More than three are counted: `and 12 more`.
  - *Where it reads:* `figma.teamLibrary` in Figma, only the collections of those names; `library.list {assets: true}` in FigCraft.
  - *A library that cannot be read* is answered from its lock entry, found by its name in Figma and by its id in FigCraft. Where that gives none of the names, a `WARNING` that stops nothing: `The enabled library "Kit" could not be read, so whether it already has these variables is not known; if so, this sync makes a second set of them: <reason>`. Where no library could be listed, it begins `The libraries enabled in this file could not be read, so whether one already has …`.
  - *Not looked for:* styles, which Figma does not list.

#### Axis collections, and a component's layout

**Axis collections.** A folded part axis is a collection of its own, named after the axis, with `rest` first and a mode per part key. Every component that folds the axis shares it. It is a `SumCollection` with `axis: true`; the base and the modifier collections have no `axis`. An axis named like the base collection or a modifier stops the plan, with one warning that names the axis. The sum's `layouts` holds, for each component, which axes folded and why the others did not.

**A component's layout.** A component with an axis that stays in the path gets one `WARNING`; the plan does not stop. It names each folded axis with its modes, then each axis that stays, with its reason. A component whose axes all fold gets none. The example document gives these two:

```
"button": folds "variant" (modes rest, primary), "state" (modes rest, hover, pressed, disabled); "selection" stays in the path, one variable per part: "button.selected.hover.backgroundColor" carries it together with the folded "state".
"field": "state" stays in the path, one variable per part: no rest value: "field.disabled.opacity" needs "field.opacity", which is not defined.
```

A reason is one of four: a part token carries the axis together with another folded axis; a part token has no rest value; the shared collection would hold more modes than Figma allows; or the component is `layout=parts`, which keeps every axis in the path for the reason "the component is laid out as one variable per part (layout=parts)".

#### Computed values

A value made from other tokens, not one whole reference, is a value cell (`computed: true` on the `SumCell`): the context of its own collection's mode, every other modifier at its default. One that no modifier defines, and that the contexts of exactly one modifier change, goes in that modifier's collection, with a cell for each context.

Where another modifier's context gives it another value and the variable has no cell of its own for it, the sum carries one `WARNING` for the token: `"ds.bg.mixed" is computed from "ds.bg.base", which has another value in theme=night, theme=dusk. The variable keeps the value computed at the defaults there; to give it its own, write "bg.mixed" again in the tokens of each such context.`

The token named as the source is the nearest one, through any references, that the context itself defines; two sources are joined with `, and from`.

**The way out it names.** The clause that says to write the token again is there only for the contexts where that gives the variable its value and leaves the CSS as it is: the value is the base's, no modifier earlier in `resolutionOrder` defines the token, and no later one does at its default. Where it holds for some of the contexts only, they are named in place of `each such context`, and where it holds for none the message ends at `there.`

**Two contexts together.** Where no context alone changes the value and two of different modifiers do together, or where two contexts both define the token and the one that wins is computed without the other, or where the source has another value only beside the context the cell is for, the warning names the pair: `which has another value in theme=night with density=tight`. Writing the token again would not give it its value there, so the message says no way out.

A pair is looked at only among the modifiers the token depends on, and only where Figma shows that cell; a value that three contexts together change is not looked for.

**What gets no warning.** A context left out of `figma.include` is not named. An alias follows, and a style has the plan's note about modes: neither gets it.

#### References to a folded part

A part token whose axis folds has no variable of its own unless a modifier varies it. A reference to one, from any token, goes on by the part's own cell to the token that has a variable, and is an alias of that; where the part is a value, it is that value.

A computed value of the part that two modifiers change has no variable to follow, and is written as above.

Where a mode of a component shows a part of the rest a cell ends at, directly or through tokens that are only references, the cell goes on to what that rest is. Through a token that a modifier varies it cannot, and a `WARNING` says where the value is wrong: `"ds.chip.hover.bg" leads to "ds.button.bg", whose variable shows "ds.button.hover.bg" in the mode "hover", so Figma shows another value than the document in theme=dark.` The colour and the width of a composite `border` that `tokens=` binds follow a folded part too.

#### Values Figma cannot hold

| The token | What the plan does | What it says |
|---|---|---|
| a `color` holding `currentColor`, or an alias of one | skipped | `"ds.link.ink" is currentColor, which Figma cannot hold; skipped.` |
| a style whose shadow colour or gradient stop resolves to `currentColor` | skipped | a warning |
| a `letterSpacing` in `em`, or an alias of one | skipped, and `blocked` in the Inspector | `"ds.track.wide" is a letter spacing in em, and a Figma variable bound to letter spacing carries pixels; skipped.` |
| a `letterSpacing` in `px` or `rem` | a `FLOAT` variable in pixels, with the letter-spacing scope ([Scopes](#scopes)) | |
| `transparent` | a colour at alpha 0, written as any other | |
| a reference to a `currentColor` with no `figma.value` | skipped | a message of its own |
| a reference to a token defined in one context only | written as its value | a warning |
| a token defined only in a context that is not the default | skipped | `"ds.button.pin.color" is defined only in theme=dark and has no value where theme=light, the default; a Figma variable needs a value in every mode, so it is skipped.` |

**`figma.value`.** A token whose CSS value Figma cannot hold can name the value Figma writes with `$extensions["com.toghen"].figma.value`, a `{reference}` of the token's own type (an untyped token names a reference, and takes its type): the cell is then written as an alias, and the Inspector no longer shows it `blocked`. It also covers an `em` letter spacing, whose key may name a pixel value. A key on a context's own definition counts for that context; one a context only inherits from the token's base is used where its value is unholdable and ignored where it is holdable.

The key is refused, as an error naming the token and the context:

- on a cell whose value Figma can hold: `… has a figma.value, but its value is one Figma can hold; remove the key, so that the value stays the one both outputs write.`
- on a token that is only a reference to a token Figma holds as a variable, which is a plain alias to it in every mode, with no warning, and follows that variable's modes: `"ds.chip.color" has a figma.value, but it is a reference to "ds.t.text", which Figma holds as a variable; remove the key, so that it follows the modes.`
- on a reference that does not resolve, or whose type differs;
- on a literal for an untyped token;
- when it names something Figma cannot hold either.

#### Scopes

Every variable the sync creates has the scopes of its token's purpose, the first of four sources that answers:

1. A declaration, `$extensions["com.toghen"].figma.scopes`, on the token or the nearest group above it (lib's `getGroupAttribute()`), read from the base definition.
2. The last key (the group's, for a `$root`; none for a `duration`), through `scopesOfKey()` beside `targets()` in `shared/components/groups.ts`.
3. The tokens that refer to it, in every mode of the sum, through tokens with no purpose of their own, as a union. A composite member gives its field: typography `fontFamily` `fontWeight` `fontSize` `lineHeight` `letterSpacing`, shadow `color` and offsets, blur and spread, border `color` and `width`.
4. Its `$type`:

| `$type` | Scopes |
|---|---|
| `color` | `ALL_FILLS` `STROKE_COLOR` `EFFECT_COLOR` |
| `dimension` | `GAP` `WIDTH_HEIGHT` `CORNER_RADIUS` `STROKE_FLOAT` |
| `fontWeight`, `fontFamily`, `letterSpacing` | their own field |
| `number` | every number scope but `OPACITY`, `COLOR_OPACITY` and `TEXT_CONTENT`, which a number declares to be offered to a text's content |
| anything else | `ALL_SCOPES` |

A `TIMING` and an `EASING` variable get no scopes from Toghen: Figma's documentation names none for them. A union drops the fill scopes beside `ALL_FILLS` and everything beside `ALL_SCOPES`, and keeps only scopes the variable's type takes. `[]` hides the variable from every picker; whether it is an opacity then comes from the name and the references as if it declared nothing. Code: `main/utils/purpose.ts`.

**A declaration is refused**, the token skipped whole as a reported `SKIP` naming the list and the reason, when the list:

- is not a list of Figma scope names, or names one the variable's type does not take;
- names `COLOR_OPACITY` in a run into FigCraft;
- holds `ALL_SCOPES` with another scope, `OPACITY` or `COLOR_OPACITY` with one that is neither, or `ALL_FILLS` with another fill scope;
- is redefined by a context: `"ds.x" redefines figma.scopes in theme=dark, and a variable has one list for all its modes; skipped.`

A folded part's own list is ignored, with a `WARNING`.

Variables left at `ALL_SCOPES` by their type are listed in one `NOTE`: `2 variables are offered to every field: ds.z.raised, ds.flag.beta; declare figma.scopes to narrow them.`

#### Opacity

A token is an opacity when its last key is `opacity`, its list names `OPACITY`, `COLOR_OPACITY` or both, or only opacities refer to it (it then takes their scopes, joined). It is written × 100, `toFigmaValue(value, 'number', 'percent')`, and compared with Figma in that unit, so a variable written as 0–1 by an earlier sync disagrees and is rewritten, not reported as drift.

Every cell must resolve to a number from 0 to 1, or the token is skipped whole: `"ds.button.opacity" is an opacity, a number from 0 to 1, and is 55 in theme=dark; skipped.` A token reached both by an opacity and by a plain token stays plain.

An alias joins two variables of the same unit only; otherwise the referrer is written as its own value with a `WARNING`: `"ds.button.opacity" is an opacity and refers to "ds.opacity.half", which is not one, so the value is written instead of an alias.`, or `… is not an opacity and refers to "…", which is one, …`.

#### A variable removed

`DELETE_VARIABLE` removes only a variable stamped for the key, in a collection that is still one of the document's, and only in two cases:

- **No token has it any more**, with `prune: 'remove'`. Its row: `"pad" in "Demo" has no token any more; it is removed at the end of the run.`
- **The document now places it in another collection**, when the request allows breaking: planned after the replacing variable is created and the aliases to the old one are re-pointed (`after` holds it back if the create failed).

Never one that another token of the plan takes, by the name a person gave it: it is that token's from there on, and no `BREAKING` row lists it. Once it is removed, the stamp of each person's copy of it is removed too (`strip`), and its `BREAKING` row names them: `…; the old variable is removed; its copy "color/label copy" (VariableID:1:9) keeps no stamp.`

### Style sync operations

| Operation | Description |
|---|---|
| `CREATE_STYLE` | Create a new text, effect, or paint style; optional `bindings` bind its fields to existing variables. |
| `UPDATE_STYLE` | Update an existing style's properties; a text style's bindable fields are unbound first, then optional `bindings` are made. `changes` names the fields that differ, for `--verbose` |
| `RENAME_STYLE` | `{ styleId, name, path, message }`: give a style a person renamed its token's name again. First in the plan, since it may free a name another style takes. `message` says so: `The style of "Demo.lead" was renamed "Intro" in Figma; it is named "lead" again.` The screen draws it on the step's one row, and the command line prints it as a warning. Counted as `renames`, and not among the `warnings` |
| `DELETE_STYLE` | `{ styleId, styleName, tokenPath, strip? }`: remove a style no token has any more. Planned only with `prune: 'remove'`, beside its `BREAKING` row, `The text style "lead" has no token any more; it is removed at the end of the run.` `strip` as for `DELETE_VARIABLE` |

`bindings` is `Array<{ field: string; variableId: string; index?: number }>`, beside `props`, which still carry every resolved value. `field` is a `VariableBindableTextField`, or a `VariableBindableEffectField` on effect layer `index`. Every `variableId` is a real Figma id, never symbolic: a style plan binds only to variables that already exist. When a variable is missing at execute time, the operation fails before the style is touched.

**Text styles.** A letter spacing in `em` is written as a percentage of the font size, `{ unit: 'PERCENT', value: em × 100 }`. A typography member that is not one of Figma's text style fields (`fontVariantNumeric`) is left out, with nothing said.

### Binding operations

| Operation | Description |
|---|---|
| `BIND_VARIABLE` | Bind a variable to a node property (scalar or paint). A property that is a `field` binding of the field table is bound through the field writer; `fills[0].color` and `strokes[0].color` bind the first paint |
| `APPLY_TOKEN` | Apply: write one token on one field of one layer, through the field writer. No stamp |

#### Apply a token to layers

```typescript
{ type: 'PLAN_APPLY'; payload: { tokens: string; field?: string; scope: QueryScope; kinds: ('frames' | 'instances' | 'components')[] } }

{
  kind: 'APPLY_TOKEN';
  nodeId: string;
  nodeName: string;
  field: string;             // a field of the field table
  path: string;              // the token's path, without the collection
  variableId?: string;       // the token's variable, where the field binds it
  value?: VariableValue | number[];   // set with `context` when the field, or part of it, is written as the value:
  context?: string;          //   the core's value at the declared defaults, and their mode name
  written?: string;          // the line saying so, before Execute: `"fills" of "Card": the colour's alpha is written as its value in "light"; …`
}
```

- **`tokens`** is a token's path or a group's, braces optional. A group's tokens are those `tokens=` takes (`DesignSource.group`), and each reaches fields by its last key through the same table (`planOf`).

  One token takes `field`, or, without it, reaches a field by its last key, a group's own token (`$root`) by the group's.

  The fields one token of a type can be given are `applyFieldsFor(type)` (`shared/components/fields.ts`): those whose token column takes the type on a frame, less the style fields, `effects` and `layoutGrids`; the Apply pane offers only these.

  `field` with a group, a name that is not a field with a token column, and a path that names neither a token nor a group are each an `ERROR` with `INVALID_QUERY`; no loaded document is one with `NO_RESOLVER`.
- **`kinds`** picks layers by Figma type: `frames` is `FRAME` and `SLOT`, `instances` is `INSTANCE`, `components` is `COMPONENT` (set members included). The scope is walked as `QueryEngine` walks it, every layer at any depth. The field table is read with an instance and a component definition as a `FRAME`.
- **Rows.** One `APPLY_TOKEN` per layer and field. A key with no field on the layer is a `SKIP` on it (`path` is the layer's name); a field the layer's kind has not is a `SKIP` too.

  A token whose type the field does not take, that names no variable in this file (by `tokenPathToVariableName`), names two, or names one of the wrong type, is one `WARNING` (`path` is the token), said once however many layers it reaches; its operations are left out.

  So is a style field, a gradient, and any token on `effects` or `layoutGrids`: those are written part by part, by a component file.
- **Summary.** `{ total, applies, written, skips, warnings }`, `written` counting the operations with a `written` line.
- **Execute.** `EXECUTE_APPLY` runs the plan through `runOperations`. An applied `APPLY_TOKEN` answers `figmaId`, the variable, when the field was bound whole; none when it, or part of it, was written as its value in the operation's `context`. Nothing is stamped.

### Plan-only operations

Never executed. They carry the plan's findings to the UI.

| Operation | Description |
|---|---|
| `SKIP` | A path the plan writes nothing for: Figma agrees, holds a local edit, or cannot take the value ([A skip](#a-skip)) |
| `NOTE` | Something said that is neither a problem nor a step: the variables left offered to every field, the variables or styles no token has any more (`3 variables are left over: …`), a token given the same value twice in a load, a row of a discovery or a relink. Carries `message`. Shown by the dry run and in the run report, not counted as a warning |
| `SWAP_COMPONENT` | A relink plan's row: one stamped instance a build would swap to another component. Carries `path` (the kept file's name) and `message`, the step's summary (`"Glyph" in "Badge/Tone=calm" swaps from … to …`). Only `PLAN_RELINK` makes it |
| `WARNING` | Something the user should know. Carries `message`, an optional `path`, and `stops: true` when the plan cannot go on ([A warning](#a-warning)) |

#### A skip

- **`reason`** is the sentence, naming the token, and the context where there is one. `unchanged`: the document and Figma agree. `drifted`: **Figma holds a different value than the last sync wrote**, so the path is skipped to protect a local edit, not because nothing changed.
- **`message`**, optional, carries detail the short reason cannot.
- **`cause`** says why, one word of a closed set ([A skip's cause](#a-skip-s-cause)).
- **`reported: true`** marks a skip the command line prints among the rows worth reading: a text style with no family Figma can load, a refused scope declaration, an opacity outside 0 to 1, a variable of another type, a copy.

A person's copy of a variable or a style this document's sync wrote is one reported `SKIP` each, `path` the token its stamp names: `"color/label copy" (VariableID:1:9) is a copy of Toghen's "color/label", left alone`.

#### A warning

It says drift, a coverage gap, a type clash, variables or styles another document wrote that the plan takes by their names, a mode the document does not declare, a component's layout, or a default mode that is not the document's: `Figma's default mode for collection "X" is "Y", but the document's default is "Z". Figma cannot reorder modes or reassign the default, so nodes bound to these variables will resolve to "Y" unless the collection is recreated.`

A command-line run stops whole on a warning with `stops: true`:

- a sum that cannot be built;
- a collection over the mode limit;
- a base collection or an axis that shares a modifier's name;
- a base collection built by an earlier sync;
- in FigCraft, a collection named as one of a library the file uses.

#### A skip's cause

`SkipCause`, in `shared/operations.ts`. Every skip of the variable and style plans carries one, and a new skip site in either plan must pick one; the type keeps `cause` optional, since the other plans' skips (Apply's, discovery's) carry none yet.

| `cause` | Plan | The skip, and its `reason` | The command line's word |
|---|---|---|---|
| `unchanged` | both | Figma holds what the document says: `unchanged` | `unchanged` |
| `drifted` | both | Figma holds something else than the last sync wrote, a local edit left alone: `drifted`, with its `message` | `drifted` |
| `copy` | both | a person's copy of a variable or style the sync wrote (reported) | `copies` |
| `unsupported-type` | both | no variable or style holds a token of this type: `"<path>": unsupported token type <type>`, `none` for a token with no type | `unsupported type` |
| `refused-routing` | both | the token's purpose asks for what a variable cannot hold, a list of scopes or an opacity; or its name in its collection is an earlier token's (reported): `"<path>" and "<other>" are both "<name>" in the collection "<collection>", which holds one variable of a name; "<path>" is skipped. Rename one of them.` In the style plan, its name is an earlier token's of the same kind of style (reported): `"<path>" and "<other>" are both the effect style "<name>"; "<path>" is skipped. Rename one of them.` | `refused` |
| `closed-collection` | variables | the token's collection is one nothing may be written to: `"<path>" is not written: <why>` | `in a closed collection` |
| `type-conflict` | variables | the variable the token is linked to has another type (reported): `"<path>" is <type> in the document but the variable it is linked to is <type>. A Figma variable cannot change type — delete "<name>" in Figma to have it recreated.` Where only the name finds it: `… but a <type> variable named "<name>" already exists. Figma cannot change a variable's type — delete it to have it recreated.` | `type conflict` |
| `cannot-write` | variables | a value no Figma variable can hold, one row per context: `"<path>" cannot be written in <collection> / <mode>: <why>`; or the variable of another token, which is skipped and so not renamed back, holds its name: `"<path>" is not written: its name is held by the variable of another token`, after a `WARNING` that names both | `cannot be written` |
| `cannot-build` | styles | a style the token's value cannot be built into: `"<path>" cannot be built in <mode>: <why>` | `cannot be built` |
| `no-font` | styles | a text style whose stack names no family Figma lists (reported) | `no font` |
| `font-not-loaded` | styles, at execute | a family listed and then not loaded (reported) | `font not loaded` |

**A value the core refuses to compute** for its type (lib, [Token values](https://codeberg.org/Toghen/lib/src/branch/main/reference.md#token-values): a colour that mixes `currentColor`, a dimension that resolves to `8px 13px`) is one such skip, never the stop of a plan: `cannot-write` in the variable plan, with the core's reason after the colon, in the document's names (and the member of a composite), and `cannot-build` in the style plan.

A reference to a token the plan skips, where no earlier sync made it a variable, is written as its value, with a `WARNING` that it does not follow the token.

`readToken` (`main/utils/resolverModes.ts`) reads the token's type where the core gives no value. The Inspector shows the token `blocked` with the same reason; a component file that binds it is stopped by the engine's own check; an export still stops on it.

**Each plan lists only the tokens it is for.** The variable plan has no row for a token the style plan builds, and the style plan none for a variable's token ([ruled](https://codeberg.org/Toghen/figma/src/branch/main/decisions.md#ruled-the-nine-issues-of-24-october-2026)): such a row recorded nothing that happened in that plan, and counted one token in both.

A plan's **summary** (`PlanPayload.summary`, built by each engine's `summarizePlan()`) counts, for a variable plan: `total`, `creates`, `updates` (`SET_VARIABLE_VALUE` and `STAMP`), `skips`, `skipsByCause`, `drifted` (a subset of `skips`), `modes`, `warnings`, `renames`, `breaking`, `scopes` (the `SET_VARIABLE_SCOPES` it carries).

A style plan counts `total`, `creates`, `updates` (`UPDATE_STYLE` and `STAMP`), `skips`, `skipsByCause`, `drifted` (a subset of `skips`), `warnings`, `renames`, `breaking`. A scaffold plan counts `total`, `creates` (the collection, if it makes one, and the variables), `binds`, `skips` and `warnings`; an apply-bindings plan the same without `creates`.

```typescript
interface PlanCounts {
  [count: string]: number | SkipCounts | undefined;
  skipsByCause?: SkipCounts;   // the variable and style plans: their skips by cause, only the causes the plan holds; the sum is `skips`
}
type SkipCounts = Partial<Record<SkipCause, number>>;
```

### Plan consistency

A plan is a dependency graph: `CREATE_COLLECTION` produces a symbol that `CREATE_VARIABLE` consumes, and so on. `main/utils/planSymbols.ts` checks it when the plan is built, and any reference no operation in the plan satisfies becomes a `WARNING`, once per dangling symbol rather than once per dependent.

There is no separate `dryRun` execution mode: *Plan* already shows what would happen without touching the file, so a second look-but-don't-touch command would be redundant, and the check it justified is a property of the plan rather than of a way of running it.

### Drift

A plan compares the document's value against what Figma actually holds, in Figma's own representation, via `figmaValuesEqual()`. The comparison uses a **relative** tolerance: Figma stores float32, so `0.4` reads back as `0.4000000059604645` and an exact comparison would report every value in the file as edited.

Drift is a field Figma reports otherwise than right after Toghen wrote it: its hash is not the one in the object's stamp ([The stamp](#the-stamp), [Stamps on variables and styles](#stamps-on-variables-and-styles)). It is seen whether or not the document moved too. A drifted variable mode or style is kept and reported as a `SKIP` with `reason: 'drifted'`, whose message ends `pass --overwrite-drift to write the document's value.`; with `overwriteDrift` it is written with the document's value and stamped.

Where Figma reports what the stamp says, it holds exactly what was written, and the plan compares the document with it: a variable's mode by `figmaValuesEqual()`, a style by every field it writes, both with float32's relative tolerance. It writes where they disagree.

One difference on a style is not drift: a field that Figma reports otherwise only because a variable it is still bound to has another value (`editedFields` in `main/utils/tokenStamps.ts`). For an effect style, whose bound and plain values come back together, the receipt keeps a second hash, of the effects without what their variables give.

Such a field holds what the document asks for as long as it is bound to the variable the document names, whatever value the variable has, so a style whose only difference is a variable's value is `unchanged`: the variable plan is what writes that value, or keeps a person's.

A receipt counts only for the object it is on, and only for one found by its stamp: a variable or style adopted by name is written whole, and so is a mode Figma holds no value in. The variable or style another token of the document is linked to is never adopted ([specs](https://codeberg.org/Toghen/figma/src/branch/main/specs.md#sync-state-persistence)). The first write under a token to an object stamped for another starts its stamp again.

Scopes drift the same way. The stamp holds a receipt for the scopes Figma reported after Toghen wrote them, sorted, since Figma stores them in an order of its own.

Figma's as the receipt says: rewritten where the plan's differ. Figma's otherwise: kept, and the path's drift message says `The scopes were changed in Figma since the last sync (Figma holds …; the document asks for …). They are left alone rather than overwritten; pass --overwrite-drift to write the document's scopes.` No receipt for them: rewritten when Figma holds `ALL_SCOPES` (or `LETTER_SPACING` for a `letterSpacing` token), what older Toghen wrote; anything else counts as drift.

### One comparison, two readers — `main/utils/correspondence.ts`

The comparison itself is not in the engine. `compareToken()` answers where one
token stands, and both `VariableSyncEngine` (to decide operations) and
`INSPECT_CORRESPONDENCE` (to describe a state) read it. Two implementations
would eventually disagree, and a pane would report drift beside a plan that
reports none.

It separates two facts that are easy to conflate:

| Fact | From | Conclusive? |
|---|---|---|
| **agreement**: does Figma hold what the document asks for? | `toFigmaValue` + `figmaValuesEqual` | yes, wherever a variable exists |
| **provenance**: has Figma moved since Toghen wrote it? | the variable's stamp | yes, wherever Toghen wrote |

Each mode carries both: `written` (the stamp has a receipt for it and Figma holds
a value there), `drifted` (written, and Figma now reports something else) and
`agrees`. `staleModes()` and `driftedModes()` are the engine's view of the
answer; `describeState()` is the Tokens pane's.

### Correspondence states

`describeState()` names a token's **condition**. None of these names says what a sync would do. The plan is the only thing that speaks in the future tense.

| State | Meaning |
|---|---|
| `current` | Figma holds the document's value in every mode the token declares |
| `drifted` | They differ, and the stamp proves *Figma* moved since Toghen wrote it, whether or not the document moved too |
| `outdated` | They differ, and Figma still holds what Toghen wrote: the *document* has moved |
| `absent` | No Figma variable holds this token |
| `adopted` | A variable of this name and type exists that Toghen did not write |
| `blocked` | A type that varies by mode, a type no variable can hold, a value the core refuses to compute (with its reason), or a name taken by a variable of the wrong type |
| `not_inspected` | Backed by a Figma style. Styles are not compared yet: shown rather than omitted, so the counts reconcile |

`current` and the plan's `SKIP — unchanged` differ in one case. Where both sides hold the same value and the stamp does not record it, the state is `current` with a note, since a direct comparison finds no difference; the plan still writes that value again, which changes nothing in Figma and records it.

### Operation summary

```typescript
interface OperationSummary {
  total: number;
  applied: number;
  /** Planned skips, prerequisite failures, and cancellations. A plan's warnings, notes and breaking rows are not counted here: the plan counted them under their own names. */
  skipped: number;
  failed: number;
  /** Not attempted because the run was cancelled — counted apart from failures. */
  cancelled: number;
  durationMs: number;
  results: OperationResult[];
}
```

`runOperations` carries every `SKIP`, `WARNING`, `BREAKING` and `NOTE` into `results` as `skipped`, and counts only the skips among them, with the operations whose prerequisite failed and the cancelled ones, so that nothing is counted under two names.

A *plan* summary is separate and per-engine. In `VariableSyncEngine.summarizePlan()`, `drifted` is a **subset** of `skips` (a drifted path is skipped), and the same count as `skipsByCause.drifted`. The command line therefore prints the causes, `52 skips (48 unchanged · 4 drifted)`, and no drifted count beside them.

### One row per thing that happened

A drifted path emits a `SKIP` only, with the explanation on it as its `message`: one event is one row, and the summary counts it once.

The one case where the `WARNING` still stands alone is a path that is **both drifted and stale**: `dark` edited in Figma while `light` moved in the document. There is no `SKIP` then, because the path does have work to do, so the plan reports the drift as a `WARNING` beside the writes. Attaching the message only to the skip would have lost that report entirely.

---

## Conventions JSON schema

A conventions file is a JSON array of convention objects:

```json
[
  {
    "id": "button-fill",
    "pattern": "{component}/{variant}/fill",
    "property": "fills[0].color",
    "nodeTypes": ["INSTANCE", "FRAME"],
    "variableType": "COLOR",
    "description": "Background fill colour per button variant"
  }
]
```

### Field reference

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | ✅ | Unique slug-style identifier |
| `pattern` | `string` | ✅ | Variable name template with `{component}` / `{variant}` tokens |
| `property` | `string` | ✅ | Figma node property to bind (see [Supported Node Properties](#supported-node-properties)) |
| `nodeTypes` | `string[]` | ✅ | Figma node types this convention applies to |
| `variableType` | `string` | ✅ | Expected Figma variable resolved type |
| `description` | `string` | — | Human-readable explanation |

### Pattern tokens

| Token | Resolves to |
|---|---|
| `{component}` | Component name (or main-component name for instances) |
| `{variant}` | Slash-joined variant property values (e.g., `Primary/Large`) |

If a node has no variants, `{variant}` resolves to an empty string.

### Variable type values

| Value | Figma variable type | Typical token types |
|---|---|---|
| `COLOR` | Color variable | `color` |
| `FLOAT` | Number variable | `dimension`, `letterSpacing` (not in `em`), `number`, `fontWeight` |
| `STRING` | String variable | `string`, `fontFamily` (a stack becomes its first family) |
| `BOOLEAN` | Boolean variable | `boolean` |
| `TIMING` | Timing variable, in seconds | `duration` |
| `EASING` | Easing variable | `cubicBezier` |

### Validation rules

- The text must be JSON, and its root value an array
- Every item must be an object
- `id`, `pattern`, `property`, `variableType` must be non-empty strings
- `nodeTypes` must be an array of names of Figma layer types, as the Plugin API spells them (`FRAME`, `COMPONENT_SET`, `TEXT`); an empty array is accepted, and applies to no layer
- `variableType` must be one of the six in the table above
- Violation → an `ERROR` response with code `INVALID_CONVENTIONS`, whose `commandType` is `LOAD_CONVENTIONS`

A name that is not one is refused with the names there are, since it would match nothing: `Convention "fill" has the "variableType" "color", which Figma does not have; the variable types are BOOLEAN, COLOR, EASING, FLOAT, STRING, TIMING.` For a layer: `Convention "fill" has the "nodeTypes" name "FRAMES", which no Figma layer has; the layer types are …`. A page and the document are no layers. Both lists are in `shared/conventions.ts`, and the compiler holds them against Figma's typings.

---

## Supported node properties

### Spacing & layout

| Property | Notes |
|---|---|
| `paddingLeft` | |
| `paddingRight` | |
| `paddingTop` | |
| `paddingBottom` | |
| `itemSpacing` | Gap between auto-layout children |
| `width` | |
| `height` | |

### Radius

| Property | Notes |
|---|---|
| `cornerRadius` | All corners |
| `topLeftRadius` | |
| `topRightRadius` | |
| `bottomLeftRadius` | |
| `bottomRightRadius` | |

### Stroke & opacity

| Property | Notes |
|---|---|
| `strokeWeight` | |
| `opacity` | |

### Color

| Property | Notes |
|---|---|
| `fills[0].color` | Bind a COLOR variable to the first fill's paint color |
| `strokes[0].color` | Bind a COLOR variable to the first stroke's paint color |

> `fills[0].color` and `strokes[0].color` use `setBoundVariableForPaint` internally, so the variable must be of type `COLOR`.

Binding fails where there is no solid paint to bind, naming the layer by its id:

- on a layer with no paint: `Property fills[0].color requires at least one paint on node <id>`;
- on one whose first paint is a gradient or an image: `Property fills[0].color requires first paint to be SOLID on node <id>`.

### Text

| Property | Notes |
|---|---|
| `characters` | Character content (STRING variable) |
| `fontFamily`, `fontStyle` | A font's halves (STRING variables) |
| `fontWeight`, `fontSize`, `lineHeight`, `letterSpacing`, `paragraphSpacing`, `paragraphIndent` | FLOAT variables; a line height or letter spacing in pixels only |

The two rows of font and text fields are bound on the whole text in a component file. From a convention they are passed to `setBoundVariable`, which Figma's typings accept and which is not measured.

### Custom properties

A property the [field table](#the-field-table) binds with `field` is written by the field writer, as a build writes it. Any other string is forwarded verbatim to `setBoundVariable(property, variable)`, and Figma refuses a name it does not bind. This allows binding to less-common Figma properties as they are exposed by the API.

---

## Token type → Figma target map

Defined in `shared/tokenTypeMap.ts`. Maps W3C token types to their corresponding Figma sync targets:

| Token Type | Figma Target |
|---|---|
| `color` | Variable (COLOR) |
| `dimension` | Variable (FLOAT) |
| `letterSpacing` | Variable (FLOAT) in pixels, scoped to letter spacing; in `em` it is skipped |
| `boolean` | Variable (BOOLEAN) |
| `number` | Variable (FLOAT) |
| `string` | Variable (STRING) |
| `fontWeight` | Variable (FLOAT) |
| `fontFamily` | Variable (STRING) |
| `duration` | Variable (TIMING) in seconds; in FigCraft a FLOAT, in milliseconds |
| `cubicBezier` | Variable (EASING); skipped by a FigCraft before 0.21.0 |
| `typography` | Text Style |
| `shadow` | Effect Style |
| `gradient` | Paint Style |

---

## Figma token adapter

Converts between token values and Figma-native values:

### What an export is, and is not

`exportToJSON` writes a **DTCG token file**: resolved values for one mode. That
is a different document from a resolver document, which
declares `sets`, `modifiers` and `resolutionOrder` and produces those values.

**An export loads back as a token file**, not as the document it came from: `LOAD_DOCUMENT` loads it through the core's `load` as one collection holding the one combination exported (see [*The load*](#the-load)). The modifiers, contexts and references of the document are not in it.

The export carries the system's declared version at its root:

```json
{
  "$extensions": { "com.toghen": { "version": "1.4.0" } },
  "color": { "bg": { "$type": "color", "$value": "#1a1a2e" } }
}
```

The token format [allows `$extensions` on any group](https://www.w3.org/community/reports/design-tokens/CG-FINAL-format-20251028/#x6-3-2-extensions), and a token file's root is a group. It cannot collide with a token, because the format [forbids token and group names beginning with `$`](https://www.w3.org/community/reports/design-tokens/CG-FINAL-format-20251028/#x5-1-1-character-restrictions). The export gates the version on the same *Include $extensions* switch as the per-token records: the control names `$extensions`, and writing vendor data into a file where the user asked for none would contradict it.

### `toFigmaValue(value, type, unit?)` → Figma-compatible value

- Colors: hex string → Figma RGBA
- Dimensions: `{ value, unit }` or string → pixels
- `unit: 'percent'`: the number is an opacity, written × 100, since Figma reads a variable bound to opacity as a percentage
- Durations: `{ value, unit }` or string → seconds, or milliseconds with `unit: 'milliseconds'`, for FigCraft
- Cubic Bézier curves: four numbers → `{ type: 'CUSTOM_CUBIC_BEZIER', easingFunctionCubicBezier: { x1, y1, x2, y2 } }`; an `x` outside 0 to 1 is refused

### `fromFigmaValue(figmaValue, type, resolveAliasName?)` → token-compatible value

- Figma RGBA → hex string
- Pixels → `{ value, unit }` object
- `TIMING` → `0.2s`; `EASING` → `cubic-bezier(…)`, or the name Figma gives a curve of its own
- `VariableAlias` → `→ <target name>`, resolved through the optional third
  argument, which the caller supplies because only it holds the variable index
- A composed colour, `{ color, opacity }` → each part read the same way, the opacity
  as a percentage to two decimals: `→ ink at 60%`, `#ffffff at → fade`

The alias case is checked **before** the type, and that ordering matters: an alias is an object with no `r`/`g`/`b`, so a COLOR variable pointed at another variable used to fall through to `clamp01(undefined ?? 0)` and read back as a confident `#000000`. It went unnoticed because the function had no production callers until the Tokens pane, which is also the one place in the plugin where a Figma value is shown to a person rather than compared, and therefore the one place a silently wrong value would be believed.

---

## Figma style adapter

Maps resolved composite tokens to Figma style properties:

| Method | Input Type | Output |
|---|---|---|
| `toTextStyleProps(token)` | typography token | Figma text style properties |
| `toEffectStyleProps(token)` | shadow token | Figma effect style properties |
| `toPaintStyleProps(token)` | gradient token | Figma paint style properties |

---

## Permutation utilities

Nothing in the plugin builds every combination of contexts: loading, the token graph, the plans, component files and the export all read the sum (`resolveSumModes`, cached per document), and the export resolves only the one combination asked for. A modifier with no default cannot build the sum, so loading such a document is refused: `Modifier "x" declares no default context.`, once per such modifier, saying the sum needs one.

Mode names come from `@toghen/lib`, not from the plugin:

- `resolver.getModeName(permutation)` converts a `ResolverInput` into a deterministic mode name (e.g. `{ theme: 'dark', density: 'compact' }` → `"dark/compact"`), joined in modifier declaration order, with omitted modifiers contributing their default.

The plugin keeps no copy of its own: these names are written into the user's Figma file as collection modes, so lib and the adapter must agree exactly or a rename would create duplicate modes instead of reusing existing ones.

---

## Stamps on variables and styles

The variable and style syncs keep a [stamp](#the-stamp) on each variable and style they write; `main/utils/tokenStamps.ts` holds what they add to it. `is.token` is the key the sync gives the object: a token's lookup path (`Demo.color.primary`), or a chain link's own key.

| On | Receipt field | Hash of what Figma reports |
|---|---|---|
| a variable | its mode's id, one per mode written | `valuesByMode[modeId]` |
| a variable | `scopes` | `scopes`, sorted |
| a text style | `fontName`, `fontSize`, `lineHeight`, `letterSpacing`, `textCase`, `textDecoration`, `boundVariables` | those fields; `fontName` as `{ family, style }`, without the `variationSettings` Figma reads back with it |
| an effect style | `effects` | `effects` |
| an effect style | `effects, unbound` | `effects`, without the values their variables give |
| a paint style | `paints` | `paints` |

| Export | Signature | What it does |
|---|---|---|
| `stampWritten` | `(object: Stamped, token: string, reported: Record<string, unknown>) => void` | adds `receiptOf(reported)` to the object's receipt under `token`; a stamp for another token starts again |
| `reportedScopes` | `(scopes: readonly VariableScope[]) => VariableScope[]` | scopes as a receipt hashes them: sorted |
| `reportOf` | `(style: BaseStyle) => Record<string, unknown>` | what Figma reports for the fields a style plan writes, by the table above |
| `styleReceipt` | `(style: BaseStyle) => Record<string, string>` | the receipt a style's stamp holds: `receiptOf(reportOf(style))`, with `effects, unbound` on an effect style |
| `editedFields` | `(style: BaseStyle, receipt: Record<string, string>) => { moved: string[]; edited: string[] }` | `moved`, the fields Figma reports otherwise than the receipt; `edited`, those of them that a variable they are bound to does not explain |
| `localStyles` | `() => Promise<Array<{ style: BaseStyle; styleType: 'TEXT' \| 'EFFECT' \| 'PAINT'; stamp?: Stamp; moved?: true; copyOf?: BaseStyle }>>` | the file's local styles, each with its stamp when it is Toghen's (`moved` when the stamp names another id), and each person's copy of one with `copyOf`, its original, and no stamp (`sortOut`) |
| `migrateRootRecord` (`rootRecord.ts`) | `(resolver: Resolver, conversionMap: TokenTypeConversionMap, options?: { dryRun?: boolean }) => Promise<void>` | turns an older build's root record (`toghen/extensions` and its shards) into stamps, once, and deletes it. A field the record says was written (a variable's mode, a style's field) is taken as written only where Figma holds the document's value; any other is stamped `UNPROVEN` and reads as drift. The stamps are worked out in `unwrittenStamps` (runtime state, by object id), which `getStamp` reads for an object with no stamp of its own, and written at the end. With `dryRun` nothing is written and the record stays: the stamps stay in memory for the dry run's plans, until the next load. Never throws |

The executor stamps each write as it lands: `CREATE_VARIABLE` (with its scopes), `SET_VARIABLE_VALUE` (its mode), `SET_VARIABLE_SCOPES`, and `CREATE_STYLE` and `UPDATE_STYLE`, which replace the whole stamp; `STAMP` writes it again as it is, with the object's id.

Where a writer takes the operations (`writeOperationsWith`, the FigCraft target), `runOperations` stamps them all after the last one (`stampWrites`).

`indexFigmaCollections()` sorts the variables with `sortOut`: `variablesByToken` holds Toghen's (`moved` on one whose stamp names another id), and `copies` each person's copy with its original.

A mode is stamped only once its value has been applied, which is what makes re-planning a resume: after a partial or cancelled run, the next plan contains exactly what did not land.

**Export.** With *Include $extensions*, a token's stamp is written as `$extensions['com.toghen.figma'].stamp`, beside whatever the token already holds there, for reading, without its `id`; a copy's is not written. Loading a document never reads it back: a target's ids and receipts belong to one file.

---

## The stamp

What Toghen keeps on each object it writes in a Figma file: a variable, a variable collection, a style or a node. Shared plugin data, namespace `toghen`, one key, `stamp`, holding JSON. `main/components/stamp.ts` reads and writes it. Ruled in [decisions](https://codeberg.org/Toghen/figma/src/branch/main/decisions.md#ruled-the-stamp-one-receipt-per-object-for-every-target-20-october-2026); the variable and style syncs read and write it ([Stamps on variables and styles](#stamps-on-variables-and-styles)), and so does the component sync, on every set, member, layer and artboard frame (see *Component files*, *Stamps*). Collections carry none yet (see [specs](https://codeberg.org/Toghen/figma/src/branch/main/specs.md#the-stamp-module-first-step-of-the-ruling-built-20-october-2026)).

```typescript
interface Stamp {
  is: Identity;                      // what the object is
  id?: string;                       // the Figma id of the object it was written on; absent on a stamp written before it was recorded
  receipt: Record<string, string>;   // field Toghen owns → hash of what Figma reported right after the write
  bound?: Record<string, { id: string; name: string; alpha?: number }[]>; // a layer's field Toghen bound → the variables it was bound to when written; absent on a stamp written before it was recorded. `alpha`, in Figma: the opacity Toghen wrote beside a colour, where the layer's modes make it another than the default's
  placed?: { x: number; y: number }; // a set or an artboard's frame: where Toghen last put it
  fingerprint?: string;              // a set or an artboard's frame: what the last real run that finished it would write, hashed (`fingerprintOf`)
  document?: string;                 // a set or an artboard's frame: the token document of the last run with one that finished it, by the name token paths start with (`documentNameOf`)
}

interface Identity {                 // one facet or more; a member's root is a member and a layer
  token?: string;      // a variable or a style: the token it holds, by the path the sync keys it by
  modifier?: string;   // a collection of one modifier: the modifier's name
  base?: true;         // the base collection
  component?: string;  // a component set: the component's name in the file
  member?: string;     // a member: its combination, `Axis=value, Axis=value`
  address?: string;    // a layer, the root included: its address in the file
  artboard?: string;   // an artboard's frame: the artboard's name in the file
}
```

| Export | Signature | What it does |
|---|---|---|
| `NAMESPACE`, `STAMP_KEY` | `'toghen'`, `'stamp'` | where the stamp is kept |
| `setStamp` | `(object: Stamped, value: Stamp) => void` | writes the stamp, replacing the one there, with `id` the object's own whatever `value` names. `Stamped` is `PluginDataMixin & { readonly id: string }` |
| `getStamp` | `(object: PluginDataMixin) => Stamp \| undefined` | the stamp, or `undefined` for none or one it cannot read. Never throws. Of a stamp edited by hand it keeps what has the shape above and drops the rest; one with no identity facet, or no `receipt` object, is none |
| `receiptOf` | `(reported: Record<string, unknown>) => Record<string, string>` | each field's hash, from what Figma reports for it read back after the write |
| `UNPROVEN` | `'unproven'` | a receipt's hash for a field Toghen owns but cannot prove Figma holds what it wrote (after an older build): no report hashes to it, so the field reads as drift until Figma holds the source's value |
| `hashOf` | `(value: unknown) => string` | FNV-1a over the value's JSON with every object's keys in order, so key order does not change it |
| `stampOn` | `(node: PluginDataMixin) => Stamp \| undefined` | the stamp, or what a node's keys from before the stamp say (see *Component files*, *Stamps*) |
| `updateStamp` | `(node: Stamped, change: Partial<Stamp>) => void` | writes the stamp with `change` over the one there (`is` merged, `receipt` and `placed` replaced when given), with the node's id, unless it would not change, and deletes the node's old keys |
| `isOwn` | `(object: { id }, stamp: Stamp) => boolean` | whether the stamp is the object's own: its `id` is the object's, or it has none |
| `sortOut` | `<T extends { id }>(objects: readonly T[], stampOf: (object: T) => Stamp \| undefined, find: (id: string) => T \| null \| undefined \| Promise<…>) => Promise<Sorted<T>>` | sorts stamped objects into `ours` (in the order given), `moved` (those of `ours` whose stamp names another id) and `copies` (`{ copy, of }`), by the rule below. Objects with no stamp are left out |
| `sortNodes` | `<T extends SceneNode>(nodes: readonly T[]) => Promise<Sorted<T>>` | `sortOut` for nodes, an original found by `figma.getNodeByIdAsync` wherever it is |
| `strip` | `(object: PluginDataMixin) => void` | removes the `toghen/stamp` key from a person's copy whose original a run deletes, and nothing else of it |
| `stripNodes` | `(ids?: readonly string[]) => Promise<void>` | `strip` for each node a deletion step names that is still in the file |
| `copiesFinder` | `() => (gone: SceneNode, inside?: boolean, stay?: ReadonlySet<string>) => SceneNode[]` | reads every page's stamped nodes once; the function it returns gives the nodes outside `gone` whose stamps name the id of `gone` or, unless `inside` is false, of a node in it. `stay` holds the ids of nodes in it that outlive it, which are passed over with what is in them. Every page must be loaded |
| `outermost` | `<T extends BaseNode>(nodes: readonly T[]) => T[]` | those of `nodes` inside none of the others: the copies a row names |
| `keepsNoStamp` | `(copies: { id, name }[]) => string` | what a deletion's row says of the copies it strips: `its copy "Footer" (12:3) keeps no stamp` |
| `stampedAs` | `(facet) => { namespace, keys }` | the `sharedPluginData` of a `findAllWithCriteria` that finds the nodes of one facet, `component`, `member`, `artboard` or `address`: by the stamp's key or the facet's old key |

**A copy carries the stamp.** Duplicating an object in Figma takes its shared plugin data along, so a person's copy holds the stamp of the object it was made from, `id` included; the `id` tells them apart ([ruled](https://codeberg.org/Toghen/figma/src/branch/main/decisions.md#ruled-a-copy-carries-the-stamp-20-october-2026)). `sortOut` is the one place that decides, and every reader that groups objects by their stamps goes through it.

Of the objects whose stamps name one id that is not their own: where the object with that id exists and its stamp is its own, it is Toghen's and they are its copies; where it is gone, the one with the lowest Figma id, in JavaScript's string order, is the original moved, and the rest copies of it.

A copy is never written, never deleted, and never counted as Toghen's; the original moved is adopted, and its next write records its own id. A stamp with no `id` is its object's own.

**A copy whose original Toghen removes** loses its stamp in the same run ([ruled](https://codeberg.org/Toghen/figma/src/branch/main/decisions.md#a-copy-whose-original-toghen-removes-ruled-20-october-2026)): each step that deletes an object Toghen wrote carries the ids of the person's copies of it, and of the nodes in it, in `strip`, and strips them once the deletion runs, never when it is not taken. A stripped copy is a plain object of the person's, with no stamp: never adopted, never removed.

A receipt never holds a value. A receipt's field names are the caller's, one per thing Toghen owns on the object (a variable's value in one mode, its scopes; a layer's fields), and a variable's modes are named by their Figma mode ids. Those ids, and the stamp's own `id`, live only in the stamp, inside the Figma file they belong to: never in the token file, as a source or in an export. Export writes a stamp out for reading only, and loading a document never reads it back.

---

## Component files

A design system describes each Figma component in a file, `<component>.component.kdl`, in its own repository. The file is a [kdlet](https://codeberg.org/egildo/kdlet) file: kdlet reads it and evaluates it, and Toghen supplies what is Figma's (the layer kinds, the field names, the value rules) and what is design-system logic (the variant matrix, the properties, the checks). The file says what the component is; [specs.md](https://codeberg.org/Toghen/figma/src/branch/main/specs.md#components-from-files) says why it is built this way, and [guide.md](https://codeberg.org/Toghen/figma/src/branch/main/guide.md#write-a-component-file) shows how to write one.

The format is owned by [component-files.md](https://codeberg.org/Toghen/figma/src/branch/main/component-files.md), and this section owns the shapes a file is read into and the engine. The language itself, `guard`, `when`, `else`, `define` and `+call`, is owned by [kdlet's manual](https://codeberg.org/egildo/kdlet/src/branch/main/docs/manual.md).

The reader lives in `shared/components/`, which compiles under both the plugin's and the tests' configuration, so it holds no Figma API and no Node API.

### `readComponentFile(text, source?, inputs?): ComponentFile`

Reads a file, evaluates it once for each member (one variant combination, built as a component of the set), validates each member's tree and returns the members.

`source` answers what a file takes from the design system: the values of a
`VARIANT … (modifier)"…"` axis, and the part axes `component … tokens="{group}"`
brings in. It holds no lib, so the reader stays free of it; the plugin answers it
from the resolver document it has loaded (`main/utils/designSource.ts`). A file
that needs a source and gets none stops with a problem saying so.

`inputs` holds the values an artboard file reads with `(input)`. A text whose top
word is `artboard` is read as an artboard file, and a component file ignores them.

```typescript
interface DesignSource {
  contexts(modifier: string): string[] | undefined;       // the contexts Figma gets, the default first; undefined when there is no such modifier
  leftOut?(modifier: string): string[] | undefined;       // the contexts of that modifier Figma does not get (its figma.include)
  partsOf(group: string, layoutParts?: boolean): PartAxis[] | undefined;  // the axes the group's parts take, in the vocabulary's order
  group?(path: string, selection?: Record<string, string>, folded?: readonly string[]): GroupInfo | 'token' | undefined;  // the keys one level down; 'token' for a token; undefined for nothing
  children?(path: string): string[] | 'token' | undefined;  // the names of a group's children, for VARIANT … from="{group}"
}

interface PartAxis {
  axis: string;      // an axis of the parts vocabulary that the group's subgroups use
  values: string[];  // the part keys used on it, in the vocabulary's order, without rest
  folded: boolean;   // folded into a collection of modes, or one variable per part
}
```

`partsOf` answers from the folds the variable sync makes, so a component file and the sync agree on where each variable is. It returns an empty list for a group with no parts, and `undefined` for a group that names no token and no group. `layoutParts` (`layout=parts`) keeps every axis in the path.

`group`'s `selection` (axis to part key, for the axes left in the path) adds the keys of the part groups it selects, which outrank the group's own. `folded` names the axes that folded into modes: where the part that wins is on one of them, the path answered is the token whose variable carries it, under the member's pins.

```typescript
interface ComponentFile {
  artboard?: true;        // an artboard file: `component` holds only its name, and `members` its one frame
  component?: Component;  // absent only when the file has no usable `component` node (or `artboard` node)
  document?: Document;    // kdlet's document without the words that are Toghen's, as evaluated once per member
  members: Member[];      // empty while any problem is an error
  problems: Problem[];    // errors and warnings, in file order
}

interface Problem {
  severity: 'error' | 'warning';
  message: string;        // in the file's words: names the layer, field or property
  line?: number;          // one-based
  column?: number;
  member?: string;        // set for a problem found in some members and not in all
}
```

Every problem of a stage is reported, not the first. A file with an error builds nothing: `members` is empty. A warning does not stop anything.

The stages run in this order, and a stage that cannot run says nothing:

1. kdlet reads the file, and `read.ts` reads the five words that are Toghen's. Every problem of both is reported.
2. The axes a file takes from the design system are resolved (`axes.ts`): a `(modifier)` axis's values, a `from=` axis's children, and the part axes `tokens=` brings in. A file that needs a source and has none stops here.
3. When that found no error, the properties, the exclusions and the guards are checked against the axes (`validate.ts`), and the binding plan of each group the file names is worked out (`groups.ts`).
4. When no error so far, each combination is evaluated. A problem kdlet finds is reported, and a member kdlet had a problem with is not checked further. Otherwise the root and its pins are checked, the group plans are laid over the tree (`bindings.ts`), the tree becomes a member (`members.ts`), and `check.ts` checks its fields and values.
5. A member with no error from the stage before is checked as a whole: addresses (each layer's name in the file), wiring, slots, layout.
6. When every member got that far, the members are checked together: a property no member wires.

A problem found in every member is reported once, with no member. One found in some members and not all is reported once for each, with the member's name.

### The model

```typescript
type Value =
  | { kind: 'token'; path: string }                 // "{space.md}", without the braces
  | { kind: 'literal'; value: number | string | boolean }   // (literal)8, (literal)"#ffffff80"
  | { kind: 'property'; name: string }              // (property)"Show Nav"
  | { kind: 'key'; key: string }                    // (key)"…", a published component key
  | { kind: 'plain'; value: string | number | boolean | null };  // enums, booleans, text, #null

interface Track { type: 'FLEX' | 'FIXED' | 'HUG'; value?: number }   // a bare FLEX reads as 1
interface GridPlacement { row: number; column: number; rowSpan?: number; columnSpan?: number }
type Modes = Record<string, string>                                   // collection name → mode name
type SetField = Record<string, { value: string | boolean | { key: string } | { token: string }; loc?: Loc }>  // set Name=…: { token } binds a string or boolean token's variable
interface LayoutGridRecord {                                          // one grid of layoutGrids
  pattern: 'COLUMNS' | 'ROWS' | 'GRID';
  alignment?: 'MIN' | 'MAX' | 'STRETCH' | 'CENTER';                   // absent on a GRID
  count?: Value; gutterSize?: Value; offset?: Value; sectionSize?: Value; color?: Value;
}
interface Constraints { horizontal: string; vertical: string }
type FieldValue = Value | Value[] | Track[] | GridPlacement | Modes | SetField | Constraints | LayoutGridRecord[]

interface Layer {
  kind: 'FRAME' | 'SLOT' | 'TEXT' | 'INSTANCE' | 'LINE';
  address: string;                    // the layer's name; for a SLOT, its property's name; in an artboard file, followed by the keys of the `each`es around it (`Row["a"]`)
  name?: string;                      // in an artboard file: the name as written, when the address carries keys
  slot?: string;                      // in an artboard file: the slot of the enclosing INSTANCE this layer fills
  slots?: { name: string; loc?: Loc }[];   // in an artboard file: the slots an INSTANCE fills, those it fills with nothing included
  fields: Record<string, FieldValue>;
  children: Layer[];
  loc?: Loc;                          // where the layer is written
  fieldLoc?: Record<string, Loc>;     // where each field was last written, in the layer or in the `when` that wrote it
  fromAxes?: Record<string, string[]>;   // the axes a field's reference took a path segment from, by field
}

type Property = (                     // each with `loc?: Loc`, where the file declares it
  | { type: 'VARIANT'; name: string; values: string[]; modifier?: string; leftOut?: string[]; from?: string; part?: true }  // modifier: values taken from it, and its mode pinned per member, a folded part axis too (the collection named after it); leftOut: the contexts Figma does not get; from: the group its values are the children of; part: an axis from the parts vocabulary
  | { type: 'BOOLEAN'; name: string; default: boolean | { token: string } }   // { token }: default="{flag.on}", its variable bound to the default
  | { type: 'TEXT'; name: string; default: string | { token: string } }
  | { type: 'INSTANCE_SWAP'; name: string; default: ComponentRef; preferredValues?: PreferredValue[] }
  | { type: 'SLOT'; name: string; description?: string; preferredValues?: PreferredValue[]; slotSettings?: SlotSettings }
) & { loc?: Loc };

type ComponentRef = { name: string } | { key: string };
type PreferredValue =
  | { type: 'COMPONENT' | 'COMPONENT_SET'; key: string }               // preferred … key="…": written in Figma; refused in FigCraft
  | { type: 'COMPONENT' | 'COMPONENT_SET'; name: string; loc?: Loc }  // preferred … name="…": found by the locator, written in FigCraft as an id; refused in Figma
interface SlotSettings { minChildren?: number; maxChildren?: number; allowPreferredValuesOnly?: boolean; stretchChildOnInsert?: boolean; displayEmptyByDefault?: boolean }

interface Exclusion { combination: Record<string, string>; loc?: Loc }   // one value for each axis it names

interface Component {
  name: string; description?: string; properties: Property[]; exclude: Exclusion[];
  include?: Exclusion[];   // when present, only the combinations these match are built
  tokens?: string;         // the token group named by tokens="{…}", without the braces; every axis of its parts vocabulary is a VARIANT after the declared ones
  layout?: 'parts';        // layout=parts on the component line: every part axis stays in the path, one variable per part
  across?: string[];       // across="a, b" on the component line: the axes that go across on the set's board
  acrossLoc?: Loc;         // where across= was written
  groups?: Record<string, GroupPlan>;  // the binding plan per group a file names, worked out by the reader; a member that selects part groups has its own, under planKey(group, selection), such as `button|variant=primary`
  notes?: string[];        // skipped keys, for the run report
  warnings?: string[];     // literal border members, for the run report
}
interface Member { name: string; combination: Record<string, string>; tree: Layer }
interface Loc { line: number; column: number }

interface GroupInfo {                       // what DesignSource.group answers: the tokens one level down
  keys: string[];                           // in the document's order
  paths?: Record<string, string>;           // a key whose token is in a part group the selection chose: that token's path; every other key is <group>.<key>
  borders?: Record<string, { color?: string; width?: string; unsolid?: true }>;  // a composite border's reference members
  colors?: string[];                        // of the keys whose binding depends on the type (`background`), those whose token is a colour in every context
}
interface GroupPlan {                       // what a group binds, worked out from its keys by the reader
  TEXT: Laid;                               // for a TEXT
  box: Laid;                                // for a FRAME or SLOT, whatever its layout
  NONE?: Laid; HORIZONTAL?: Laid; VERTICAL?: Laid; GRID?: Laid;   // laid over `box` by the layer's layoutMode, present only where the group has a gap
}
interface Laid { set: Record<string, string>; notes?: string[]; warnings?: string[] }   // Figma field → token path; what was skipped; what could not be bound
```

The model is plain JSON. A `Member` is what kdlet's tree for one combination becomes once it is Figma's: the diff, the steps and the engine work on it and never on KDL. Positions are kept beside the data so that a problem found in a member after a `when` wrote the offending field points at the line of that `when`.

### The field table

`FIELDS` (`shared/components/fields.ts`) is every field a layer may set, by its Plugin API name. One row says which layer kinds take the field, what its value looks like, and how a token reaches it. The token column is the property roster's Bind and Token columns (`.reference/figma/property_roster.md`); the scopes a variable sync gives a token (`scopesOfField`), the fields Figma reports on parts (`BOUND_BY_PARTS`), the paint properties (`PAINT_PROPERTIES`), the field lists the engine writes in order, and the receipt's branches are read from it.

```typescript
interface FieldSpec {
  nodes: readonly LayerKind[];           // the layer kinds that take it
  value: ValueKind;                      // 'dimension', 'size', 'paints', 'token' (a style, or a variable where it binds), 'enum', …
  options?: readonly string[];           // an enum's values
  wires?: PropertyType;                  // the property type a (property) value names
  token?: {                              // absent: the field takes no token
    types: readonly string[];            // the token types it carries: 'dimension', 'number', 'color', 'gradient', 'typography', …
    bind?: {                             // absent: a style when `value` is 'token' (textStyle, effectStyle)
      call: 'field' | 'paint' | 'effect' | 'grid' | 'text' | 'property';   // setBoundVariable, setBoundVariableForPaint, …
      field: string;                     // the name the call takes: the field's own, or 'color' for a paint
      variable: VariableResolvedDataType;
      scope?: readonly VariableScope[] | { text: readonly VariableScope[]; other: readonly VariableScope[] };  // the second form for a fill
      parts?: readonly string[];         // reported on these instead: cornerRadius on its corners, strokeWeight on its sides
    };
  };
}
```

A field that takes a token binds it with `field`, `paint` or `text`, names a style, or, with `types` and no `bind`, is written as the token's value: `x` and `y` (dimension), `cornerSmoothing` (number), `dashPattern` (`strokeStyle`, its `dashArray` in pixels), `listSpacing` (dimension) and `maxLines` (number). `visible` and `characters` bind a `boolean` and a `string` token with `field`.

The text fields bind with `text`, on the whole text.

`STYLE_TEXT_FIELDS` lists the text fields a text style also sets, which the reader refuses beside `textStyle`; `PIXELS_ONLY_FIELDS` the two, `lineHeight` and `letterSpacing`, that bind in pixels only.

Two value kinds are structured child nodes beside `paints`, `tracks`, `placement`, `modes` and `set`: `dashes` (`dashPattern`: one token reference, `(literal)` lengths, or none) and `constraints` (`constraints horizontal=… vertical=…`, read as `{ horizontal, vertical }`, the `Constraints` of `model.ts`; `options` are each axis's values).

`effects` and `layoutGrids` bind by parts, with `effect` and `grid`. Their row's `field` and `variable` name the case the parts share (a radius, a count, FLOAT); the parts are two tables beside it. `SHADOW_FIELDS` maps a shadow token's members to the effect fields they bind (`blur` to `radius`), the colour a COLOR variable, scope `EFFECT_COLOR`. `GRID_FIELDS` gives the fields each alignment takes, `GRID` for a square grid, which are the fields the check accepts and the writer binds. `fills` and `strokes` carry `gradient` beside `color`.

### The field writer

`main/components/fieldWriter.ts` is the one place a field that carries a token is written, and read back for the receipt. Every row of the table with a `token` column is written through it.

```typescript
function writeField(build: Build, node: SceneNode, layer: Layer, field: string): Promise<FieldWrite>;
function reportField(node: SceneNode, field: string): unknown;   // what the receipt hashes

type FieldWrite =
  | { how: 'bound'; variable: Variable }   // the token's variable, bound by the table's `bind`
  | { how: 'value'; context: string }      // a token on a field, or part of one, Figma cannot bind: its value in the modes the layer stands in, and their names
  | { how: 'style' }                       // a style made from the token (textStyle, effectStyle)
  | { how: 'plain' };                      // a literal, or #null
```

- **Bound.** A `field` binding is `setBoundVariable(bind.field, variable)`; a `paint` binding is `setBoundVariableForPaint` on each solid paint, given the colour the variable resolves to; a `text` binding is `setRangeBoundVariable(0, characters.length, bind.field, variable)`, after the characters. The variable is `Resolved.variable(path)`, of the type the table names.
- **A line height or letter spacing.** Bound when its token is in pixels; written as its value (PERCENT, from a unitless line height or an `em` letter spacing, or AUTO) otherwise: `Resolved.textValue(field, path)` gives that value, from the core, and is undefined for a token in pixels. A `(literal)` is pixels.
- **A font stack.** A `fontFamily` token whose value is a stack binds its variable, which holds the first family; the report says so once per run, field and layer: `"fontFamily" of "<component>/<address>": {<path>} is a font stack, and its variable holds the first family, "<family>"; "<rest>" is not used`.
- **Written as a value.** The token's value is the core's in the modes the layer stands in: `Resolved.at(layer).valueOf(path)` gives it in Figma's representation, from the loaded document only. `Resolved.at(layer).modes` names those modes as `theme=dark density=compact`, the document's modifiers in their order, then the folded axes. At the declared defaults it is empty, and the value carries the defaults' mode name. `at(layer)` answers for `composite` and `textValue` too; without it all three answer at the defaults.

  `resolve()` asks for it for every token on a field without `bind`, and for every colour on a paint; a token that needs a value with no document loaded, one the document does not have, one whose type is not in the field's `types`, or one whose value Figma cannot take there, is a problem with its line. One that is a problem in the layer's modes alone ends with them, `…, in theme=dark`, and one that is a problem at the defaults too is said once, with no modes; a mode the document does not have reads `the loaded design system has no theme=<mode>`.

  A colour's alpha below 1 is written as the paint's `opacity`. A `strokeStyle` gives `valueOf` its dash array, `number[]` in pixels, for `dashPattern`.
- **The report.** Each value written adds one line to the run's warnings, once per run, field and layer, and a dry run's warnings carry the same line for each field its steps would write as a value (`plannedValueLines`): `"<field>" of "<component>/<address>": <what> is written as its value in "<mode>"; it will not follow the token until the next run`. In pinned modes `in "<mode>"` reads `in theme=dark density=compact`. Where the modes are not known, as inside an instance of a component a dry run would make, it reads `in "<mode>", since the modes of what holds it are not known here`.
- **Apply and the conventions.** `writeToken(node, field, path, resolved)` makes the layer (`applyLayer`) and the run around one call to `writeField`; `resolvedFor(variable, atDefaults?)` is the `Resolved` it reads, holding one token's variable and its value at the defaults. Apply's operations and a convention's `BIND_VARIABLE` on a `field` binding write through it. Neither writes a receipt.
- **Composite tokens.** `Resolved.composite(path)` answers for a `gradient` token on a paint and a `shadow` or `dimension` token on `effects`, from the core, at the declared defaults or, through `at(layer)`, in the layer's modes: the Figma objects (`paint` or `effects`, made by style sync's adapters), the token each bound part follows (`bound`, by `<index>.<field>`), the parts written as values in the file's words (`written`), and the name of the mode.

  A member that is a reference (`referencesOf`, through a reference that is the whole value) to a token with a variable is bound; any other is written.

  A gradient stop is bound by writing the alias into the stop (`gradientPaint`), since `setBoundVariableForPaint` refuses a gradient ([measured](https://codeberg.org/Toghen/figma/src/branch/main/.reference/figma/measured_behaviour.md#14-property-roster-probes)); an effect's parts with `setBoundVariableForEffect`, a grid's with `setBoundVariableForLayoutGrid`.

  The report's line names the token and its written parts: `"effects" of "Card/Flat": part of the shadow "{shadow.flat}" (offsetX, offsetY, blur, spread) is written as its value in "light"; …`.
- **The receipt.** `reportField` reads a paint per paint (a bound paint as `{ variable }` only: its alpha is the variable's, in whatever mode the layer is in, so its opacity is not compared, and a hand change to it is not drift; [ruled](https://codeberg.org/Toghen/figma/src/branch/main/decisions.md#ruled-the-nine-issues-of-24-october-2026). In FigCraft the bound colour brings its alpha and the opacity is the paint's own, so one other than 1 is reported, as `{ variable, opacity }`), a style by its id, and a field bound by its parts as bound when every part names one variable.

  A text field, which Figma reports as an array of aliases, reads as bound when every alias names one variable (`boundIdOf`); unbound, a line height or letter spacing reads `{ unit, value }` with its number as float32, and a font's half reads that half of `fontName`.

  The expected side (`expectedOf`, with `expectedText` for a text field) reads the same shape from the file, `valueOf` and `textValue`, so a second run over a set it built writes nothing.

### The file

The format a component file may use, node by node, is in [component-files.md](https://codeberg.org/Toghen/figma/src/branch/main/component-files.md): the top-level words, the properties and their rules, the layers and their fields, the value forms, how a file uses kdlet's guards, `when`, `else` and `define`, exclusions and inclusions, the axes and bindings a file takes from the tokens, the expansion into members, and what is checked. This page owns the reader's API above and the engine below; the format is owned there, so that whoever writes a file has one page to read.

Two tables from it that the engine and the command line lean on are repeated here in brief:

- **A token reference resolves by name.** `"{space.md}"` is the variable `tokenPathToVariableName('space.md')` names, `space/md`, looked for across every local collection; a `textStyle` reference is the text style of the same name. One match binds; none or two stop the run.
- **A group's bindings are worked out from the loaded design system.** The binding plan a file's `tokens=` fields imply comes from the resolver document the plugin has loaded (`DesignSource.group`) and is kept on the component as `Component.groups`, laid over every evaluated member. A file that needs a group or a `(modifier)` axis with no document loaded is refused, naming what it needs.

### `readBlueprint(text, source?, inputs?): Blueprint`

Reads a blueprint (`<page>.blueprint.kdl`; the format is [component-files.md](https://codeberg.org/Toghen/figma/src/branch/main/component-files.md#blueprints)) and
each of its bodies, a component body with `readComponentFile` against `source`, an artboard body with the artboard
reader against `inputs`, at the blueprint's own lines. `isBlueprintFile(fileName)` says whether a file name is a
blueprint's.

```typescript
interface Blueprint {
  page?: string;              // absent when there is no usable `page` line
  tokens?: BlueprintTokens;
  libraries: string[];        // the `library` lines, in file order
  bodies: ComponentFile[];    // each body as its file reads, in file order; `artboard: true` on an artboard
  problems: Problem[];        // the blueprint's and every body's, in file order, each once
}

interface BlueprintTokens {
  entries: string[];          // one resolver document, one token file, or several token files, as written
  name?: string;              // the collection's name, for token files
  overrides?: string;         // the file that holds the overrides map
}
```

### `blueprintNeeds(blueprint): BlueprintNeeds`

What a blueprint needs, from what it read. Pure; nothing is looked up in Figma.

```typescript
interface BlueprintNeeds {
  tokens?: BlueprintTokens;
  libraries: string[];          // each once
  components: ComponentNeed[];  // once each, in the order first named
}

interface ComponentNeed {
  ref: ComponentRef;          // a name, or a published key from `(key)"…"`
  satisfied: boolean;         // a `component` body of the same blueprint defines it; never true of a key
  loc?: Loc;                  // where the blueprint first names it
}
```

A component is named by `component=` on an `INSTANCE`, by an `INSTANCE_SWAP` property's default, and by a `(key)`
in a `set`. A body that does not read has no members, so it names nothing.

### `run(desired, options): Promise<Report>`

The Figma-side engine, in `main/components/run.ts`, with its steps and types in `shared/components/`. It makes Figma agree with a component file already read: it resolves every name the members use, finds what is already in the file by stamp, takes the difference as steps and applies them. Plugin code, so ES2017 and no Node API.

```typescript
interface Desired {
  artboard?: true;         // an artboard file's: `members` is then its one frame, and only the name of `component` is read
  component: { name: string; description?: string; properties: Property[]; across?: string[] };  // a Component is one
  members: Member[];
}

interface RunOptions {
  page?: string;           // the page the set lives on, by name; the current page when absent
  dryRun?: boolean;        // plan and return the steps, and write nothing
  allowBreaking?: boolean; // take the steps that break instances; without it a real run that has any stops before its first write
  overwriteDrift?: boolean; // write the file's value over a field edited by hand since Toghen wrote it; without it the edit is kept and noted
  pending?: Pending;       // names a dry run counts as present because an earlier step would create them; a real run refuses it
  libraries?: string[];    // the libraries the file declares (a blueprint's `library` lines), whose names resolve through the lock; see *The lock*
  skipUnchanged?: boolean; // leave unread a set or an artboard whose stamp holds the fingerprint of what this run would write; see specs, *Skipping what has not changed*
  noDocument?: boolean;    // the run was given no token document: one the plugin holds from an earlier load is not recorded in the stamp
}

interface Pending {
  variables: { collection: string; name: string; type: VariableResolvedDataType }[];  // by collection name, variable name and type
  textStyles: string[];                                                               // by style name
  effectStyles?: string[];                                                            // by style name
  modes?: { collection: string; mode: string }[];                                     // modes a plan would create, by collection name
  removed?: { collection: string; name: string }[];                                   // variables a plan would remove because their token moved to another collection: counted as gone
  renamed?: { id: string; name: string }[];                                            // variables and styles a plan would name back after a person renamed them, by id: the name each will have
  components?: string[];                                                              // sets a file earlier in the same dry run would create or change, by name: counted as present, their instances' properties and slots unchecked
}

interface Report {
  artboard?: true;    // an artboard's run: `created`, `updated` and `deleted` then name layers, by address, not members
  dryRun: boolean;
  steps: Step[];      // planned, and for a real run applied
  setId?: string;     // the set built or patched; absent for a dry run
  created: string[];  // names of the members created, in order
  updated: string[];  // names of the members whose layers were patched
  deleted: string[];  // names of the members deleted
  notes: string[];    // what was found and left alone: nodes with no stamp, fields no longer declared, fields edited by hand (drift), foreign properties
  breaking: string[]; // what breaks instances elsewhere: a member deleted, a layer replaced, a property deleted or retyped
  warnings: string[]; // things the engine noticed that did not stop it
  drifted?: number;   // how many fields were kept as drift, when any
  pending: string[];  // names a dry run counted as present because `pending` said they would be created, one line each; empty for a real run
  unchanged?: true;   // left unread by `skipUnchanged`: its stamp holds the fingerprint of what the run would write; no step was planned
}
```

**It throws a `ComponentRunError`** (`main/components/errors.ts`, with `problems: string[]`), always before the first write, for five reasons:

1. something the members name does not resolve;
2. the file asks for what the target cannot hold;
3. a set must not be touched;
4. a step would break instances, or remove a layer of an artboard, and `allowBreaking` was not given;
5. `pending` was given to a real run.

The plugin does not roll a run back, so the engine checks everything it can foresee before its first write (see *No rollback* above). A dry run throws for the first two, returns the third among its steps and says it as a warning, and lists the fourth in `breaking` without throwing.

The headline for the first is `cannot build "Card": 2 things the file names could not be resolved, and nothing was written`; for the second, the third and the last, `will not build "Card": nothing was written`; for the fourth, `will not change "Card": 2 steps would break instances, and nothing was written; pass --allow-breaking to take them`, or `… would remove layers, …` for an artboard.

**What Figma cannot hold**, each a problem with its line:

- `"Card": the preferred values of "Icon" by name are not written in Figma until measured in the desktop app; name them by key (line 6)`;
- `"Card": FRAME "Rule" has height=(literal)0, and Figma holds no size below 0.01 (line 9)`;
- `"Card": TEXT "Title" and TEXT "Note" share a cell of the GRID "Body", and Figma holds one layer in a cell (line 14)`.

What FigCraft cannot hold is under [*Into FigCraft*](#into-figcraft).

**Breaking steps stop a real run.** A step that carries `breaks` (a member deleted, a layer replaced by another kind, a property deleted or retyped) is listed in `Report.breaking`. A real run with any of them throws, with the lines of `breaking` as its problems, unless `options.allowBreaking` is true. The engine cannot narrow this to members that have instances: it sees the instances in this file, not in files that use it as a library.

**`pending`.** A dry run resolves names only as a check, and writes nothing, so what an earlier step of the same run would create does not exist. A name that matches nothing in the file counts as present when it matches an entry of `pending` by the lookup rule below:

- a variable: `tokenPathToVariableName(path)` equals the entry's `name`, with the same type;
- a text style: the name equals an entry of `textStyles`;
- an effect style: the name equals an entry of `effectStyles`;
- a `modes` pin: a collection and mode that an entry of `modes` names, when the file lacks the collection or the mode;
- a component by name: an entry of `components`, a set a file earlier in the same dry run would create, when the file has no component of that name. Its instances' properties and slots are not checked against it: they are on the run that builds it ([ruled](https://codeberg.org/Toghen/figma/src/branch/main/decisions.md#ruled-the-nine-issues-of-24-october-2026)).

  A set the file has and an entry names is one an earlier file would change: it is found as it is now, and what its instances set and fill is not held against it either, since the change may add what they name or remove it.

The run reports such a name in `Report.pending` as `token {space.xl} (line 12): the variable sync would create "space/xl"`, `text style {text.label} (line 9): the style sync would create "text/label"` , `modes state=hover (line 3): the variable sync would create it` or `component "Chip" (line 4): a file earlier in this run would create it; the properties and slots of instances of "Chip" are checked when it is built`, once per component per file; for a set in the file it says `would change it`.

A name in neither still throws.

A variable or a style an entry of `renamed` names by its id is looked for by the name given there, not by the one it has in the file, and is not reported: it is in the file. An entry that is already in the file is the variable in the file, not a second one; an entry that matches alongside an existing variable in another collection makes the name ambiguous, as two existing ones would.

Run one component at a time against a file: the command line sends them one after another, and two runs at once would interleave their writes.

#### What it resolves

Every name is looked up and none falls back: a name that matches nothing stops the build, and so does one that matches twice. All the problems are thrown together, each with the file's line.

| The file names | Resolved as |
|---|---|
| a dimension or opacity token `{a.b}` | the `FLOAT` variable named `tokenPathToVariableName('a.b')`, `a/b`, looked for in every local collection; exactly one across all of them. The token's purpose must match the field, below |
| a colour token | the same, and a `COLOR` variable |
| a token on `fontFamily`, `fontStyle`, `characters`, a `TEXT` property's value or default | the same, and a `STRING` variable |
| a token on `visible`, a `BOOLEAN` property's value or default | the same, and a `BOOLEAN` variable |
| a token on `fontWeight`, `fontSize`, `paragraphSpacing`, `paragraphIndent` | the same, and a `FLOAT` variable |
| a token on `lineHeight` or `letterSpacing` | the core says its unit: in pixels, a `FLOAT` variable as above; otherwise its value in the modes the layer stands in. Either way the resolver document must be loaded |
| a `textStyle` token | the text style with the same name, in the same way |
| an `effectStyle` token | the effect style with the same name, in the same way |
| `component=<Name>` | the one `COMPONENT` or `COMPONENT_SET` of that name in the file, ignoring members of sets; a set resolves to its default variant |
| `component=(key)"…"`, `default=(key)"…"` | imported with `importComponentByKeyAsync`, and if that fails `importComponentSetByKeyAsync`. Not on a dry run, which does not import and so does not check a key |
| `modes Scale=small` | the local collection named `Scale`, and its mode named `small`; or the collection a declared library holds (`RunOptions.libraries`, `--use`), found through the lock as the one whose variables' ids begin `Scale/`. A name found in both, or in two libraries, stops the build. A library's collection is pinned in FigCraft only, which checks the mode name itself; Figma refuses it until measured (the messages are under *The lock*) |
| `options.page` | the page of that name |

**A token's purpose must match the field.** `opacity` bound to a token that is not an opacity stops the build, and `check` refuses it (`token ds.button.alpha in member "…" is bound to opacity but is not an opacity; declare figma.scopes ["OPACITY"] on it`), and so does an opacity bound to another field (`… is an opacity, bound to width`).

A field outside the token's scopes still binds, and the report's `left` lines note it: `ds.surface.edge is bound to fills but is offered to STROKE_COLOR only; declare figma.scopes to widen it.`

One function, `tokenPathToVariableName()` in `main/utils/tokenPath.ts`, spells the variable name: the token path without the collection segment, `/` between groups, as variable sync writes it.

Every search for a stamped node, a set by name, or an instance runs page by page (`main/utils/pageRoots.ts`), after each page's `loadAsync()`: under `documentAccess: dynamic-page` (the manifest setting that makes a plugin load pages one at a time) the plugin may not search the document as a whole without `figma.loadAllPagesAsync()`, even once every page is loaded ([measured behaviour §11](https://codeberg.org/Toghen/figma/src/branch/main/.reference/figma/measured_behaviour.md#11-the-first-command-line-run-in-a-real-file)).

#### Steps

A step is data: the diff makes them without touching Figma, and a dry run returns them as they are.

| Step | Carries | When |
|---|---|---|
| `CREATE_SET` | `component` (name, description, properties) and `members` | no set is stamped with the component's name and none of that name exists |
| `CREATE_ARTBOARD` | `member` | an artboard file, and no frame is stamped with its name |
| `REFUSE_FOREIGN` | `component`, `nodeIds`, `message` | a set of the component's name that Toghen did not make, or in its own set a property it did not add, of a name the file declares and another type. Neither is adopted by name. Also a layer whose layout a person changed, where a step writes a field that layout cannot hold; `component` is then the set or the artboard. Also a layer whose layout the file no longer names. Refused before anything else; a dry run says it as a warning |
| `ADD_PROPERTY` | `property` | the file declares a `BOOLEAN`, `TEXT` or `INSTANCE_SWAP` property the set lacks. A `SLOT` property comes with its `SLOT` layer |
| `EDIT_PROPERTY` | `property`, `changes` | a property of ours differs: `defaultValue`, `description`, `preferredValues` or `slotSettings`. An `INSTANCE_SWAP` default is a component id, so its edit is always planned, and so is a default that is a token, bound to a variable only the Figma side resolves |
| `DELETE_PROPERTY` | `name`, `breaks?` | a property in the set's receipt that the file no longer declares, or whose type changed (it is deleted, then added) |
| `RENAME_AXIS` | `from`, `to` | the held members all have the same axes, and the file's differ from them in one name at one position, with the same values on it (as sets). Applied with `editComponentProperty`, which renames the axis on every member and keeps every instance's value; each member's stamp is written again. Breaks nothing. Two axes renamed, a value changed, or an axis added or removed is not a rename |
| `CREATE_MEMBER` | `member` | a combination the file has and the set lacks |
| `DELETE_MEMBER` | `memberId`, `name`, `breaks`, `strip?` | a stamped member the file no longer has. `strip` holds the ids of the person's copies of it and of its layers, wherever they are; once it is deleted their stamps are removed, and `breaks` ends `; its copy "Tone=calm" (12:40) keeps no stamp` |
| `CREATE_LAYER` | `member`, `memberId`, `layer`, `parent`, `after?` | a layer the file has and the member lacks. `layer` never carries children: they are steps of their own |
| `REPLACE_LAYER` | as `CREATE_LAYER`, and `nodeId`, `breaks`, `rescue?`, `strip?` | a stamped layer whose kind changed. What was inside it comes along where the new kind is a `FRAME` or a `SLOT`. Where it holds nothing, `rescue` has the ids of the outermost layers inside it that the file still wants: those still in there are put beside the new layer before the old one goes, the same nodes, and their own steps place them. `strip` and `breaks` as for `DELETE_MEMBER`, for the copies of the old node, and of what was inside it when that does not come along |
| `MOVE_LAYER` | `member`, `memberId`, `nodeId`, `address`, `parent`, `after?` | the file put a layer under another parent, or after another layer than the one it follows once the steps before are in. A layer with one other between it and its place waits for that one to move, so a row sent to the end is one step |
| `PATCH_LAYER` | `member`, `memberId`, `nodeId`, `layer`, `fields`, `restamp?`, `kept?` | a stamped layer of the same kind, the root (which is the member itself) included, with a field to write (`fields`, by its receipt: see *How a set is updated*), a field whose receipt is taken again without a write (`restamp`: Figma already holds the file's value), a field its receipt lists that the file no longer declares, or in a set a name that is not the file's. `kept` names the declared fields a person changed that the run leaves, absent when there are none: none is written, one another write changes is given back what it had, and none has its receipt taken |
| `SWAP_COMPONENT` | `member`, `memberId`, `nodeId`, `address`, `component`, `from`, `fromLibrary?`, `to`, `library?`, `kept?` | a stamped instance whose component the locator now answers with another: the file names another, or the lock sends its name to another key (a relink). One per instance, before the `PATCH_LAYER` that writes the layer's other fields, which no longer carries `component`. Counted as an update. See [A swap](#a-swap) |
| `OVERWRITE` | `member`, `address`, `message` | a field edited by hand since Toghen wrote it, with `overwriteDrift`: said before the `PATCH_LAYER` that writes the file's value over it. Also, with or without it, a set's description that is not the file's (`member` the component's name, `address` `description`). Its message is a warning |
| `DELETE_LAYER` | `member`, `memberId`, `nodeId`, `address`, `breaks?`, `strip?`, `message?` | a stamped layer the file no longer has. `breaks` on an artboard. `strip` as for `DELETE_MEMBER`; it is named in `breaks` where there is one, and otherwise in `message`: `removes "Footer"; its copy "Footer" (12:3) keeps no stamp` |
| `LEAVE` | `what`, `message` | something found and left alone: `unstamped-node`, `unstamped-member`, `field`, `property`, `drift`, a field edited by hand since Toghen wrote it, kept without `overwriteDrift`, and `copy`, a person's copy of a layer, a member, a set or an artboard frame: `member "Tone=calm": "Footer" (FRAME:12) is a copy of Toghen's layer "Footer", left alone`; `"Tone=calm copy" (COMPONENT:9) in the set is a copy of Toghen's member "Tone=calm", left alone`; `"Card" (COMPONENT_SET:30) is a copy of Toghen's set "Card", left alone` |
| `RELAYOUT` | | always, for a set that exists: the members are laid out again and the set resized |
| `REMOVE_STRAY` | `id`, `name`, `breaks` | a stamped member outside any set. The end of the run plans it, not the diff, and takes it only with `allowBreaking` |

A real run throws for a refusal; a dry run returns it. The steps of an update are in the order they can be applied: properties, then an axis renamed, then each member that exists (its own layers, parents before children, deletions last), then the members to create, then those to delete, then the layout.

The new members are built away from the set and appended together, with the set's property keys read once before: from the first append until the last deletion the members may disagree on axes, and Figma then refuses every read of the set's properties.

A stamped set Figma already reports as broken (`Component set has existing errors`) stops the snapshot before anything is written. The error names, from the children's names and stamps: each member whose axes differ from those most members have, with its id and the count of the others; each combination two members share, with both ids; each name that does not read as `Axis=value, …`. Each is said to be `ours` or `made by hand`, and the last line is `delete or rename the members named, then run again`. The set is never rebuilt.

#### A swap

| `SWAP_COMPONENT` carries | |
|---|---|
| `component` | the set or artboard the instance is in |
| `from`, `fromLibrary` | the component the instance shows now, a variant by its set, and the library it came from: the name the lock holds its key under, empty when none; absent: this file |
| `to`, `library` | the component it will show, and the declared library the locator took it from; absent: this file |
| `kept` | the fields a person changed, as in a `PATCH_LAYER` |

It is applied with `swapComponent`, given the variant of the new component that holds most of the values chosen on the instance (`variantFor`). Then the values the file `set`s and the other fields it declares are written again, but those in `kept`, and their receipts taken with the component's once the run's writes are done. A component wired to a property is not swapped here.

A dry run, which imports nothing, compares the key it would import with the instance's component's. The step's row: `"Glyph" in "Badge/Tone=calm" swaps from "Icon" (this file) to "Icon" from library "Core"`.

#### How a set is built

In this order, each keyed to a measured trap in [measured behaviour](https://codeberg.org/Toghen/figma/src/branch/main/.reference/figma/measured_behaviour.md#7-component-sets-slots-and-layout) or to the typings:

1. Switch to the page, once.
2. Load the fonts: the default font a new text node starts with, and the font of every text style a member uses.
3. For each member, in order: create a component named for its combination, and stamp it.

   Should any of steps 3 to 7 throw, every node the step made is removed before the error goes on (`orRemoveWhatItMade()`); a plugin run has no rollback of its own. Adding members to an existing set does the same, and so does building a new artboard.

   Add its `BOOLEAN`, `TEXT` and `INSTANCE_SWAP` properties. Build its layers depth-first: create the layer, append it to its parent, stamp it, and only then set its fields. A slot is made with `createSlot()` and named for its property.
4. A layer's fields are set in this order: `layoutMode`; grid tracks; the layer's own cell in its parent grid; `layoutWrap`, `counterAxisAlignContent`, a cell alignment and `layoutPositioning`; for text, the text style, then `characters`; `resize` before any `HUG`; `layoutSizing*`; minimum and maximum sizes; alignment; spacing (`counterAxisSpacing` among them), padding, `cornerRadius` then each corner radius, opacity, `x`, `y` and `cornerSmoothing`; fills (a fill the file does not declare is cleared, since a new frame starts white); strokes, then `strokeWeight`, then the per-side weights with `strokeAlign` inside, then a declared `strokeAlign`; the effect style, `blendMode`, `strokeCap`, `strokeJoin`, `constraints` and `dashPattern`; `clipsContent`; for text, `textAutoResize`; `rotation`; `visible`; mode pins; and last the property references.

   A token is bound with `setBoundVariable`, a colour token through the paint `setBoundVariableForPaint` returns, given the colour the variable resolves to for that layer (Figma draws the colour a re-bound paint carries), and a literal colour is a paint with its alpha in `opacity`.
5. Combine the members with `combineAsVariants`, name the set, set its description, stamp it.
6. Lay the members out on the board (`memberBoard()` in `shared/components/diff.ts`): the `across` axes, or by default axes from the last until the columns are at least the rows, across; the rest down; each direction a mixed-radix count over its axes' declared values, an earlier axis the outer group; 40 px between neighbours, plus 40 px per nesting level of the outermost axis that changes between them; an excluded combination's cell empty; a column or row with no member taking no size but keeping its gap; the default member at the origin.

   Resize the set from the members' measured bounds. The set is placed on the page at the end of the run (`FINISH_COMPONENTS`).

   The board is laid out again on every run (`RELAYOUT`).
7. Set what a property can only take once it belongs to a set: a slot's description, preferred values and settings, and an instance swap's preferred values.

The root layer of a component file is the member's component itself: its fields are set on that node, and it takes the member's name, not its address.

#### Stamps

Every node Toghen creates carries one [stamp](#the-stamp): shared plugin data in the `toghen` namespace, under the key `stamp`. The snapshot finds a set with `findAllWithCriteria` (`stampedAs`), wherever a designer moved it.

| Node | `is` | `receipt` | `placed` |
|---|---|---|---|
| component set | `component`: the component's name in the file | one entry per property Toghen added (everything but the `VARIANT` axes, which Figma derives from the members' names): the hash of its definition as Figma reports it | where Toghen last put it |
| member | `member`: its combination, `Columns=grow share, Header in=content`; and `address`, since it is its root layer | its root layer's, as a layer's | |
| layer | `address`: its address in the file | one entry per field Toghen owns on it, by the names `fieldNames` gives (an instance's `set Name=…` as `set Name`): the hash of what Figma reports for it once the run's writes are done | |
| artboard frame | `artboard`: the artboard's name in the file; and `address`, as its root layer | as a layer's | where Toghen last put it |

`placed` is `{ "x": …, "y": … }`. A node still there (within 0.5 px) is Toghen's to restack; one elsewhere was moved by hand and is left.

**What a receipt hashes** (`main/components/receipt.ts`): `reportedOf(node, fields)` reads what Figma holds, and `expectedOf(layer, resolved, wiring)` what Figma would hold once the file's value is written, each as the same plain data. Every number is taken as float32 (`Math.fround`) on both sides, since Figma keeps it so. A field whose lookup fails (a name only a dry run's `pending` promises) has no expected hash, and reads as moved.

| The field | What is hashed |
|---|---|
| bound to a variable, `visible` and `characters` among them | `{ variable: id }`, whatever its value |
| a paint | `{ variable }` when bound, else `{ color: [r, g, b], opacity }` |
| wired to a property | `{ property: key, shows }`, the key the set holds it under and the value the layer shows; an instance's component `{ property }` |
| a text or effect style | its id |
| `modes` | the node's explicit modes by collection id |
| `grid` | `{ row, column, rowSpan, columnSpan }` |
| tracks | `{ type, value }`, `value` null for `HUG` |
| an instance's component | its id, or its set's when it is a variant |
| `set Name` | the instance's property value, a swap as its component's id, a property bound to a variable `{ variable }` (read from the instance's `boundVariables.componentProperties`) |
| `cornerRadius`, `strokeWeight` | their parts, below |
| anything else | the value |

**`cornerRadius` and `strokeWeight`**, whose binding Figma reports on their parts only (the four corners, the four sides; the `parts` of the field table, read by `BOUND_BY_PARTS` in `main/utils/boundVariables.ts`), read as the parts the file gives no value of their own: their one value or `{ variable: id }`, `null` when the file gives every part its own, and the list of them where they differ, which the file's value never leaves. Figma itself reports `figma.mixed` once any two parts differ; a receipt an older build took of that, or of parts bound apart, is read as none, so the field is written.

Gradients, effects and layout grids read per part, since Figma reports their bindings on each part and lists a node's variables only once each:

- a gradient is `{ type, stops: [{ position, color }], transform }`, each stop's colour `{ variable }` when bound, else `[r, g, b, a]`;
- an effect is read per effect, a shadow `{ type, color, offsetX, offsetY, radius, spread }` and a blur `{ type, radius }`, each part `{ variable }` when bound (a bound colour is its variable alone, since binding replaces its alpha);
- a layout grid is `{ pattern, alignment, <the fields its alignment takes>, color }`;
- a paint or an effect of another kind is `{ type }`.

The expected side builds the object the writer would and reads it with the same function, the alias written where the writer binds. Every receipt stamped before reads as it did: no field that existed changed its reading, and a gradient was never a value Toghen wrote.

**Before the stamp**, a node carried up to six keys: `component` and `properties` (a JSON list of names) on a set, `member` on a member, `address` (`{ "address", "fields" }`, and on an artboard's layer a `digest`) on a layer, `artboard` on an artboard's frame, and `placed`.

`stampOn` reads them as a stamp: the fields and properties they list are owned with an empty hash, which reads as never written, so the next run writes each of them, and its stamp is then written in the new form and the old keys deleted (`updateStamp`).

An artboard's layer, whose `address` has a `digest`, has its fields owned with `UNPROVEN` (`'unproven'`) instead, a hash no report has: a field Figma holds the file's value in agrees and its receipt is taken, any other is drift, kept and reported. One way: nothing writes the old keys.

#### How a set is updated

The set is never deleted and rebuilt: that would change its key and break every instance of it in every file that uses it. So the difference between the file and the stamped nodes is applied, and the rest is left alone.

| In the set | The file says | What happens |
|---|---|---|
| a stamped member | it still has it | its layers are reconciled, below; the member keeps its node id and is named for its combination again |
| | it no longer has it | deleted, and reported as breaking its instances |
| no member | it has the combination | built with no properties of its own, appended to the set, and wired afterwards with the set's keys |
| a child with no member stamp | | left, reported |
| a stamped layer of the same kind | it has the layer | re-parented or re-ordered if the file moved it, given the file's address as its name, and each declared field compared twice with its receipt, below |
| a field in a layer's receipt | Figma reports something else, and what the file's value would report | agreement: nothing written or noted, the receipt taken again (`restamp`) |
| | Figma reports something else, and a variable the stamp's `bound` lists for it is gone, or its id names a variable of another name | its binding went with the variable, which the sync removed: written, not drift (`orphanedOf`). A stamp written before `bound` was recorded has none, so such a field stays drift until `overwriteDrift` |
| | in FigCraft, Figma's paints differ from the receipt only by an opacity beside a bound colour, equal within a byte to the colour's own alpha at the default | Toghen wrote it up to 0.1.22: taken back, written, not drift (`alphaTwiceOf`). The same opacity set by hand cannot be told from it; any other is drift |
| | in Figma, nothing else, and each bound paint's opacity is the one Toghen left (the stamp's `alpha`, or the default's alpha with none) where the layer's modes now give another | written (`alphaMovedOf`). Any other opacity is a person's: kept, not noted |
| | an instance's component is gone, and the field is its `component`, named or taken from a property, or a `set <Property>` Figma reports another value of | they went with the component: written, not drift. One that takes its component from a property is swapped to that property's default |
| | Figma reports something else | drift, edited by hand since Toghen wrote it: kept, and noted (`LEAVE`, `drift`) until someone settles it; with `overwriteDrift` the file's value is written over it, said as an `OVERWRITE` warning |
| | the file's value would report something else | the file moved: written |
| | both match | skipped |
| a field not in a layer's receipt, or with no hash there | it declares it | written |
| a stamped layer of another kind | | replaced in place, what was inside it moved along, reported as breaking |
| a stamped layer | it no longer has it | deleted |
| a stamped member outside any set (a stray), on any page | | listed as breaking (`REMOVE_STRAY`), and removed at the end of the run only with `allowBreaking` |
| a person's copy of a member, a layer or a stray the run deletes, or of a node inside one | | its stamp removed once the deletion runs, and named on the deletion's row; from then on a node with no stamp |
| a node with no stamp | | left, reported |
| a person's copy of a set, a member, a layer or an artboard frame: its stamp names the id of a node that still has it as its own (see *The stamp*, *A copy carries the stamp*) | | left as it is, with everything in it, wherever it is, even where the file declares nothing at its address, and reported (`LEAVE`, `copy`); a copy of a member outside any set is not a stray, and is said at the end of the run |
| a stamped node whose stamp names another id, and no node of that id has it (cut and pasted) | | the original moved: reconciled as Toghen's, and patched (`PATCH_LAYER`) to write its stamp with its own id, if nothing else |
| two sets, or two artboard frames, stamped as one whose stamps are both their own (stamped before the stamp recorded an id) | | the run stops, naming both |
| a field in a layer's receipt | it no longer declares it | its value is left, reported once, and it leaves the receipt; a corner beside a `cornerRadius`, or a side beside a `strokeWeight`, is that field's again, which is written, unless a person changed it; a `layoutMode`, where the layer has a layout, stops the run (`REFUSE_FOREIGN`) |
| a property in the set's receipt | it declares it, changed | edited; a changed type is a delete and an add, reported |
| | it no longer declares it | deleted, reported |
| a property in the set and not in its receipt | | left, reported. Never adopted by name, even when the file declares one of that name; a layer is wired to it all the same. One of another type than the file's stops the run before it writes, since no layer can be wired to it (`REFUSE_FOREIGN`) |

- **Place.** A layer's place is *after the previous layer the file names*, so a node Toghen does not own beside it does not make every run move it.
- **What a patch writes.** A patched layer has only the fields in `fields` written, and what writing one resets: `cornerRadius` sets every corner and `strokeWeight` every side, so the corners and sides the file declares are written after it, and a resize resets hug sizing, so the declared sizing is written after one.
- **Letting a variable go.** A field the file no longer gives a token lets its variable go (`setBoundVariable(field, null)`) before its value is written: whether a value lets it go by itself is measured for a line height alone. So does a corner or a side of its own beside a `cornerRadius` or a `strokeWeight` that follows a token, on a new layer too.
- **Modes.** `modes` written takes away every pin of a collection the file does not name.
- **Grid cells.** A grid's children take their cells one at a time, and Figma refuses a cell another child is in: a child is put in its cell with no span and takes its spans there, one that is to leave the cell later in the run waits in a free one, or in a track of its own that goes at the end, and a track the file drops goes once every child has its cell (`placeInCells`, `removeTracks`).

  In a frame that is a grid in Figma and not in the file, Figma chooses the cells and the tracks; a layer that only changes place there keeps a cell it has.

  A layer nobody is to move stays, and Figma's error stops the run.
- **An instance.** An instance's properties are written before its fields, since a variant switch may resize it and bring the new variant's own values, and a patch that writes its properties, and a swap, write every field the file declares for it again (`withResets`).
- **Constraints.** In a member with any other step, or a new default, each layer its constraints place gets a last `PATCH_LAYER` with the `width` and `height` the file declares under `STRETCH` and `SCALE`, and the `x` and `y` under all but `MIN` (in a turned layer, on both axes where either asks it), less those in `kept` (`constrained` in `shared/components/diff.ts`).
- **Old defaults.** After a swap, a property the instance shows at the old component's default, and the file does not `set`, takes the new component's (`staleDefaults` in `main/components/update.ts`).
- **A layout a person changed.** Where a kept `layoutMode`, `gridRowSizes` or `gridColumnSizes` is not the file's, each field the steps write on that layer, or in it, is held against the layout Figma has: a field only a grid takes, a wrap field, a cell outside the tracks, a padding, a gap, an alignment, `HUG`, or in it `FILL`, `layoutPositioning`, and the `x` and `y` of a layer that is not `ABSOLUTE`.

  One that does not fit stops the run (`REFUSE_FOREIGN`). So does the `x` or `y` of a layer in a frame that has a layout, where neither the file nor the receipt names a `layoutMode`.
- **What a person changed.** A field a person changed (`kept`) is never written again. What a write takes from it all the same (a size or a sizing by a resize, a corner by `cornerRadius`, a side, `strokeAlign` by a side, an instance's property, size, opacity, blend mode, effects or layout grids by a swap or a variant) is read before the writes and given back after them, by its variable or its value (`holdKept`).
- **Wiring.** A layer's property references are written as one from the set's current keys (a key is `Name#id`, matched by the name part), which is why the properties come first: a wirable field the patch writes leaves the property it is wired to before its value is written, unless the file wires it there, and takes the file's once it is. One the patch does not write keeps its reference, a person's included.
- **Receipts.** The receipts are written last, once every step is in: a member's wired layers take the set's keys only when it joins the set.
- **A step that fails partway** has the receipts of every write before it, and of the layer it was writing, taken before the error goes on, so the next run reads those writes as Toghen's, not as drift, and writes the rest.

  Of the layer it was writing they are every field's but those a person changed, which it gives back first: a write takes other fields with it, as a resize does a sizing.

  A field the layer never had from Toghen has no hash there, so it is written again (`rewrite` in `main/components/update.ts`); the set's or the artboard's fingerprint is removed, so a run with `skipUnchanged` reads it again (`orStampWhatItWrote()` in `main/components/update.ts`, which the FigCraft writer runs its steps through too, `updating()` in `main/components/run.ts`).
- **The set's receipt** is taken with the layers'. It lists every property the file declares but those the set held before the run and the receipt did not (`foreignIn`), and one the file dropped that a failed run did not reach.

#### The report over the socket

The report goes over the socket as a `CompactReport`: the `Report` with each step reduced to a `StepSummary`, `{ kind, member?, address?, property?, from?, to?, changes?, members?, layers?, message?, breaks? }` (both in `shared/components/steps.ts`), which is what the result surface's rows read. `members` is how many members a new set has, and `layers` how many layers a new artboard has, its frame included.

#### The snapshot

`takeSnapshot(componentName)` in `main/components/snapshot.ts` returns plain data: the stamped set (its id, its properties as Figma holds them, the names its receipt lists, its description, its members with their layers by address, each with the layout Figma has on it (`layout`: the mode and the count of its rows and columns), its receipt and the hash of what Figma reports now for every field with a hash in it, and the nodes inside that carry no stamp) and the sets of the same name that carry none.

It searches each page after loading it with `page.loadAsync()`, never the document as a whole (see *What it resolves*). Two sets stamped for one component stop the run rather than being told apart by a guess. The types, `Snapshot` and its parts, are in `shared/components/diff.ts`.
