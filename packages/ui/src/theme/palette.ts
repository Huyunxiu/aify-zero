/**
 * Palettes: the ramps a theme draws from.
 *
 * A palette answers "what colors exist". It says nothing about which step becomes a
 * border or a button — that is the recipe's job — so two palettes can share one recipe
 * and still look like the same product.
 *
 * Two producers fill it: `system` builds the ramps from a background, a foreground and
 * an accent; a palette that arrives with its own steps goes through `rampThrough`
 * instead. Both hand back the same shape.
 */

import type { Lch } from "./lch";
import type { Ramp, RampStep } from "./ramp";
import {
  RAMP_STEPS,
  buildHueRamp,
  buildNeutralRamp,
  lightnessOf,
  rampThrough,
} from "./ramp";

/** Which mode a palette is built for. */
export type Mode = "light" | "dark";

/** The colors that define one mode. */
export type ModeSurface = {
  /** The page background; step 10. */
  background: Lch;
  /** The text color; step 100. */
  foreground: Lch;
  /** Past the background: pure white in a light mode, pure black in a dark one; step 0. */
  extreme: Lch;
};

/** The colors that every mode can name. */
export const SEMANTIC_NAMES = [
  "red",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "purple",
] as const;

/** A color the interface can name. */
export type SemanticName = (typeof SEMANTIC_NAMES)[number];

/**
 * The hue and peak chroma of each nameable color.
 *
 * Most numbers come from Linear's own palette, so a red means the same red here as it
 * does in the reference system. The system theme's amber is a warm gold, not Linear's
 * olive yellow, so it departs from that source.
 */
export const SEMANTIC_COLORS: Readonly<
  Record<SemanticName, { hue: number; chroma: number }>
> = {
  red: { hue: 29, chroma: 73 },
  orange: { hue: 48, chroma: 80 },
  amber: { hue: 75, chroma: 150 },
  green: { hue: 141.95, chroma: 64.37 },
  teal: { hue: 210, chroma: 45 },
  blue: { hue: 267, chroma: 70 },
  purple: { hue: 288.43, chroma: 59.31 },
};

/** A fully built palette: a neutral ramp, an accent ramp, and one ramp per color. */
export type Palette = Readonly<Record<SemanticName, Ramp>> & {
  neutral: Ramp;
  accent: Ramp;
};

/** ANSI terminal color indices (0 through 15). */
export const TERMINAL_COLOR_INDICES = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
] as const;

/** One ANSI terminal color index. */
export type TerminalColorIndex = (typeof TERMINAL_COLOR_INDICES)[number];

/** Sixteen ANSI colors (0 through 15) supplied to the terminal for one mode. */
export type TerminalPalette = readonly [
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
  Lch,
];

/** Supported syntax theme names for chat and tool code blocks. */
export type CodeSyntaxTheme =
  | "github-light"
  | "github-dark"
  | "catppuccin-latte"
  | "catppuccin-mocha"
  | "dracula";

/** Supported syntax theme names for file and diff views. */
export type DiffSyntaxTheme =
  | "pierre-light"
  | "pierre-dark"
  | "catppuccin-latte"
  | "catppuccin-mocha"
  | "dracula";

/** Code and diff syntax theme names for a palette in one mode. */
export type SyntaxThemeSpec = {
  readonly code: CodeSyntaxTheme;
  readonly diff: DiffSyntaxTheme;
};

/** What a theme file declares. */
export type ThemeSpec = {
  name: string;
  modes: Partial<Readonly<Record<Mode, ModeSurface>>>;
  /** The accent the product was designed around. Its hue never changes per mode. */
  accent: Lch;
  /** 30 leaves the ramps on their authored density. */
  contrast: number;
  /**
   * How heavy the shadow ladder feels. 1 is the reference weight; a palette whose own
   * spec draws a nearly invisible shadow asks for less.
   */
  shadowIntensity?: number;
  /** Optional code and diff syntax themes per mode. */
  syntax?: Partial<Readonly<Record<Mode, SyntaxThemeSpec>>>;
  /** Optional ANSI 16-color terminal palettes per mode. */
  terminal?: Partial<Readonly<Record<Mode, TerminalPalette>>>;
  /**
   * Ramps that arrive as colors rather than as a hue: a palette that was not generated
   * hands over its own steps here.
   */
  overrides?: Partial<
    Record<
      Mode,
      Partial<Record<SemanticName | "neutral" | "accent", [RampStep, Lch][]>>
    >
  >;
};

const MODES_ORDER: readonly Mode[] = ["light", "dark"];

/** The modes a palette spec declares, in canonical light-then-dark order. */
export const supportedModesOf = (spec: ThemeSpec): readonly Mode[] => {
  const modes = MODES_ORDER.filter((mode) => spec.modes[mode] !== undefined);
  if (modes.length === 0) {
    throw new Error(`${spec.name} declares no modes`);
  }
  return modes;
};

/**
 * Build a palette for one mode.
 *
 * The accent shares the neutral ramp's lightness, so the same step number carries the
 * same weight as the surrounding interface — and because a dark mode's steps are
 * lighter in absolute terms, the accent lifts with the mode instead of staying one
 * fixed color.
 */
export const buildPalette = (spec: ThemeSpec, mode: Mode): Palette => {
  const surface = spec.modes[mode];
  if (surface === undefined) {
    throw new Error(`${spec.name} does not support ${mode} mode`);
  }
  const overrides = spec.overrides?.[mode] ?? {};

  const neutral = overrides.neutral
    ? rampThrough(overrides.neutral)
    : buildNeutralRamp({ ...surface, contrast: spec.contrast });

  const lightness = lightnessOf(neutral);

  /**
   * The accent takes the neutral ramp's shape, shifted so that its own step 60 is the
   * accent the product was designed around. The shift is measured once, in the light
   * mode (or the active mode for a single-mode palette), and reused across modes.
   */
  const accentAnchor = spec.modes.light ?? surface;
  const accentOffset =
    spec.accent[0] -
    lightnessOf(
      buildNeutralRamp({ ...accentAnchor, contrast: spec.contrast })
    )[60];
  const accentLightness = Object.fromEntries(
    RAMP_STEPS.map((step) => [step, lightness[step] + accentOffset])
  ) as Record<RampStep, number>;

  const accent = overrides.accent
    ? rampThrough(overrides.accent)
    : buildHueRamp({
        hue: spec.accent[2],
        chroma: spec.accent[1],
        lightness: accentLightness,
        contrast: spec.contrast,
        normalizeAt: 60,
      });

  const colors = Object.fromEntries(
    SEMANTIC_NAMES.map((name) => {
      const override = overrides[name];
      if (override) {
        return [name, rampThrough(override)];
      }
      const { hue, chroma } = SEMANTIC_COLORS[name];
      return [
        name,
        buildHueRamp({
          hue,
          chroma,
          lightness,
          contrast: spec.contrast,
          normalizeAt: 70,
        }),
      ];
    })
  ) as Record<SemanticName, Ramp>;

  return { neutral, accent, ...colors };
};

/** Every step of a palette with its text form, for review and for tests. */
export const paletteSteps = (
  palette: Palette
): Readonly<Record<string, readonly Lch[]>> =>
  Object.fromEntries(
    (["neutral", "accent", ...SEMANTIC_NAMES] as const).map((name) => [
      name,
      RAMP_STEPS.map((step) => palette[name][step]),
    ])
  );
