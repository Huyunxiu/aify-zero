/**
 * The theme pipeline.
 *
 * `linearTheme` is the spec the interface ships with. `buildTheme` turns it into one
 * palette and one set of tokens per mode. The stylesheet is generated from that output
 * by `scripts/generate-theme.ts`; nothing at runtime recomputes a color.
 */

import { lchToCss } from "./lch";
import type { Mode, Palette, ThemeSpec } from "./palette";
import { buildPalette } from "./palette";
import { RAMP_STEPS } from "./ramp";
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

/** One ramp step as the stylesheet writes it. */
export const stepToCss = (
  palette: Palette,
  name: keyof Palette,
  step: number
) => lchToCss(palette[name][step as keyof typeof palette.neutral]);

export { RAMP_STEPS };
export type { ColorTokenName, ShadowName } from "./recipe";
export { COLOR_TOKEN_NAMES, SHADOW_NAMES } from "./recipe";
export type { Mode, Palette, ThemeSpec, SemanticName } from "./palette";
export { SEMANTIC_NAMES, SEMANTIC_COLORS, buildPalette } from "./palette";
export type { Ramp, RampStep } from "./ramp";
export { RAMP_STEPS as RAMPS } from "./ramp";
export type { ColorTokens, ShadowTokens } from "./recipe";
export {
  apcaContrast,
  getTextColor,
  hexToLch,
  lchToCss,
  lchToHex,
  lchToOklch,
  oklchToLch,
  parseColor,
  parseOklch,
} from "./lch";
export { linearTheme, paperTheme, THEMES } from "./themes";
