# @toghen/figma

The Figma adapter of [Toghen](https://codeberg.org/Toghen/house). A resolver document, resolved through [`@toghen/lib`](https://codeberg.org/Toghen/lib), becomes a Figma file's Variables and Styles: a base collection, and one collection per modifier with a mode per context. A component file (`.component.kdl`) becomes a component set in the same file. Running again changes only the difference.

```sh
pnpm add -D @toghen/figma
```

It needs Node 24 or later.

The package holds three pieces:

- **The Figma plugin**, built into `dist/` with its `manifest.json`. Import it in the Figma desktop app.
- **Component files**, the format a component set is built from. See [component-files.md](https://codeberg.org/Toghen/figma/src/branch/main/component-files.md).
- **The command line**, `toghen-figma`. It pairs with the open plugin over a local socket and runs the whole job from a repository: read and check everything, sync variables, sync styles, then build each component file.

  It does the same in [FigCraft](https://codeberg.org/Toghen/figma/src/branch/main/guide.md#syncing-into-figcraft), the open-source design app, with no plugin, and into a `.figcraft` file with no app open, as in continuous integration.

The [guide](https://codeberg.org/Toghen/figma/src/branch/main/guide.md) goes from a fresh checkout to a synced file, and the [reference](https://codeberg.org/Toghen/figma/src/branch/main/reference.md) lists the protocol and the schemas. To change the plugin or the command line, start with the [specs](https://codeberg.org/Toghen/figma/src/branch/main/specs.md), and with the rules in the [constitution](https://codeberg.org/Toghen/figma/src/branch/main/.specify/memory/constitution.md).

## License

The code is MIT. See [LICENSE](https://codeberg.org/Toghen/figma/src/branch/main/LICENSE). The plugin's screen embeds the fonts Geist and Geist Mono, under the OFL 1.1, and Phosphor's icons, under MIT. Their notices are in `dist/ui.html`.
