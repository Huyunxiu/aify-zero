/**
 * The palettes the generator can name.
 *
 * Each entry is the ramps a theme draws from; the recipe that turns them into tokens is
 * shared (ADR-0054). An entry here makes `scripts/generate-theme.ts --theme <name>` write
 * it and the settings screen offer it; the label and the regenerated stylesheet are the
 * rest of the job, in `docs/development/adding-a-palette.md`.
 *
 * The keys are literal on purpose: `PaletteName` is what the provider, the generator and
 * the translation keys are typed against, so a name cannot be invented anywhere else.
 */

import type { Mode, ThemeSpec } from "../palette";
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

/**
 * Whether a mode's values were derived instead of published.
 *
 * A palette that arrives with one mode has the other written for it here, so nobody
 * reads those values as the author's.
 */
export const isDerivedMode = (name: PaletteName, mode: Mode): boolean =>
  (THEMES[name].derivedModes ?? []).includes(mode);

export { linearTheme, paperTheme };
