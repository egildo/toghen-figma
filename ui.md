# @toghen/figma — UI / UX Specification

> **Audience:** UI/UX contributors and developers maintaining the plugin interface.
> For user tutorials, see [guide.md](./guide.md).
> For architecture and internals, see [specs.md](./specs.md).
> For the message protocol, see [reference.md](./reference.md).
> What each area of the screen is for is in [ux-map.md](./ux-map.md); the rules that bind every change are in [ux-rulebook.md](./ux-rulebook.md). Read those before moving anything. A mark such as (R5) names the rule of that number in the rulebook.

- [Design Principles](#design-principles)
- [The shell](#the-shell)
- [The window](#the-window)
- [The five panes](#the-five-panes)
  - [Load](#load)
  - [Sync](#sync)
  - [Tokens](#tokens)
  - [Apply](#apply)
  - [Build](#build)
- [The result surface](#the-result-surface)
- [The drift popover](#the-drift-popover)
- [The inner design system](#the-inner-design-system)
  - [The build step](#the-build-step)
  - [What the fonts cost](#what-the-fonts-cost)
- [Vocabularies](#vocabularies)
  - [Dots](#dots)
  - [Glyphs](#glyphs)
- [Components](#components)
- [State](#state)
- [The preview page](#the-preview-page)
- [File reference](#file-reference)

---

## Design Principles

1. **One scroll region per axis.** The pane body scrolls vertically and the
   result surface scrolls its rows; nothing nests a second vertical region
   (R1). The one horizontal region is the Tokens browser, and it scrolls only
   when even one column does not fit.
2. **Chrome must be earned.** A group is a label above one card on the grey
   ground, not a box inside a box. Collapsing was removed everywhere but the
   result surface, the one region with bulk to hide (R5).
3. **Plan → Execute pairs.** Every operation is *Plan* (shows what would happen,
   touching nothing) then *Execute* (applies it), side by side. There is no
   separate dry run: Plan already is one.
4. **Self-contained.** One `dist/ui.html`: the script bundled by esbuild, and
   two `<style>`s, the design system's and then the plugin's own, with the three
   fonts (Geist, Geist Mono and Phosphor's icons) inside the first. The manifest
   gives the window no network, so nothing may be fetched.
5. **The palette is the plugin's own.** The screen's colours, sizes and type
   come from the plugin's own Toghen token document, not from Figma's
   `--figma-color-*` variables. Light and dark are the two contexts of a
   `theme` modifier in that document; Figma's choice of theme only selects
   between them, through the `figma-light` or `figma-dark` class it puts on
   `<html>` because the window is shown with `themeColors: true`.

   Mapping onto Figma's variables gave the screen no way to say "drift" or "a sunken ground" in both themes, and the plugin is a Toghen consumer like any other.

---

## The shell

```
┌──────────────────────────────────────┐
│ tab strip   Load · Sync · Tokens · Apply · Build
├──────────────────────────────────────┤
│ main        the pane in front            ← scrolls
├──────────────────────────────────────┤
│ ═══════════ splitter ═══════════
│ results     bar · counts · rows · footer ← drag the splitter or press Up and Down on it; the bar's toggle collapses
├──────────────────────────────────────┤
│ status bar  busy / error …  command line · window switch
└──────────────────────────────────────┘    ◢ window grip
```

`ui/ui.html` holds the elements and nothing else: `<tg-tabs>`, `<main>` with
the five panes, `<tg-results>`, `<tg-status-bar>`, `<tg-popover>` and the
grip. Every element draws itself from the state; `render(state)` hands the
state to each and decides only which pane is in front. A pane behind is not
drawn until it comes forward.

**The result surface is shared.** Every command from every pane reports into it, rendered once (R2). Its label is permanently "Results"; what produced the contents is said beside it, with the time (`build plan · Stepper · 10:02`), and `from the command line` when the command line asked (R6). The bar's toggle is a button holding the chevron, the name and the source; the count chips sit beside it, not inside it.

Its height is relative to the window, `44vh` and `62vh` once there are rows. Dragging the splitter, or Up and Down on it, writes `--results-height` inline, which beats both, so a size someone chose is never overridden by a later result. The splitter is a separator the keyboard reaches, and says how much of the window the surface takes.

**The status bar is the plugin's own condition**, one line: on the left the
busy dot and the word (`idle`, `running`, `error`) with any error; on the
right the two controls that are about the plugin itself, the command line's
connection (the green dot and the time it connected, nothing otherwise) and
the window switch. The connection is an event with a time, not a claim (R11).
That the bar carries two controls is recorded in the rulebook as an exception,
signed off.

## The window

A Figma plugin window cannot be resized by the person; the plugin grows its own
grip and calls `figma.ui.resize()`. The window remembers **two sizes**, narrow
(460 × 720, the size the design is drawn at) and wide (980 × 620), per user in
`clientStorage`. The switch at the right of the status bar moves between them;
a drag of the grip is remembered as the size of the mode the window is in.
Nothing else is told: the Tokens browser measures its own width and lays itself
out, so a switch changes its columns and its detail without a message.

The UI opens hidden, is sized, then shown, so a restored size does not arrive
as a visible jump.

---

## The five panes

One element each, switched by the tab strip, tracked in `state.activePanel`:
**Load · Sync · Tokens · Apply · Build**. The strip takes a sixth
without a label truncating or wrapping at the minimum width, 320px (R7): below
400px the glyphs step aside, the strip gives up its own inset and each tab keeps
4px a side. Measured in the preview at 320px: the five labels and a sixth as
long as *Templates* sit whole on one line, the sixth ending 4px short of the
edge. With nothing loaded, Sync, Tokens and Apply have nothing to show and their
tabs are inert; a reply saying nothing is loaded brings Load forward, unless
Build is in front, since it needs no document.

### Load

What the design system is made of: the files it reads and how they combine.
Two states, and they look different (R8).

**Nothing loaded.** A placeholder identity card, then one way in: drop a resolver document or token files on the dashed row or choose them (several at once), or **Choose a folder…**, or load one of the documents loaded before. A folder pick gives each file its path inside the folder, and that path is what the core reads by, so a resolver document's `$ref`s to sibling folders resolve; only its `.json` files are kept, in the order of their paths.

When the file's variables or styles carry a sync's stamps, an information callout names whose they are (the leading segment of the tokens they name, which is the synced document's name) and how many, with **Load it**, which opens the picker. A recent whose name matches theirs says "this file's record" instead of its date. The Source card at the foot holds the command line's code field, because the command line is how a document may also arrive.

**Picking does not load.** What was picked waits in a *To load* card, with
**Load** beside what it needs (R3, R10):

- **Which file is the entry.** The first picked file named `.resolver.json`, or
  whose top level has a `resolutionOrder` list, is the entry, and the other
  files are there for its references. With none, every picked file is a token
  file, and the list in pick order is the entry: one collection, a later file
  winning. The card says which, and numbers the token files.
- **Two files of one name**, dropped or chosen from different folders, keep no
  path to tell them apart. When their texts differ and the load reads that name,
  it is refused, naming it, and says to choose the folder that holds them.
- **The collection's name**, for token files only: an editable field, starting
  at the folder's name for a folder pick, or the first file's name without its
  extensions for a flat one (`brand.tokens.json` gives `brand`). The plugin
  always sends a name for token files, since a flat pick has no folder for the
  core to take one from. Load waits while it is empty.
- **An overrides map**, optional: a JSON file picked beside them, one object, a
  `$ref` as written to the location to read instead. A file that is not one
  such object is refused in the status bar.

**Clear** forgets the pick. A load that fails leaves it, so the map or the name
can be changed and Load pressed again.

**Loaded.** A standing picture of the load (R15), reading down:

- **Composition:** the form and the entry (a resolver document and its file, or
  token files as one collection and its name), and when this window saw it
  load. A recent loaded from its bundle says so: no file was read again, and the
  files listed are those the load that stored it read.
- **Files read:** one row per file, each once: the entry or the token files in
  order, then every file a reference read, the ones the map sent there marked
  *by the overrides map*.
- **Overrides map,** when the load had one: the overrides table
  (`components/overrides-table.js`), *ref as written* and *file read*, one row
  per reference the map sent elsewhere, then one row per key that matched
  nothing, marked as a problem with the map's target in its words (R4). The
  Build pane draws its map, of Figma objects, with the same table.
- **Collections it makes:** names and modes, a modifier's and a part axis's
  named as such. Not compared with Figma: that is Sync's.
- **Source:** the files the document came from with **Replace…**, which opens
  the picker (what is picked waits at the top of the pane), and the command
  line's connection.

What the load reported, its collisions and the map's unused keys, is a result,
not a picture: rows in the result surface headed `load` (R2, R14).

### Sync

The state of the design system in this file, and the commands that act on the
whole of it. Needs a document: its tab is inert with nothing loaded. Reading
down:

**Identity.** A monogram (initials from the first two words, a hue from a hash of the name, the one colour computed rather than taken from a token), the name, the version the system declares for itself, when this window saw it load, the description, and counters for tokens, modifiers and modes, styles and kept templates.

**In this Figma file.** First the sync line, `Written by a sync · 43 of 45 recorded`, with a drift note borrowed from the checks that looked, each named with its time (R11):

- A variable plan and the Tokens pane both compare the variables, so of those two the more recent answers.
- A style plan compares the styles, so it answers beside them. The one that found drift wins; when both did, their counts are added.
- A style plan alone that found none says `no drift in styles`.
- A last look that tokens have left, because the document changed, says what drifted and never that nothing did.

Below it, one row per collection the document would build: the base collection first, then one per modifier, then one per folded part axis, named after the axis (see [Parts](./specs.md#parts-axes-from-subgroups-folded-into-modes-or-one-variable-each)). A modifier's row says *modifier* after its name and a part axis's says *part axis*, from the payload's `modifier` and `axis`; the base collection's says nothing more. Then come the modes the document gives it, and what Figma holds of it by name:

- **The variable count:** `22 / 23` where Figma has fewer, `0 / 4` and *not in Figma* where it has none. Until the file's collections are read, the count is the document's, and its tooltip says so.
- **The worst dot of its tokens** from the last look, each the dot the Tokens pane draws for it, so an adopted or uninspected token counts as not looked at. It is the grey ring when nothing has looked; when tokens have left the last look, because the document changed, it is the grey ring or a worse dot, never silence (R16).

A last row counts the style tokens. It always reads *not compared*, with the grey ring: the Tokens pane's look compares variables alone, and what a style plan found is said in the sync line. The label row says when the collections were read and, once somebody has looked, when the tokens were inspected (`looked 11:33 · tokens inspected 11:31`): the counts are of the first, the dots of the second (R15).

**Sync.** Variables and Styles, Plan and Execute each, then Export with `$extensions`. Export has one context picker per modifier that has more than one context, on screen before it runs (R10), each starting at the modifier's default, again with each document loaded. The pickers come from the document's modifiers; a part axis has no picker, and needs none: the export writes the document's own tokens, every part's among them, whatever the sync folded.

### Tokens

Where each token stands between the document and this file, and how the tokens
point to one another. It describes and navigates; the one thing it changes is
the selection. A standing picture (R15): the header says when it looked, or
"not looked yet", or "looking…" with the busy dot, and offers to look again. It
looks when the pane is opened with nothing to show, not on load. The picture
survives every run, so it may be older than the file, and its time says so: a
run looks again only with the pane in front, and the old picture stays until the
answer. A component build does not look again. Another document clears it.

The same document loaded again, from the screen or by the command line, keeps the picture with its time, and what is open in it. A token that changed in the document since, or that refers, at any distance, to one that did, leaves the picture and reads *not inspected*, so an old value never stands beside the new one. With **Differences** on and none to show, the pane then says `Nothing differs among the tokens inspected.` The others are as they were at that time. With the pane in front the load looks again, as a run does.

The header holds the search (path or value), the **Differences** filter and
the look-again button, then the counts: total, drifted, absent, not inspected.
A link to a token, from Apply, the drift popover or another token, clears a
search or a filter that would hide it, and Sync's count of drifted tokens clears
the search as it turns **Differences** on.

The body is a **browser of columns**, Finder-style. The first column is the
document under its own name, listing the top groups; opening a group opens its
column to the right; a token opens its detail. Columns are 200px; when they do
not fit, the leftmost collapse into **spines**: 22px strips with the name and
count written up them and the worst dot at the foot, one click reopening that
column. Until the person opens something, the browser follows what wants
attention, one group at a time, and opens any group that is alone in its
parent, which is what a search narrowed to one branch wants.

A row: a swatch for a colour (a glyph for anything else), the name, the
default mode's value, the dot. A group row: its count and the worst dot of what
it holds; a group with tokens nothing compared says how many in its band and
its tooltip, never folding them into the quiet ones (R16).

The **detail** opens in place under its row in a narrow window, and as a panel to the right in a wide one: panel when two columns and 300px of panel fit. Both have the sunken ground; the chosen row's tint is for its line alone. Narrow, when the parent column has become a spine, the groups beside the open one are listed under it. The detail holds, reading down:

- a one-sentence callout when the token is not current;
- the table of modes: document beside Figma, swatches, the drifted value in amber;
- the edges: the variable it lives in, what it points to and what points to it (each a link that moves the browser there), its CSS name, and how many layers on this page are bound to it;
- **Select bound layers**, **Copy path**, and the words "revert needs a pin", since putting a value back needs the pin model, which is not built (R8: no dead button).

The count of bound layers is asked again after a run, a new look, a component build and a change of page. Where there is no count, the edge says why:

| Words | When |
|---|---|
| *counting…* | the count is asked and not answered yet |
| *could not count* | the count failed; it says so until one of the events above asks for it again |
| *no variable to be bound to* | the token has none, such as a folded part |
| *not looked* | nothing has looked, or tokens have left the last look and it does not hold this one |

A token that agrees while something it points to, at any distance, has drifted
carries the amber ring: *drift upstream*.

### Apply

What the selected layers are bound to, and putting a token or a set on a
scope. It follows Figma's selection. The scope control (Selection, Page, File)
chooses the layers, for the rows and for every command in the pane; the token
query chooses the tokens. The query is over tokens, never layer names: the
selection already says which layers.

With nothing selected: one sentence and the scope control, above the same two cards of commands. Otherwise a header: the layer's name (or `n layers`, and "built from *file*" when a kept template built its set), the counts (bound, drifted, plain), when the tokens were inspected, which is what the dots go by, and when the layers were read. Then a band per layer and a row per field the field table lists for the layer's kind (`READ_SELECTION_BINDINGS`' `fields`), named as the table names it, with the template glyph when the template's file sets that field. A row is one of two:

- **Bound:** the token (a link into Tokens), its swatch, a note (the template that declares it, "yours, not in the file", the contexts in which the token differs, or the value) and the dot from the Tokens pane's last look. A variable that carries no token's stamp is named as Figma names it, with *not in the record* and the grey ring.
- **Plain:** what the field holds. A value Apply wrote is plain too: Apply writes no stamp, so nothing on the layer says it came from a token, and the row says only what it can see (R11).

A plain row shows **Bind *token*** when the loaded conventions would bind it: that plans the one binding and executes it, and both reports go to the result surface (R2). The pane acts from a standing picture only through the surface, which R15 allows. A property the conventions read that has no field row keeps a row of its own, so its Bind is not lost.

After any run, the pane in front reads its layers again, a command line's run of files once, at its end; and with the scope on Page, after a change of page.

Below the rows, Apply's command group (R3):

- **Tokens**, a field with every token's and group's path as suggestions, and under it what the query names: *a dimension token*, *a group: its tokens reach fields by their last keys*, or that it names nothing, which holds Plan.
- **Field**, only for one token, picking from the fields its type reaches (`applyFieldsFor`), or *by its last key*.
- **The kinds:** Frames, Instances, Component definitions.
- **One line of warning:** a field Figma cannot bind takes the token's value in the declared defaults, named (R10), and Apply writes no stamp, so on a component a file built what it wrote reads as drift at the next build.
- **Plan** and **Execute**, on the scope.

**Plan** sends `PLAN_APPLY`; the plan, named `apply plan`, goes to the result surface, one row per layer and field, each value written in place of a binding naming its context before Execute. **Execute** is on only while the settings on screen are the ones the plan was made with (R10): another token, field, scope or kind turns it off, and putting it back turns it on. A change of Figma's selection does not: the plan names its layers.

At the foot, the conventions card: the file and its patterns with **Audit**
and **Replace…** (or **Load…**), then *Bind what the patterns match* and
*Scaffold missing variables, then bind*, each Plan and Execute, on the scope.
Their Execute follows the scope the same way, and another conventions file turns
it off. A file that does not load leaves the last one's name and patterns.

### Build

Blueprints and component files kept in this file, what they need, the lock,
and building from them. The header says how many files are kept, then counts the
components, the blueprints, the files not built and those not compared, with
when the store was read.

**The rows.** A row per kept file, one open in place. A component file's row: the set glyph, the name, `n members · n axes`, where it is built, and the dot: red ring when no set is stamped as built from it, grey when it is built but nothing has compared the set with its file. The comparison of a set with its file does not exist yet (a dry run could make it, since it plans a patch only where a receipt says so, but nothing asks), so the row says *not compared* rather than guessing.

Open, it shows the file, the axes, the properties, the token groups and the page it builds into, then **Plan build** (to the result surface, where its Execute waits behind *Allow breaking steps on this build* when a step breaks instances), **Build**, **Replace file…** and **Forget**. A kept file that no longer reads against the loaded design system has the red ring and *does not read*; open, it says why, and its **Plan build** and **Build** are off.

A blueprint's row: the template glyph, its page's name, `blueprint · n members`, and what its needs come to: `n needs not looked` with the grey ring before anything looked, then what the last look found, missing ones in red, `tokens differ` and `would swap` in amber, and a key nothing could check counted apart as `not checked` (R16). Only a look that found everything says *every need found*; a blueprint that names nothing outside itself *needs nothing outside it*.

Open, it says that a blueprint is not built as a whole yet and that each component builds from its own file; it has no **Plan build** or **Build**, since a button that can only be refused is not shown (R10's corollary). Then the file, the page it builds into, and its **needs**, a row each, with **Look up** (later **Look again**) and when it looked (R15):

- *tokens*: the entry it names, held against what the Load pane loaded by its
  files' names: *loaded*, *not what Load loaded* (with what is), or *not
  loaded*. When the blueprint names a map, the loaded map's hash is said; the
  plugin cannot read the blueprint's map to compare the two.
- *library*: *in the lock*, with who wrote the entry, or *not in the lock*;
  either way with the name it is read as, when Build's overrides map sends the
  library elsewhere.
- *component*, one of:
  - *found*, in this file;
  - *from library* …;
  - *would swap*: found, and a stamped instance shows another component now, which a relink would change;
  - *by key*: a key, which a look cannot check without importing it;
  - *missing*;
  - *stops a build*: in this file and in a declared library, or in two libraries;
  - *a component of this blueprint*: one a body of the blueprint defines, which needs no look.

Until a look, each reads *not looked* with the grey ring. A look is
`LOOK_UP_NEEDS`, the locator's dry pass, which imports and writes nothing; a
body whose dry pass stopped is said above the needs, since what it would swap is
then unknown. A blueprint kept again after the look reads *not looked* again.

A missing component offers **Use the selected instance** in its row, with the
library's name in a field beside it, filled with the blueprint's first
`library` line: the plugin cannot read a library's name, so the person says it
before the pick runs (R10). With no single layer selected, the row says to place
one from the assets panel and select it instead of showing a button.

**The lock card**, below the rows: a row per library, its name, who wrote the
entry (*found by discovery*, *written by a build*, *written by the command
line*, *picked by a person*: an event, R11), how many components, styles and
variables it holds, its file key where one is held, and **Forget**. Under them,
**Discover variables** (its rows go to the result surface, headed `discovery`)
and **Plan relink**.

**Plan relink** is a dry build of every kept file through the build entry,
reporting only what a relink would do: an `UPDATE` row per stamped instance it
would swap (R14), a row per file or body it could not plan, and a note per
library the swaps import from, saying that a key imports only once the library
is published and its update accepted here, which the plugin cannot see. Headed
`relink plan` (R6). It has no Execute: a relink is executed by each file's
**Build**.

**The overrides map** for Build, drawn with the table Load's map uses, *name as written* beside *used instead*, and held in the lock's record. Its editing is deliberately small: **Remove** at the end of each row, and one row of two fields and **Add** below, off until the lock has been read; until then the card does not say how many entries it holds either (R11). To change an entry, remove it and add it again.

The map is sent whole on each change (`SET_BUILD_OVERRIDES`), and drawn as it is sent, so the next change starts from it, and the answer to an earlier one does not undo it. If it cannot be saved, the lock is read again.

**Add a .kdl file** takes a picked or dropped component file or blueprint; one
that does not read is refused, with every problem in the result surface (R13).
With nothing kept: a few words on what to add and the add button, and the lock
and the map below them.

---

## The result surface

One row function serves every plan type, the audit, and the component report (R14): a kind column 44px wide (10px mono), the path, and a short reason on the right.

| Kind | Colour | What it is |
|---|---|---|
| `CREATE` | green | a thing made |
| `UPDATE`, `PATCH` | quiet | a thing changed; `PATCH` is a component layer's |
| `SKIP` | amber, or grey when the reason is `unchanged` | an operation left out |
| `BREAK`, `FAIL` | red | a removal, or a step that breaks instances; what failed or stopped a run |
| `WARN` | amber | a warning |
| `NOTE` | grey | said for information, such as a layer left alone |
| `BOUND`, `UNBOUND`, `MISSING` | grey, amber, red | the audit's own, a row per property a convention matches: bound, not bound, or no such variable in the file |

A `SKIP`'s reason is a sentence, unless it is `unchanged` or `drifted`, so it goes whole on the second line; it is a problem in a sync plan, and routine in the others, which skip a row for each layer and field a token does not reach.

A path keeps its right end, the leaf: its cell is laid out right to left so the ellipsis falls at the start (R12). A row reporting a problem has a 2px gutter, a ground of its tone, and its message whole on a second line (R4); its short reason takes the labels' grey, since the faint one cannot be read there.

A style renamed reads as a variable does: an `UPDATE` row saying `renamed` and
the name it takes, and on its second line which name went, as a problem, since a name given by hand is lost. What a plan removes, a mode, a variable or a style, is one
`BREAK` row, the sentence that says what it costs, whether the plan carries the
removal out or only lists it (R14). A removal that failed has a row of its own,
with the name and `style deleted`.

An `APPLY_TOKEN` is an `UPDATE` row: the layer and the field as its path, then
the token and `bound`, or `value in` the context it is written in; where a field,
or part of it, is written as its value, the plan's line saying so is the row's
message, and the row counts under the *written as a value* chip rather than
*update*.

A component run draws one row for each of its steps (R14), a new artboard's
saying how many layers it makes. Two kinds have no row of their own, since the
report already says them: a `LEAVE` is a `NOTE`, and an `OVERWRITE` a `WARN`. A
layer removed from an artboard goes with whatever a person put in it, so it is a
`BREAK` row; one removed from a member is an `UPDATE` row, counted as *delete*.
The header says `written` only when a step wrote something (R11).

A person's copy of something Toghen wrote is one row: a variable's or a style's is a `SKIP` whose reason says whose copy it is and that it was left alone; a layer's, a member's or a set's is a `NOTE`, as every `LEAVE` is. A removal that strips the stamp from a person's copy says so on its own row, as its message: a `BREAK` row's, or a layer's `UPDATE` row's, `removes "Footer"; its copy "Footer" (12:3) keeps no stamp`.

An object Toghen wrote that was cut and pasted, whose stamp is written again with its new id and nothing else, is an `UPDATE` row whose reason reads `stamp, moved` (a component layer's is its `PATCH` row).

A sync plan lists only the tokens it is for (R14): the variable plan draws no
row for a token the style plan builds, and the style plan none for a variable's,
so a token is in one plan. A skip carries its cause in the operation; the screen
draws one `SKIP` row per skip and does not group them.

The count chips are **filters**: one press shows only those rows, a second
shows all. They are counted from the rows they filter, so a chip always says
how many it will show, and a row counts under one chip (R14): a drifted token
reads `SKIP` and counts as *drifted*, not as *skip*. Collapsed, the chips stay in the bar and the source gives
way (R12). Past 200 rows, "…and n more" shows the rest on a click.

The footer says what a command left to say:

- **After a run,** `7 applied · 1 skipped · 0 failed`, with the failed operations as rows. `skipped` counts the plan's skips, the operations whose prerequisite failed and the cancelled ones, which are also said apart (`2 cancelled`); the plan's warnings and notes keep the counts its chips gave them (R14).
- **While one runs,** the progress and **Cancel**, which only asks: the run stops at its next operation, and the screen stays busy, with every Execute off, until the run reports what it did.
- **For a build plan the Build pane asked for,** its **Execute**, held while a breaking step is not allowed. A variable plan lists a breaking step as a row and offers no such checkbox: the screen's Execute never deletes a mode (see the guide, *A context removed from the document*).

## The drift popover

A drifted or upstream dot anywhere (a Tokens row, an Apply row, the Sync pane's sync line drift note when one token drifted) opens a 316px popover beside it: in which modes Figma differs, the table of modes with swatches, why that is drift rather than a change in the document (or, upstream, which token it points to does not agree), when that was looked at, and three actions at most: **Open in Tokens**, **Select the n layers** (bound on this page), and *Put the document's value back*, disabled until the pin model exists.

It takes focus as it opens. It closes on Escape, on a click outside, and when the pane in front changes; closed by Escape or its own button, it gives focus back to the dot that opened it. It also closes when what it says may no longer be so (R11): when a document loads, a new look answers, a run or a component build has written, or Figma's page changes. Nothing gives focus back then.

---

## The inner design system

The plugin's design system lives in its own package,
[`@toghen/ui`](https://codeberg.org/Toghen/ui/src/branch/main/specs.md), whose
`tokens/` is a Toghen resolver document, and **it is the source of truth**: this
section says what its groups are for, not what each value is. A table of values
here would be a copy of another package's file, and the copy loses. Beside the
groups below, each component has a group of its own (`button`, `row`, `chip` and
the others), which that package describes, and a few small shared values have
theirs: `sz`, `bw`, `off`, `clear`, `ring`, `hue` and `wash`.

| Group | Property | For |
|---|---|---|
| `bg` | `--tg-bg-base`, `-card`, `-raised`, `-sunken`, `-hover`, `-pressed`, `-selected` | the grey ground, a card, buttons and popovers, inputs and spines and an open row, hover, pressed, the chosen column item |
| `line` | `--tg-line-1`, `--tg-line-strong` | hairlines between rows; control borders and region edges |
| `text` | `--tg-text-1`, `-2`, `-3`, `-inert`, `-on-accent` | names and values; labels; times and counts; the disabled; words on the accent |
| `text` | `--tg-text-body`, `-small`, `-label`, `-code`, `-title`, `-heading`, `-control`, `-tab` and their variants | a whole text style each: weight, size, line height and face, for `font` |
| `accent` | `--tg-accent-bg`, `-bg-hover`, `-bg-pressed`, `--tg-accent-text` | the active tab and the one primary button, with its states; links |
| `status` | `--tg-status-ok`, `-warn-dot/-text/-bg`, `-err-dot/-text/-bg`, `-info-bg` | each tone in three: the mark, its words, its ground. Green is never an all-clear |
| `swatch`, `shadow` | `--tg-swatch-semantic-edge`, `--tg-shadow-pop` | a swatch's edge in either theme; the popover's lift |
| `font`, `fs`, `lh` | `--tg-font-ui`, `--tg-font-code`, `--tg-fs-1…5`, `--tg-lh-normal`, `--tg-lh-tight` | Geist for words, Geist Mono for every path, value and name |
| `sp`, `h`, `w`, `r` | `--tg-sp-*`, `--tg-h-*`, `--tg-w-spine`, `--tg-w-kind`, `--tg-r-1…3` | spacing on a base of 4; the heights of tabs, rows, controls and bars; the spine and the kind column; radii for chips, controls, cards |

Everything sits under one group, `tg`, so lib's `cssPropertyName` writes
`--tg-…`. A token and a group cannot share a path, which is why the design's
`--tg-text` is `--tg-text-1`, `--tg-line` is `--tg-line-1`, `--tg-accent` is
`--tg-accent-bg`, and the design's short status names are `--tg-status-…`.
Colours are structured `{ colorSpace, components, alpha }`, dimensions
`{ value, unit }`, the faces `fontFamily` lists, the popover's shadow a
two-layer `shadow`. A weight is not a token of its own: a text style carries it,
and the stylesheet writes 400, 500 or 600 where a place departs from its style.
Nothing the token document names is hard-coded in CSS.

`base.tokens.json` holds what does not vary (the accent, the faces, the sizes,
the text styles, the components' groups);
`theme.light.tokens.json` and `theme.dark.tokens.json` hold the colours that do.
The modifier spells each context as `.figma-{context}, [data-theme='{context}']`,
so `@toghen contexts` in `src/tokens.css` writes both blocks; the preview page
sets `data-theme` or Figma's class by hand. `@toghen mixins` in `src/index.css`
writes one mixin per group, named by its path (`tg.button` gives `--tg-button`).
Each component applies its group's mixin in its own rule with `@apply`, and the
group's parts come with it, nested.

### The build step

The design system builds its own sheet, `dist/toghen-ui.css`, with the fonts inside it; [its specs](https://codeberg.org/Toghen/ui/src/branch/main/specs.md#build) say how.

This package's `build.mjs` reads that file and puts it in the window's first
`<style>`; `ui/styles.css` is the second. Both go through esbuild first, in
every build, which drops their whitespace and their comments, except a notice (`/*! … */`),
and lowers nothing: its target is the Chromium of Figma's desktop app. Nothing generated is committed. The
design system's `test/build.test.ts` reads the written CSS, since the build
cannot see a value that resolves and serialises badly, and this package's
`test/uiStyles.test.ts` reads the installed one.

### What the fonts cost

Each text family is one variable woff2 from the `geist` package, which covers
the three weights the screen uses. The package ships the full files and no Latin
subset, and cutting one at build time would need a font tool the repository does
not have; the two files are 116.6 kB together. The icons are one file of
147.4 kB, Phosphor's regular weight from `@phosphor-icons/web`, which carries the whole set, though the
stylesheet writes a rule only for the icons the map names.

As base64 the three are 352 kB, more than half of the page: `dist/ui.html` was
637 kB on 23 December 2026. `code.js` embeds the page, so it grows by the same.

---

## Vocabularies

### Dots

Eight, and silence. 6px, filled or a 1.5px ring; `<tg-dot data-state="…">`, the design system's.

| state | looks | means |
|---|---|---|
| `none` | nothing | looked, and agrees. Clean is silence |
| `drifted` | amber, filled | the Figma value differs from the document's |
| `upstream` | amber ring | agrees, but what it points to does not |
| `absent` | red ring | not in Figma |
| `unread` | grey ring | nothing has looked |
| `connected` | green, filled | the command line is paired (status bar and Source card only) |
| `busy` | accent, filled | something is running or being read |
| `idle` | grey, filled | nothing is running (the status bar only) |
| `error` | red, filled | the last command failed (the status bar only) |

A group's or a collection's dot is the worst of what it holds, drift first:
a drifted value is someone's edit a sync would not take, an absent one is work
a sync will do. A drifted or upstream dot that names a token opens the drift
popover.

### Glyphs

One Phosphor icon per kind of thing, from the design system's icon map
(`@toghen/ui/icons.js`, its `GLYPHS`): `token`, `variable`, `collection` (also
the design system), `mode`, `style`, `group`, `set`, `layer`, `template` (also
"declared by the file"), `sheet`, `command-line`, `conventions`, `look-again`,
`search`, `info`, `warning`, `engine`. A counter is a glyph and a number. What a
control does (chevrons, close, upload, export, add, the window switch) is an
action icon, the map's `ACTIONS`. The screen draws either by its name with
`icon()` from `ui/markup.js`.

---

## Components

Light-DOM custom elements, no shadow root, no framework. The leaves are the
design system's (`@toghen/ui/elements.js`, imported once in `ui/main.js`):
`tg-dot`, `tg-chip`, `tg-segmented`, `tg-tabs`, `tg-callout`, `tg-card`,
`tg-row` and `tg-list`, written through the helpers of `ui/markup.js`; they
take attributes. The containers are the screen's own: they take the whole
state through a `state` setter and draw from template strings (`escHtml` for
text, `escAttr` for an attribute). A container replaces its markup only when the
string changed, and carries across what a person typed, ticked and where the
caret was, by id, and which control had focus, by what names it
(`TgElement.patch`); an input whose value the state owns says so with
`data-controlled`. While a dead key or an input method is composing a letter,
nothing is replaced; the end of the composition draws what waited. Listeners are
delegated, because rows are replaced on every change that matters.

| Element or helper | File | What it draws |
|---|---|---|
| `icon()`, `dot()`, `chip()`, `callout()`, `row()`, `card()` | `markup.js` | the design system's icon, dot, counter chip (`data-tone`, `data-size`, `data-variant="code"` for the result surface's filters), callout (`data-size="sm"` inside a row's detail), row of a card, and card under a label with an optional time |
| `drawTabs()`, `initTabs()` | `components/tabs.js` | the tabs of the design system's `tg-tabs` strip, kept true to the state |
| `tg-pane-load`, `-sync`, `-tokens`, `-apply`, `-build` | `components/pane-*.js` | the panes |
| `overridesTable()` | `components/overrides-table.js` | an overrides map: a name as written beside what is used instead; Load's files, with the keys that matched nothing, and Build's Figma objects, with a Remove per row (`removable`) |
| `tg-results` | `components/results.js` | the result surface; `resultView(state)` is what it shows |
| `tg-status-bar` | `components/status-bar.js` | the status bar and the window switch |
| `tg-popover` | `components/popover.js` | the drift popover |

---

## State

`ui/state.js` keeps one object; `setState(patch)` merges and renders,
`showResults(source, patch)` replaces what the surface shows and opens it.
A patch that clears `errorMessage` and names no `status` takes `error` back to
`idle`, so the bar never says "error" with nothing to say (R11).
`null` is never "fine": `syncState: null` is "not asked yet", `inspection:
null` is "nobody has looked" (a run leaves the picture standing, and so does the same document loaded again, which marks it `partial` when tokens left it), `templates: null` is "not read yet", and each is
drawn as such.

```javascript
{
  // The document, from DOCUMENT_LOADED / DOCUMENT_STATE
  documentLoaded, documentName, documentDescription, documentVersion,
  tokenCount, styleCount, modifiers, modes, modifierDefaults, defaultMode,
  exportContexts,          // modifier → the context picked for Export; none is its default
  docCollections,          // what a variable sync would build
  fileName, loadedAt,      // loadedAt only when this window saw the load
  composition,             // what the load read and how; the Load pane's picture
  loadPick, loadOverrides, // picked and not loaded yet: the files, entry, form, name; the map
  syncState, recents,
  figmaCollections, collectionsAt,

  // Tokens
  tokenGraph,              // TOKEN_GRAPH: values and edges
  inspection, inspecting,  // CORRESPONDENCE: where each token stands
  tokensTrail,             // the open columns; null follows attention
  tokensQuery, inspectOpenPath, inspectOnlyDifferences,
  boundLayers,             // variable name → BOUND_LAYERS; null while asked, `failed` when the count was not made

  // Apply
  selectionScope, selectionBindings, selectionReading, pendingBind,
  applyTokens, applyField, applyKinds,  // the token query, the field for one token, the kinds
  conventionsLoaded, conventionCount, conventionsFileName, conventionsPicked, auditResult,

  // Build
  templates, templatesOpen, pendingBuild,
  lock,                    // LOCK: the libraries and Build's overrides map
  overridesWaiting,        // how many edits of that map wait for an answer; it stays as edited until none does
  needs, needsLooking,     // NEEDS by blueprint name; no entry is "not looked"

  // Commands and the result surface
  status, plan, planAt, progress, lastResult, componentResult,
  planAsked,               // what the Apply pane asked its plan with; its Execute compares it with the settings
  resultsSource, resultsOrigin, resultsAt, resultsCollapsed,
  resultsFilter, resultsShowAll, resultsExecute, allowBreaking,

  commandLine,             // { phase, at }: an observed event
  popover,                 // { path, x, y, panel } or null
  windowMode,              // 'narrow' | 'wide', from WINDOW_MODE
  activePanel, errorMessage, selection, pageId,
}
```

---

## The preview page

`ui/dev/preview.html`, served by `scripts/preview.mjs` (`pnpm preview`, after a
build, at <http://127.0.0.1:4174>, or another port given as `PORT`), is how the
screen's look is checked. What needs no eye is tested in Node under a small page
shim (`test/screen.test.ts`, `test/support/screen.ts`): what each element draws
from a state, what the result surface shows (`resultView`) and where the drift
note comes from (`driftKnownFrom`).

The preview holds the built `dist/ui.html` in an iframe, a theme switch that sets `figma-light` or `figma-dark` on the iframe's `<html>` as Figma does, the two window sizes and the 320px minimum, and fixture buttons that post messages shaped as `shared/protocol.ts` says:

- nothing loaded;
- a synthetic design system loaded with a sync's stamps and two drifted tokens: a resolver document whose overrides map sent one file elsewhere and has one key that matched nothing, and a folded part axis among its collections;
- the same document loaded again with one token changed;
- two token files loaded as one collection;
- a correspondence picture;
- a selection with bound, drifted and plain fields, one holding a value Apply wrote;
- an apply plan: bound rows, a colour's alpha and an `x` written as values naming their context, a skip;
- four kept component files and a blueprint;
- the Build pane: the blueprint's needs in every state, and a lock of two libraries with an overrides map;
- a style plan that renames a style;
- a relink plan;
- a build plan with a breaking step.

It also plays the main thread: the commands the screen sends are answered from
the same fixtures. So a Load (token files when a name is sent), a recent (from
its bundle), Plan and Execute (Apply's included: one token on `x`, `y` or
`cornerSmoothing` is written as its value), a Bind, a build plan, a look at
needs, a pick, Forget, the overrides map, Discover, Plan relink and the window
switch round-trip. `window.preview` drives it from a script. Nothing of it ships.

---

## File reference

| File | Role |
|---|---|
| `ui/ui.html` | The shell's elements, with `INJECT_CSS` / `INJECT_JS` placeholders |
| `ui/styles.css` | The application's rules, after the design system's sheet, reading only `--tg-*` properties |
| `ui/main.js` | Entry: answers from the main thread → state, and the first requests |
| `ui/state.js` | The store |
| `ui/render.js` | Hands the state to each element; which pane is in front |
| `ui/format.js` | Dates, counts, escaping, the monogram |
| `ui/markup.js` | The markup of the design system's components: icons, dots, chips, callouts, rows, cards |
| `ui/inspect.js` | Asking for a look, and the document's graph, when Tokens is in front |
| `ui/components/` | The elements, above |
| `ui/commandBus.js` | The message bridge to the main thread, and who sent the running command |
| `ui/bridge.js` | The socket to the command line |
| `ui/shell.js` | The window grip and the result surface's splitter |
| `ui/dev/` | The preview page and its fixtures; not shipped |
