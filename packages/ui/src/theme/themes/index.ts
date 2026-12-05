/**
 * The palettes the generator can name.
 *
 * Each entry is the ramps a theme draws from; the recipe that turns them into tokens is
 * shared (ADR-0052). Adding one here is all it takes for
 * `scripts/generate-theme.ts --theme <name>` to write it, and for the settings screen to
 * offer it.
 *
 * The keys are literal on purpose: `PaletteName` is what the provider, the generator and
 * the translation keys are typed against, so a name cannot be invented anywhere else.
 */

import type { ThemeSpec } from "../palette";
import { linearTheme } from "./linear";
import { paperTheme } from "./paper";

const SPECS = {
  linear: linearTheme,
  paper: paperTheme,
} as const satisfies Record<string, ThemeSpec>;

/** The name of a palette the build ships. */
export type PaletteName = keyof typeof SPECS;

export const THEMES: Readonly<Record<PaletteName, ThemeSpec>> = SPECS;

/**
 * The palette the generated stylesheet puts on `:root`.
 *
 * Every other palette is scoped to `.palette-<name>`, so this one takes no class at all.
 * The generator and the provider both read it from here rather than spelling it twice.
 */
export const SHIPPING_PALETTE: PaletteName = "linear";

export { linearTheme, paperTheme };
