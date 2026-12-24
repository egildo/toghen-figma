# Draft: a request to FigCraft, to report what a layer keeps and `node.get` leaves out, and to refuse an unknown binding

Drafted 22 October 2026, extended 23 October 2026, for Egildo to post to the FigCraft repository (storytold/figcraft) if he chooses. **Not posted.** Cut down 23 December 2026: FigCraft has reported a layer's component property bindings, a frame's variable modes, an exposed instance, a line's caps and a text's paragraph spacing and indent since 0.19.0, and a text's maximum lines at least since 0.20.0. What is left was measured again on 0.20.0 and 0.21.0 that day, and the fields a layer keeps while it does not show them were added.

---

**Title:** `node.get`: report what a layer keeps while it does not show it, and `normal` against `pass through`

**What happens now (0.21.0)**

`node.set` takes these, the layer keeps them, and `node.get` lists none of them until something else about the layer changes:

| Field | Left out while |
|---|---|
| `strokeWeight`, `strokeSides`, `strokeAlign`, `strokeJoin`, `startCap`, `endCap`, `dashes` | the layer has no stroke |
| `gridCell` (the cell, the spans and the two alignments) | a grid's child is hidden or absolute |
| `cornerSmoothing` | every corner's radius is 0 |
| `constraints` | the layer is in the flow of an auto layout, or at the top of the page |

Each comes back as it was written once the layer has a stroke, is shown, is rounded, or is absolute.

One field is never told: `blend` on a layer, where `normal` and `pass through` both read back as no `blend` key, so a read cannot tell them apart.

A slot (`component.makeSlot`) takes a name, preferred components and, since 0.21.0, settings, which `componentPropertyDefinitions` lists. Figma's slots also carry a description, for which `component.editProperty` has no parameter.

**What would help**

`node.get` (the command, the control method and MCP `get_node`) would report a field that is not at its default whether or not the layer shows it now, and `blend` when it is not the layer's default. Where a caller does not want the hidden ones, a parameter could ask for them. A slot's property would take a `description` and list it in `componentPropertyDefinitions`.

**A second ask: refuse a binding to a field that does not exist**

`variable.bind {ids, field: "strokeBogusWeight", variable}` answers `{ok: true}` and lists `strokeBogusWeight` in `boundVariables`. A misspelt field binds nothing and says nothing. Effects already refuse an unknown key (`effects[0]: unknown properties: offsetX …`), and so does `node.set` for an auto layout key off a frame; `variable.bind` could refuse an unknown field the same way, naming the fields it takes.

**Why**

A tool that keeps a file in step with a source, building components from a description and running again later, has to compare what the file holds now with what it wrote last time. Only then can it tell a hand edit (keep it, and say so) from a change in its own source (write it). Every other field it writes, `node.get` reports. These it can only trust to have stayed as written, so one of them changed by hand goes unnoticed.
