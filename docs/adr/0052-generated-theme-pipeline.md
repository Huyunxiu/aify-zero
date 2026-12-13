# Generate themes from a palette and a recipe into compiled classes

> Superseded by [ADR-0067](./0067-declarative-css-themes-and-ui-parts.md).

Previously, `globals.css` declared hand-written `color-mix()` tokens and one light-mode shadow in `@theme inline`, which could not support dark shadows or a second palette. The interface theme now comes from one build-time pipeline under `packages/ui/src/theme` and `scripts/generate-theme.ts` that writes `packages/ui/src/styles/theme.generated.css`.

## Change values, keep published names

The generator keeps every published shadcn token name (`--background`, `--border`, `--ring`, `--accent`, etc.), the thirty `--neutral-*` steps, and the seven `--shadow-*` names untouched so newly installed shadcn components adapt automatically without hand edits.

`--accent` is generated as a 6% foreground wash (`oklch(0 0 0 / 0.06)` in light, `oklch(1 0 0 / 0.06)` in dark) paired with full `--accent-foreground` ink, so standard `hover:bg-accent` and `focus:bg-accent` lift on every surface (`background`, `card`, `popover`) without custom utilities.

`globals.css` maps `--shadow-2xs` through `--shadow-2xl` to `var(--elevation-*)`, and `theme.generated.css` fills `--elevation-*` per mode with different geometry: far and soft on light surfaces, short offset and higher opacity on dark surfaces.

The contract rule is strict: values may move, names may be added, and no published name may be removed or renamed (`packages/ui/tests/theme-contract.test.ts`).

## Keep palette and recipe apart

A **palette** supplies the ramps — either generated from neutral and accent anchors, or passed through `overrides` via `rampThrough()`. A shared **recipe** maps ramp steps onto tokens, borders, washes, and elevation shadows (step 10 page, step 14 control surface, step 18 border, step 0 light popover or step 16 dark popover, step 6 recessed dark sidebar).

Every palette shares one elevation language. Adding a palette adds one spec file under `packages/ui/src/theme/themes/` without editing the recipe.

## Compile each palette to a class applied before first paint

`theme.generated.css` emits `:root` and `.dark` for the shipping palette, and `.palette-<name>` and `.palette-<name>.dark` for every other shipped palette. Switching shipped palette or mode is one `classList` call with no runtime recomputation.

When the user selects the runtime `custom` palette, the browser calls the same pure generator through `renderModeSheet` into `<style id="aify-custom-palette">` scoped to `:root.palette-custom`, and background lightness (`L* > 50`) selects `light` or `dark` mode. Both the inputs and the rendered CSS are cached in `localStorage`.

A small inline script in `apps/web/index.html` reads the stored values, sets the mode and palette class, and restores any cached custom `<style>` before first paint to prevent a flash. `packages/ui/tests/theme-registry.test.ts` checks its duplicated storage keys, shipping palette name, style element id, and class prefix against the constants.

## Considered Options

- **Keep hand-written `color-mix()` tokens or rename tokens to generator vocabulary**: cannot answer a second palette, or breaks newly installed shadcn components that expect the published names.
- **One shadow color with mode-based opacity, or separate dark shadow utilities**: opacity alone cannot fix light-mode geometry on a dark surface, and mode-specific utility names leak mode into every component call site.
- **Generate every palette from three colors, or give each palette its own mapping**: breaks palettes that publish their own ramps (such as Solarized), or lets elevation drift apart across palettes.
- **Inject a `CSSStyleSheet` at runtime (`adoptedStyleSheets`) or write inline custom properties (`style.setProperty`)**: recomputes and rewrites ~70 declarations on every mode switch and adds precedence rules against compiled blocks. Not needed while every palette is shipped at build time.

## Consequences

- Never hand-edit colors in `globals.css` or `theme.generated.css`; regenerate with `vp run theme` and verify with `vp run theme:check`.
- Adding a palette takes one spec file, one registry entry, and one label, and adds ~4 KB before gzip to `theme.generated.css`.
- A change to the recipe moves every palette at once, so review diffs against `theme.generated.css`; `theme-contract.test.ts`, `theme-audit.test.ts`, and `theme-registry.test.ts` hold the invariants.
- The runtime `custom` path writes one `<style id="aify-custom-palette">` element scoped to `:root.palette-custom` using the exact same recipe as shipped palettes; bulk runtime stylesheet injection for arbitrary multi-mode themes stays unnecessary while shipped palettes come from the build.
