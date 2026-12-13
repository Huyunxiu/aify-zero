/**
 * The theme pipeline.
 *
 * `systemTheme` is the spec the interface ships with. `buildTheme` turns it into one
 * palette and one set of tokens per mode; `renderThemeSheet` turns that into the CSS.
 * `scripts/generate-theme.ts` writes the result to `theme.generated.css`, so the build
 * ships resolved values, not a recipe to run.
 *
 * The same two functions are what a browser would call to apply a palette nobody built:
 * `buildTheme` is pure, and `renderThemeSheet` returns text for `CSSStyleSheet`. That is
 * the seam runtime theming uses -- nothing here recomputes a colour on the way to paint.
 */

import { lchToCss } from "./lch";
import type { Palette } from "./palette";

export { buildTheme, modeThemeOf } from "./build";
export type { ModeTheme, Theme } from "./build";
export { renderModeSheet, renderThemeFile, renderThemeSheet } from "./sheet";
export type { SheetOptions } from "./sheet";
export {
  buildCustomThemeSpec,
  CUSTOM_PALETTE,
  CUSTOM_PALETTE_CLASS,
  CUSTOM_PALETTE_SELECTOR,
  CUSTOM_STYLE_ID,
  customPaletteDefaults,
  customPaletteMode,
  DEFAULT_CUSTOM_PALETTE,
  isHexColor,
  isPaletteChoice,
  normalizeCustomPalette,
  normalizeHex,
  paletteChoiceClass,
  paletteChoiceNames,
  parseCustomPalette,
  renderCustomThemeSheet,
  serializeCustomPalette,
} from "./custom";
export type { CustomPaletteInput, PaletteChoice } from "./custom";

/** One ramp step as the stylesheet writes it. */
export const stepToCss = (
  palette: Palette,
  name: keyof Palette,
  step: number
) => lchToCss(palette[name][step as keyof typeof palette.neutral]);

export { RAMP_STEPS } from "./ramp";
export { ICON_STROKE_WIDTH } from "./icon-stroke";
export type { ColorTokenName, ShadowName } from "./recipe";
export { COLOR_TOKEN_NAMES, SHADOW_NAMES } from "./recipe";
export type { PaletteName } from "./themes";
export type {
  CodeSyntaxTheme,
  DiffSyntaxTheme,
  Mode,
  Palette,
  SemanticName,
  SyntaxThemeSpec,
  TerminalColorIndex,
  TerminalPalette,
  ThemeSpec,
} from "./palette";
export {
  buildPalette,
  SEMANTIC_COLORS,
  SEMANTIC_NAMES,
  supportedModesOf,
  TERMINAL_COLOR_INDICES,
} from "./palette";
export type { Ramp, RampStep } from "./ramp";
export { RAMP_STEPS as RAMPS } from "./ramp";
export type { ColorTokens, ShadowTokens } from "./recipe";
export { buildTerminalPalette } from "./recipe";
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
export {
  catppuccinTheme,
  DEFAULT_SYNTAX_THEMES,
  draculaTheme,
  systemTheme,
  lockedPaletteMode,
  paletteModes,
  paletteSyntaxThemes,
  SHIPPING_PALETTE,
  THEMES,
} from "./themes";
export {
  isPaletteName,
  PALETTE_CLASS_PREFIX,
  paletteClass,
  paletteNames,
} from "./registry";
