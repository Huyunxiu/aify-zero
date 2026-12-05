/**
 * A theme: every token of both modes, from one spec.
 *
 * This is the whole computation, and it is pure. The build calls it to write the
 * stylesheet; a browser can call it too, which is what lets a palette arrive at runtime
 * without a rebuild.
 */

import type { Mode, Palette, TerminalPalette, ThemeSpec } from "./palette";
import { buildPalette, supportedModesOf } from "./palette";
import type { ColorTokens, ShadowTokens } from "./recipe";
import {
  buildColorTokens,
  buildShadowTokens,
  buildTerminalPalette,
} from "./recipe";

export type ModeTheme = {
  colors: ColorTokens;
  shadows: ShadowTokens;
  terminal: TerminalPalette;
};

export type Theme = {
  spec: ThemeSpec;
  modes: Partial<Readonly<Record<Mode, ModeTheme>>>;
  palettes: Partial<Readonly<Record<Mode, Palette>>>;
};

/** Read one mode's built theme and palette, throwing if that mode is unsupported. */
export const modeThemeOf = (
  theme: Theme,
  mode: Mode
): { readonly modeTheme: ModeTheme; readonly palette: Palette } => {
  const modeTheme = theme.modes[mode];
  const palette = theme.palettes[mode];
  if (modeTheme === undefined || palette === undefined) {
    throw new Error(`${theme.spec.name} does not support ${mode} mode`);
  }
  return { modeTheme, palette };
};

/** Build every token of a theme, for each mode the spec declares. */
export const buildTheme = (spec: ThemeSpec): Theme => {
  const modes: Partial<Record<Mode, ModeTheme>> = {};
  const palettes: Partial<Record<Mode, Palette>> = {};

  for (const mode of supportedModesOf(spec)) {
    const palette = buildPalette(spec, mode);
    palettes[mode] = palette;
    modes[mode] = {
      colors: buildColorTokens(palette, mode),
      shadows: buildShadowTokens(
        palette,
        mode,
        spec.contrast,
        spec.shadowIntensity ?? 1
      ),
      terminal: buildTerminalPalette(palette, mode, spec.terminal?.[mode]),
    };
  }

  return { spec, modes, palettes };
};
