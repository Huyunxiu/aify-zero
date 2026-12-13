# Replace generated color ramps with declarative CSS themes, `--aify-*` tokens, and `data-part` UI hooks

Previously, [ADR-0052](./0052-generated-theme-pipeline.md) and
[ADR-0053](./0053-single-mode-palettes-and-surface-linkage.md) generated themes at build
time from LCH ramps and a single shared recipe (`theme.generated.css`). While that model
kept contrast uniform, it forced every look through one fixed surface ladder, one border
formula, and one shadow geometry, making it hard to author distinct UI aesthetics (such as
smoked glass, frosted porcelain, custom border weights, or zero-shadow flat themes) or to
prepare a clean styling surface for future UI extensions.

## Declare themes directly with `--aify-*` Theme Tokens

Every shipped theme now lives as a pure CSS stylesheet under `packages/ui/src/theme/themes/`
declaring the full set of public `--aify-*` **Theme Tokens** defined in
`packages/ui/src/theme/contract.ts`:

- Semantic colors for pages, cards, popovers, sidebars, brands, washes, borders, status
  states, and charts.
- Elevation shadows (`--aify-shadow-2xs` through `--aify-shadow-2xl`).
- Surface geometry, optics, typography, density, and scrollbars (`--aify-radius`,
  `--aify-border-width`, `--aify-surface-blur`, `--aify-font-sans`, `--aify-font-mono`,
  `--aify-density`, `--aify-scrollbar-thumb*`).
- Sixteen ANSI terminal colors (`--aify-terminal-0` through `--aify-terminal-15`).

`packages/ui/src/styles/globals.css` bridges `--aify-*` tokens to standard shadcn and
Tailwind v4 variables (`--background`, `--foreground`, `--primary`, `--radius`,
`--shadow-*`, etc.) while keeping `@layer ui-sdk;` on line 1. All components continue to
use semantic Tailwind roles and never read `--aify-*` directly unless implementing
theme-level surface rules.

## Expose stable `data-part` hooks for UI Parts

Core regions, overlays, and the visible surface of an overlay (`sidebar`, `popover`,
`dialog`, `dialog-backdrop`, `menu`, `composer`, `session-panel`, `transcript`,
`setting-group`, `code-block`) expose a stable `data-part`
attribute. Shared rules in `packages/ui/src/theme/surfaces.css` and future external themes
or CSS snippets can target `[data-part="..."]` without relying on fragile class names or
internal `ui-sdk` DOM structure.

## Ship five themes demonstrating opaque and optical styles

`packages/ui/src/theme/registry.ts` registers five themes:

- `system` (dual-mode `light` and `dark`, default on `:root`, preserving the crisp opaque
  Linear-inspired look).
- `slate` (single-mode `dark`, cool slate with smoked glass overlays).
- `cinder` (single-mode `dark`, warm stone with warm smoked glass overlays).
- `frost` (single-mode `light`, cool porcelain with frosted glass overlays).
- `paper` (single-mode `light`, warm paper daylight with soft porcelain overlays).

`ThemeProvider` (`packages/ui/src/blocks/theme-provider.tsx`) and the pre-paint script in
`apps/web/index.html` preserve `localStorage` key `"theme"` for mode preference (`light`,
`dark`, `system`) and use `"ui-theme"` with the `data-theme` HTML attribute for the active
theme identifier.

## Considered Options

- **Keep the LCH ramp and recipe generator and add per-theme override flags**: preserves
  3-color runtime generation, but accumulates flags for border width, blur, and arbitrary
  surface hues while still forcing authors to map flat tokens back onto step numbers.
- **Keep shadcn variable names (`--accent`, `--background`) as the public theme contract**:
  exposes misleading names (`--accent` is a translucent hover wash rather than the brand
  accent) and lacks first-class tokens for surface optics, density, border width, and
  terminal colors.
- **Load external theme directories and CSS snippets in this change**: prepares the full
  runtime loader immediately, but adds filesystem and server plumbing before the plugin
  system is built. Declarative CSS files and `--aify-*` + `data-part` already provide the
  exact contract a future runtime loader will mount.

## Consequences

- Retired the build-time theme generator (`generate-theme.ts`, `recipe.ts`, `palette.ts`,
  `ramp.ts`, `lch.ts`, `theme.generated.css`), the runtime 3-color `custom` generator, and
  the 30 `--neutral-*` utility steps.
- Retired `Ramp`, `Palette`, and `Recipe` from `packages/ui/GLOSSARY.md` in favor of
  `Theme`, `Theme Token`, and `UI Part`.
- `packages/ui/tests/theme-contract.test.ts` enforces token completeness across every
  shipped theme, `globals.css` bridging, `@layer ui-sdk;` cascade ordering, and basic
  reading contrast floors without imposing a fixed surface ladder or single shadow formula.
