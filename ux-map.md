# The Map — what each area of the screen is for

> One row per area. Keep it plain.
> "What it's for" = the kind of thing allowed to live here.
> "Limits" = how much room / how dense / what must or must not sit here.
> A mark such as (R5) names the rule of that number in [ux-rulebook.md](./ux-rulebook.md). What each area shows and does is in [ui.md](./ui.md).

_Project:_ `@toghen/figma`, the Toghen Figma plugin
_Last updated:_ 2026-12-25

The plugin runs in a resizable window. Its width is **our** choice, not Figma's: `showUI` documents a minimum of 70×0 and no maximum, and `figma.ui.resize()` works at any time. Nothing in this map should be justified by "the panel is narrow", because the panel is as narrow as we made it.

## Big regions (whole screen)

| Area | What it's for | Limits |
|---|---|---|
| **Tab strip** | Choosing which working area is in front | Nothing else lives here: no actions, no status. Five panes; must take one more than today without labels truncating or wrapping at the minimum width, 320px (the glyphs step aside below 400px). Measured with a sixth label as long as *Templates*: whole, on one line, ending 4px short of the edge |
| **Pane body** (`main`) | One working area's own controls and content | Scrolls. Must not contain a second vertical scroll region. The Tokens browser is the one horizontal region, and only when a column does not fit |
| **Result surface** | Everything a command produces: plan rows, progress, outcome | Shared by every pane, rendered once. Resizable and collapsible. Never duplicated per pane. Its count chips are filters: one press shows only those rows, a second shows all again; collapsed, the chips stay in the bar and the source gives way. It holds one setting, by exception: the checkbox that allows a build plan's breaking steps, under the last of them |
| **Status bar** | The plugin's own condition, in one line, and the two controls that are about the plugin itself: the window switch and the command-line connection | One line, always visible, never scrolls. Left, "is it busy / did it fail"; right, the command line's connection as an event with its time, and the switch between the window's two remembered sizes. Nothing about the design system |

## The five panes

| Pane | What it's for | Limits |
|---|---|---|
| **Load** | What the design system is made of: the files it reads and how they combine | With nothing loaded, one way in and nothing else, and the two states look different (R8). What was picked waits with the entry chosen and, for token files, the collection's name, on screen before Load runs (R10), and the overrides map beside them (R3). Collisions go to the result surface, never here (R2); how the collections stand in Figma is Sync's. How it behaves: [ui.md, Load](./ui.md#load) |
| **Sync** | The state of the design system *in this file*, and the commands acting on the whole of it | Needs a document; its tab is inert without one, as Tokens' is (R8). What Export will write is picked on screen before it runs (R10). Where the document came from is Load's. How it behaves: [ui.md, Sync](./ui.md#sync) |
| **Tokens** | Looking at what exists: where each token stands between the document and this file, and how the tokens point to one another | It describes and navigates; the one thing it changes is the selection. A token's detail opens in the pane, never in a dialog. Says when it looked (R15) and never borrows the result surface. The browser is the pane's one horizontal scroll region, and only when a column does not fit (R1). How it behaves: [ui.md, Tokens](./ui.md#tokens) |
| **Apply** | What the selected layers are bound to, and putting a token or a set on a scope | Follows Figma's selection. There is still no query over layer names: the selection already says which layers. A value Apply wrote reads as plain, since no stamp records it (R11). The context a written value takes is on screen before Plan (R10). Nothing about the design system as a whole. How it behaves: [ui.md, Apply](./ui.md#apply) |
| **Build** | Blueprints and component files kept in this file, what they need, the lock, and building from them | Component files build from here; a blueprint has no Build, since it is not built as a whole yet (R10's corollary). Needs read *not looked* until a look (R16). Plan relink, Discover variables and Plan build report to the result surface (R2). The lock card and Build's overrides map sit below the rows. How it behaves: [ui.md, Build](./ui.md#build) |

## Objects — the small neighborhoods

| Object | What it's for | Limits |
|---|---|---|
| **Result row** | One operation's outcome | Kind, then what it happened to, then why. A row reporting a problem is separable from a routine one at a glance |
| **Status block** (Sync) | Answering "what am I looking at" without a click | Says what is loaded *and* what this Figma file already knows about it. Never only the document. The collections table compares what the document would build with what the file holds, by name; a collection nothing has compared carries the grey ring, never silence (R16) |
| **Source card** (Load) | Where the document came from, and the command line's connection | The file's name and Replace, then the connection: the code field and Connect, or the last observed event and Disconnect. Nothing else. At the foot of the empty state it is a connection, not a second way for a person to choose a file (R8) |
| **Drift popover** | One token's drift, where its drifted or upstream dot was clicked | In which modes Figma differs and why that is drift, then three actions at most, the one that puts the document's value back shown disabled until the pin model exists. It closes whenever what it says may no longer be true (R11). How it behaves: [ui.md, The drift popover](./ui.md#the-drift-popover) |
| **Spine** (Tokens) | A column that no longer fits, kept as a strip at the left | Its name, its count and its worst dot, written up the strip. One click reopens that column. Spines collapse from the left only |
| **Command group** | One target's Plan/Execute pair | The settings that modify a command sit with it, not in the result surface (R3); the checkbox that allows a build plan's breaking steps is the one exception. A setting with nothing to choose has no control: Apply's field picker is for one token, since a group needs none |
| **Overrides table** (Load, Build) | An overrides map: each name as written beside what is used instead | One table for both maps, files in Load and Figma objects in Build. Load's is a standing picture of the last load, not a result (R15): a key that matched nothing is a row too, marked as a problem (R4). Build's is the map as the lock holds it, with the least editing that adds and removes an entry. Paths wrap rather than run past the pane's edge (R1) |
| **Lock card** (Build) | What each library a blueprint declares resolved to, and who wrote that | Who wrote an entry is said as an event, never "linked" (R11). What Discover variables and Plan relink find goes to the result surface, never here (R2). It says what the record holds, not whether a library is published or its update accepted: nothing on the screen can see that. How it behaves: [ui.md, Build](./ui.md#build) |
| **Command line group** (Load, in the Source card) | Connecting the plugin to `toghen-figma`, which then asks the plugin to load, plan, sync and build | One field and one button, or one status line and one button; nothing else. The status is the last event observed, with its time (R11). It sits outside the loaded block because the command line can load the document itself; what the command line produces goes to the result surface, never here |

## Open — not yet decided

- **An in-plugin overlay.** The drift popover is the one there is, and it has its row above. A second waits for a real case, and gets a row here saying what it is *for* before anything is drawn.
- **Where orphan Figma variables live.** The plugin can see the variables no token claims, and tell apart the *abandoned* (its stamp names a token the document no longer has) from the *foreign* (never ours); see [*Still open*](decisions.md#still-open). Nothing on the screen shows them. This table gets a row when someone decides what that area is *for*, before anything is drawn.
