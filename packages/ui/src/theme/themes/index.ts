/**
 * The palettes the generator can name.
 *
 * Each entry is the ramps a theme draws from; the recipe that turns them into tokens is
 * shared (ADR-0052, ADR-0053). An entry here makes `scripts/generate-theme.ts --theme
 * <name>` write it and the settings screen offer it; the label and the regenerated
 * stylesheet are the rest of the job, in `docs/development/adding-a-palette.md`.
 *
 * The keys are literal on purpose: `PaletteName` is what the provider, the generator and
 * the translation keys are typed against, so a name cannot be invented anywhere else.
 */

import type { Mode, SyntaxThemeSpec, ThemeSpec } from "../palette";
import { supportedModesOf } from "../palette";
import { catppuccinTheme } from "./catppuccin";
import { draculaTheme } from "./dracula";
import { systemTheme } from "./system";

const SPECS = {
  system: systemTheme,
  catppuccin: catppuccinTheme,
  dracula: draculaTheme,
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
export const SHIPPING_PALETTE: PaletteName = "system";

/** Default syntax themes shared by built-in `system` and runtime `custom`. */
export const DEFAULT_SYNTAX_THEMES: Readonly<Record<Mode, SyntaxThemeSpec>> = {
  light: { code: "github-light", diff: "pierre-light" },
  dark: { code: "github-dark", diff: "pierre-dark" },
};

/** Supported modes for a shipped palette. */
export const paletteModes = (name: PaletteName): readonly Mode[] =>
  supportedModesOf(THEMES[name]);

/**
 * The sole mode when a palette choice locks the interface to one mode, or null when
 * both modes remain selectable. Runtime `custom` follows its background color instead.
 */
export const lockedPaletteMode = (
  choice: PaletteName | "custom"
): Mode | null => {
  if (choice === "custom") {
    return null;
  }
  const modes = paletteModes(choice);
  return modes.length === 1 ? (modes[0] ?? null) : null;
};

/** Code and diff syntax theme names for a built-in palette or runtime custom. */
export const paletteSyntaxThemes = (
  choice: PaletteName | "custom"
): Readonly<Record<Mode, SyntaxThemeSpec>> => {
  if (choice === "custom") {
    return DEFAULT_SYNTAX_THEMES;
  }
  const spec = THEMES[choice];
  const locked = lockedPaletteMode(choice);
  if (locked !== null) {
    const solo = spec.syntax?.[locked] ?? DEFAULT_SYNTAX_THEMES[locked];
    return { light: solo, dark: solo };
  }
  return {
    light: spec.syntax?.light ?? DEFAULT_SYNTAX_THEMES.light,
    dark: spec.syntax?.dark ?? DEFAULT_SYNTAX_THEMES.dark,
  };
};

export { catppuccinTheme, draculaTheme, systemTheme };
