# Support single-mode palettes, soft on-color ink, and surface linkage

> Superseded by [ADR-0067](./0067-declarative-css-themes-and-ui-parts.md).

[ADR-0052](./0052-generated-theme-pipeline.md) split **palette** from **recipe** so every palette shares one elevation language and reaches the page as compiled classes. Classic palettes such as Dracula and Catppuccin bring three requirements that the first version did not answer: a palette that only authors one **mode**, filled controls that use the theme's dark ink instead of stark black, and code blocks, diffs, and terminals that belong to the same palette.

## Allow single-mode palettes to lock the active mode

`ThemeSpec.modes` accepts one mode (`light` or `dark`) or both. A single-mode palette emits CSS only for the modes it declares (for example `.palette-dracula.dark`), locks the active mode while selected without overwriting the reader's stored mode preference, and displays a note explaining why the Theme selector is disabled.

The alternative was to keep `derivedModes` and synthesize a second mode by heuristic inversion. We retired `derivedModes` because a hand-crafted dark palette inverted mechanically loses the author's design intent, and locking mode follows the same UX already established by the runtime `custom` palette. Because `apps/web/index.html` runs before any bundle, it carries a small `lockedModes` map checked against `THEMES` in `packages/ui/tests/theme-registry.test.ts` so first paint applies `.dark` without a flash.

## Prefer theme dark and light ink on filled controls

The shared recipe keeps translucent `borderVeil` and `accentVeil` washes so borders and hover surfaces adapt uniformly across page, card, and popover elevations. On filled controls (`primary`, `destructive`, `warning`, `info`, `success`, and `sidebar-primary`), `onColor()` now prefers the palette's own dark or light ink (`neutral[10]` or `neutral[100]` in dark mode; `neutral[0]` or `neutral[100]` in light mode) whenever it reaches APCA >= 38, falling back to pure black or pure white only when needed.

Making ink softer as a uniform recipe rule keeps all palettes under one rulebook without per-palette flags or per-token overrides.

## Link syntax themes and terminal palettes through shared CSS and lazy themes

Built-in palettes declare optional `syntax` (`code` and `diff` syntax theme names per mode) and `terminal` (16 ANSI colors per mode):

- **Terminal palette**: The recipe compiles sixteen `--terminal-0` through `--terminal-15` custom properties for every palette and mode — using the palette's declared terminal palette when present, or generating contrast-checked ANSI colors from its neutral and semantic ramps by default (including `system` and runtime `custom`). `terminal-view.css` maps `--term-color-N` to `var(--terminal-N)` inside `.terminal-view .wterm` so `@wterm/dom`'s own defaults do not mask `:root`.
- **Syntax theme**: Chat/tool code highlighting (`highlighter.tsx`) and file/review previews (`code-preview.ts`) resolve `{ code, diff }` names from `paletteSyntaxThemes(palette)`. Extra syntax themes (`catppuccin-latte`, `catppuccin-mocha`, `dracula`) load lazily on first highlight so initial bundle size stays flat, and `--diffs-bg: transparent` keeps preview surfaces flush with the active UI surface. `system` and `custom` keep `github-light/dark` and `pierre-light/dark`.

## Considered Options

- **Keep `derivedModes` and derive an unauthored light mode for Dracula**: avoids mode locking, but drifts from Dracula's dark identity and duplicates single-mode handling beside `custom`.
- **Allow per-token color overrides for `border` and `accent` in `ThemeSpec`**: preserves opaque surface hues, but breaks uniform veil elevation across nested cards and popovers.
- **Map ANSI colors only for palettes that provide a terminal palette**: leaves light `system` and `custom` terminals with `@wterm/dom`'s dark-only defaults.
- **Bundle every syntax theme up front**: simplifies highlight loading, but penalizes users on the default palette.

## Consequences

- `ThemeSpec.modes` is partial; helpers (`supportedModesOf`, `paletteModes`, `lockedPaletteMode`) govern which modes exist rather than indexing `.light` and `.dark` directly.
- Every shipped single-mode palette must be listed in `lockedModes` inside `apps/web/index.html`, guarded by `packages/ui/tests/theme-registry.test.ts`.
- Changing `--terminal-*` generation in `recipe.ts` updates `theme.generated.css`; regenerate with `vp run theme` and audit gamut and APCA contrast in `packages/ui/tests/theme-audit.test.ts`.
