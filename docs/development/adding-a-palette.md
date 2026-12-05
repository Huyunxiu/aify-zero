# Add a palette

A palette is the ramps a theme draws from. The recipe is shared, so one palette gives up to
two themes, one for each supported mode. The pipeline — how palette and recipe split, and how
a palette reaches the page — is [ADR-0052](../adr/0052-generated-theme-pipeline.md) and
[ADR-0053](../adr/0053-single-mode-palettes-and-surface-linkage.md).

## 1. Write the spec

A palette that is generated from its anchors takes about fifteen lines. `system` is the
reference:

```ts
// packages/ui/src/theme/themes/ayu.ts
import { parseOklch } from "../lch";
import type { ThemeSpec } from "../palette";

export const ayuTheme: ThemeSpec = {
  name: "ayu",
  accent: parseOklch("oklch(0.72 0.14 78)"),
  contrast: 30,
  modes: {
    light: { background: …, foreground: …, extreme: parseOklch("oklch(1 0 0)") },
    dark: { background: …, foreground: …, extreme: parseOklch("oklch(0 0 0)") },
  },
};

export default ayuTheme;
```

The surfaces are the anchors, and nothing else:

| Field        | What it is                                                         |
| ------------ | ------------------------------------------------------------------ |
| `background` | the page; step 10                                                  |
| `foreground` | the text; step 100                                                 |
| `extreme`    | past the page; step 0 — white in a light mode, black in a dark one |

`accent` holds one hue across both modes. `contrast` is the ramp density, and 30 is the
authored spacing. The neutral ramp, the semantic colors, the borders, and the depth all
come from the recipe.

A palette that publishes its own steps does not generate them. It passes the values in
`overrides`, one list per mode, and the recipe supplies only the depth. The optional
`shadowIntensity` lowers the shadow ladder when the palette draws nearly invisible
shadows.

A palette can declare both `light` and `dark` in `modes`, or only one mode when the author
ships a single mode (such as a dark-only palette). Selecting a single-mode palette locks
the active mode in settings while keeping the reader's stored preference intact. List any
single-mode shipped palette in `lockedModes` inside `apps/web/index.html` so first paint
sets `.dark` or `.light` without a flash.

A palette can also declare optional `syntax` (`code` and `diff` syntax theme names per mode)
and `terminal` (sixteen ANSI colors per mode). When omitted, the shared recipe falls back to
the default syntax themes and generates sixteen contrast-checked ANSI colors from the
palette's ramps.

## 2. Register it

Add the key to `SPECS` in `packages/ui/src/theme/themes/index.ts`. That one line defines
`PaletteName`, so the generator accepts `--theme <name>` and the settings screen offers it.

## 3. Label it

Add `settings.appearance.palette.<name>` to `packages/ui/src/i18n/locales/en-US/common.json`
and to the Chinese copy beside it. The key is typed against `PaletteName`, so a palette
without a label stops the build.

## 4. Regenerate the stylesheet

```sh
vp run theme
vp run theme:check
```

The first writes `packages/ui/src/styles/theme.generated.css`. The second proves that the
file matches the registry. A palette costs about four kilobytes before gzip in that file.

## 5. Test the values

The registry and contract tests pick the name up without an edit. They cover the class
prefix, the first-paint script, and the token mapping. They do not check that the palette
looks like the author meant, because only you hold the published numbers. Add a value test `packages/ui/tests/theme-<name>.test.ts` and assert one token per
section.

## What needs no edit

The first-paint script in `apps/web/index.html` and the settings screen both read the
registry. The exception is the shipping palette: a palette that takes `:root` changes
`SHIPPING_PALETTE`, and the script spells `system` out by hand while
`packages/ui/tests/theme-registry.test.ts` compares the two.

## Where the audit stops

`packages/ui/tests/theme-audit.test.ts` runs every palette through the properties any
palette must hold: ramp order, sRGB, the surface ladder, the reading contrast, and the
shadows. A palette that arrives with its own steps may hold still between two steps, so
only a generated ramp is required to keep moving.

The last section of that file holds the claims only the shipping palette can make: the
brand colour, the tighter hover spacing, the extra popover separation, and the quiet ring.
A new palette is audited by the first part and may tighten or relax the last on its own.
