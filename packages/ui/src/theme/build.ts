/**
 * A theme: every token of both modes, from one spec.
 *
 * This is the whole computation, and it is pure. The build calls it to write the
 * stylesheet; a browser can call it too, which is what lets a palette arrive at runtime
 * without a rebuild.
 */

import type { Mode, Palette, ThemeSpec } from "./palette";
import { buildPalette } from "./palette";
import type { ColorTokens, ShadowTokens } from "./recipe";
import { buildColorTokens, buildShadowTokens } from "./recipe";

export type ModeTheme = {
  colors: ColorTokens;
  shadows: ShadowTokens;
};

export type Theme = {
  spec: ThemeSpec;
  modes: Readonly<Record<Mode, ModeTheme>>;
  palettes: Readonly<Record<Mode, Palette>>;
};

/** Build every token of a theme, for both modes. */
export const buildTheme = (spec: ThemeSpec): Theme => {
  const modes = { light: null, dark: null } as unknown as Record<
    Mode,
    ModeTheme
  >;
  const palettes = { light: null, dark: null } as unknown as Record<
    Mode,
    Palette
  >;

  for (const mode of ["light", "dark"] as const) {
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
    };
  }

  return { spec, modes, palettes };
};
