/**
 * Runtime custom palette builder and parser.
 *
 * Unlike built-in palettes compiled into `theme.generated.css`, a custom palette comes
 * from three user inputs (`background`, `accent`, `contrast`), picks light or dark mode
 * from background lightness (`L* > 50`), and renders a single `:root.palette-custom`
 * CSS block through `renderModeSheet`.
 */

import { clamp, hexToLch, lchToHex } from "./lch";
import type { Mode, ModeSurface, ThemeSpec } from "./palette";
import {
  isPaletteName,
  PALETTE_CLASS_PREFIX,
  paletteClass,
  paletteNames,
} from "./registry";
import { renderModeSheet } from "./sheet";
import type { PaletteName } from "./themes";
import { systemTheme } from "./themes";

/** Palette choice identifier for the runtime custom palette. */
export const CUSTOM_PALETTE = "custom" as const;

/** Any palette option selectable in settings: a built-in palette or `custom`. */
export type PaletteChoice = PaletteName | typeof CUSTOM_PALETTE;

/** ID of the `<style>` element holding the active custom palette CSS. */
export const CUSTOM_STYLE_ID = "aify-custom-palette";

/** Class added to `html` while the custom palette is active. */
export const CUSTOM_PALETTE_CLASS = `${PALETTE_CLASS_PREFIX}${CUSTOM_PALETTE}`;

/** Selector scoped over `:root` so runtime custom rules outrank `:root` and `.dark`. */
export const CUSTOM_PALETTE_SELECTOR = `:root.${CUSTOM_PALETTE_CLASS}`;

/** User inputs for a Linear-style custom palette. */
export type CustomPaletteInput = {
  background: string;
  accent: string;
  contrast: number;
};

const HEX_COLOR_PATTERN = /^#[\da-f]{6}$/i;
const SHORT_HEX_PATTERN = /^#[\da-f]{3}$/i;

/** Whether a string is a complete `#rrggbb` hex color. */
export const isHexColor = (value: string): boolean =>
  HEX_COLOR_PATTERN.test(value.trim());

/** Normalize `#rgb` or `#rrggbb` input to lowercase `#rrggbb`, or return null. */
export const normalizeHex = (value: string): string | null => {
  const trimmed = value.trim();
  if (HEX_COLOR_PATTERN.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (SHORT_HEX_PATTERN.test(trimmed)) {
    const expanded = trimmed
      .slice(1)
      .replace(/./g, (digit) => digit + digit)
      .toLowerCase();
    return `#${expanded}`;
  }
  return null;
};

/** Default custom palette seeded from Linear's presets in the given mode. */
export const customPaletteDefaults = (
  mode: Mode = "dark"
): CustomPaletteInput => {
  const surface = systemTheme.modes[mode];
  if (surface === undefined) {
    throw new Error(`system theme missing ${mode} mode`);
  }
  return {
    background: lchToHex(surface.background),
    accent: lchToHex(systemTheme.accent),
    contrast: systemTheme.contrast,
  };
};

/** Fallback custom palette used when no stored mode or color exists. */
export const DEFAULT_CUSTOM_PALETTE: CustomPaletteInput =
  customPaletteDefaults("dark");

/** Decide light or dark mode from background lightness (`L* > 50` is light). */
export const customPaletteMode = (
  input: Pick<CustomPaletteInput, "background">
): Mode => (hexToLch(input.background)[0] > 50 ? "light" : "dark");

/** Normalize custom inputs with defaults and clamp contrast to `0..100`. */
export const normalizeCustomPalette = (
  input: CustomPaletteInput,
  fallback: CustomPaletteInput = DEFAULT_CUSTOM_PALETTE
): CustomPaletteInput => ({
  background: normalizeHex(input.background) ?? fallback.background,
  accent: normalizeHex(input.accent) ?? fallback.accent,
  contrast: Number.isFinite(input.contrast)
    ? Math.round(clamp(input.contrast, 0, 100))
    : fallback.contrast,
});

/** Build a single-mode `ThemeSpec` from the three custom inputs. */
export const buildCustomThemeSpec = (input: CustomPaletteInput): ThemeSpec => {
  const normalized = normalizeCustomPalette(input);
  const base = hexToLch(normalized.background);
  const accent = hexToLch(normalized.accent);
  const { contrast } = normalized;
  const [lightness, , hue] = base;
  const mode: Mode = lightness > 50 ? "light" : "dark";
  const surface: ModeSurface =
    mode === "light"
      ? {
          background: base,
          foreground: [9.79, 0, hue, 1],
          extreme: [100, 0, 0, 1],
        }
      : {
          background: base,
          foreground: [100, 0, hue, 1],
          extreme: [0, 0, 0, 1],
        };

  return {
    name: CUSTOM_PALETTE,
    accent,
    contrast,
    modes: { [mode]: surface },
  };
};

/** Render the runtime CSS block for a custom palette input. */
export const renderCustomThemeSheet = (input: CustomPaletteInput): string =>
  renderModeSheet(
    buildCustomThemeSpec(input),
    customPaletteMode(normalizeCustomPalette(input)),
    CUSTOM_PALETTE_SELECTOR
  );

/** Serialize a custom palette and its derived mode for local storage. */
export const serializeCustomPalette = (input: CustomPaletteInput): string => {
  const normalized = normalizeCustomPalette(input);
  const mode = customPaletteMode(normalized);
  return JSON.stringify({ ...normalized, mode });
};

/** Parse a stored custom palette payload, returning null if malformed. */
export const parseCustomPalette = (
  raw: string | null
): CustomPaletteInput | null => {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const candidate = parsed as Record<string, unknown>;
    if (
      typeof candidate.background !== "string" ||
      typeof candidate.accent !== "string" ||
      typeof candidate.contrast !== "number" ||
      !Number.isFinite(candidate.contrast)
    ) {
      return null;
    }
    const background = normalizeHex(candidate.background);
    const accent = normalizeHex(candidate.accent);
    if (background === null || accent === null) {
      return null;
    }
    return {
      background,
      accent,
      contrast: Math.round(clamp(candidate.contrast, 0, 100)),
    };
  } catch {
    return null;
  }
};

/** Every selectable palette choice, including runtime `custom`. */
export const paletteChoiceNames = (): readonly PaletteChoice[] => [
  ...paletteNames(),
  CUSTOM_PALETTE,
];

/** Whether a string names a built-in palette or `custom`. */
export const isPaletteChoice = (value: string | null): value is PaletteChoice =>
  value === CUSTOM_PALETTE || isPaletteName(value);

/** Class placed on `html` for a palette choice, or null for the shipping `:root` palette. */
export const paletteChoiceClass = (choice: PaletteChoice): string | null =>
  choice === CUSTOM_PALETTE ? CUSTOM_PALETTE_CLASS : paletteClass(choice);
