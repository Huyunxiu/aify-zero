/**
 * The recipe: how a palette becomes the tokens an interface draws with.
 *
 * The palette owns the colors; the recipe owns the decisions — which step is a border,
 * which step a surface takes, how far a popover lifts, what a shadow does in each mode.
 * Keeping the two apart is what lets a different palette (Ayu, Solarized, a paper
 * theme) inherit this depth language without being re-mapped by hand.
 *
 * Every decision here is a name or a number, never a literal color, so the same recipe
 * holds for any palette.
 */

import type { Lch } from "./lch";
import {
  apcaContrast,
  clamp,
  getTextColor,
  lchToOklch,
  maxChromaInGamut,
} from "./lch";
import type { Mode, Palette, TerminalPalette } from "./palette";
import type { RampStep } from "./ramp";

/** Every color token the stylesheet defines. */
export const COLOR_TOKEN_NAMES = [
  "extreme",
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "border",
  "input",
  "ring",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
  "warning",
  "warning-foreground",
  "info",
  "info-foreground",
  "success",
  "success-foreground",
] as const;

/** A color token name. */
export type ColorTokenName = (typeof COLOR_TOKEN_NAMES)[number];

/** The color tokens of one mode. */
export type ColorTokens = Readonly<Record<ColorTokenName, Lch>>;

/** The shadow names the stylesheet offers. */
export const SHADOW_NAMES = [
  "2xs",
  "xs",
  "sm",
  "md",
  "lg",
  "xl",
  "2xl",
] as const;

/** A shadow name. */
export type ShadowName = (typeof SHADOW_NAMES)[number];

/** The shadows of one mode, already written as CSS values. */
export type ShadowTokens = Readonly<Record<ShadowName, string>>;

/**
 * Which ramp step each surface takes.
 *
 * A dark interface lifts a raised surface with light, because there is no room to go
 * darker than the page. A light one lifts with white, because the page already sits
 * near the top.
 *
 * A card and a popup are separate rungs, not one rung with two names. `--muted` and
 * `--secondary` take step 14 in both modes, so a surface they are drawn on has to sit
 * somewhere else. In dark, the card drops two steps below the controls (step 12) and the
 * popup rises two steps above (step 16), so every pair is apart. Light has one rung for
 * both, because it has no room above white and does not need one.
 */
const SURFACE_STEPS: Readonly<
  Record<
    Mode,
    { sub: RampStep; base: RampStep; raised: RampStep; overlay: RampStep }
  >
> = {
  light: { sub: 12, base: 10, raised: 0, overlay: 0 },
  dark: { sub: 6, base: 10, raised: 12, overlay: 16 },
};

/**
 * Which ramp step each opaque control and line takes.
 *
 * `--accent` is omitted here because it is drawn as a translucent wash over any surface
 * rather than an opaque step.
 */
const CONTROL_STEPS = {
  secondary: 14,
  muted: 14,
  secondaryForeground: 90,
  mutedForeground: 70,
  border: 18,
  selectedSurface: 16,
} as const satisfies Readonly<Record<string, RampStep>>;

/** The step a mode's accent takes for its button and ring. */
const ACCENT_STEP: RampStep = 60;

/** The step each chart series takes, so the six stay distinguishable. */
const CHART_STEPS: Readonly<Record<Mode, RampStep>> = { light: 60, dark: 50 };

/**
 * The step `--warning` takes: a light mode needs the deeper step for APCA 38 on the
 * page, and a dark mode needs the brighter step because the shared lightness ladder
 * leaves step 60 darker than a warning should read.
 */
const WARNING_STEPS: Readonly<Record<Mode, RampStep>> = { light: 60, dark: 70 };

/** The floor APCA sets for body text; a label on a filled control is held to it. */
const ON_COLOR_FLOOR = 38;

/** A ring louder than this would read as a highlight rather than a focus cue. */
const MAX_RING_CHROMA = 0.12;

/** Hue used for focus rings when an accent is too neutral to read clearly. */
const FALLBACK_RING_HUE = 292.26;

/** Opacity of the translucent hover/highlight wash (`--accent`). */
const ACCENT_WASH_ALPHA = 0.06;

/**
 * Express the hover/highlight fill (`--accent`) as a translucent veil over whatever
 * surface sits behind it, so standard shadcn classes (`hover:bg-accent`,
 * `focus:bg-accent`) lift on the page, on a card, and inside a popover without a
 * custom utility.
 */
const accentVeil = (background: Lch): Lch => {
  const isLight = background[0] > 50;
  return [isLight ? 0 : 100, 0, 0, ACCENT_WASH_ALPHA];
};

/**
 * Find the closest lightness to `color` that meets `floor` APCA contrast against
 * `background`, keeping chroma inside sRGB.
 */
const readableOn = (
  color: Lch,
  background: Lch,
  floor = ON_COLOR_FLOOR
): Lch => {
  if (apcaContrast(color, background) >= floor) {
    return color;
  }
  const [startLightness, chroma, hue, alpha] = color;
  const target = background[0] > 50 ? 0 : 100;
  let low = startLightness;
  let high = target;
  let best = target;
  for (let pass = 0; pass < 24; pass += 1) {
    const middle = (low + high) / 2;
    const capped = Math.min(chroma, maxChromaInGamut(middle, hue, chroma));
    if (apcaContrast([middle, capped, hue, alpha], background) >= floor) {
      best = middle;
      high = middle;
    } else {
      low = middle;
    }
  }
  const finalChroma = Math.min(chroma, maxChromaInGamut(best, hue, chroma));
  return [best, finalChroma, hue, alpha];
};

/**
 * Text that reads on a filled control: prefer the theme's own light or dark ink
 * when readable, falling back to pure white or pure black so contrast never drops.
 *
 * Every `*-foreground` is the colour of text *on* its fill, which is what a shadcn
 * component assumes when it pairs `bg-destructive` with `text-destructive-foreground`.
 * Text that belongs on the page uses the plain token — `text-destructive` — and this
 * palette answers that with the fill colour itself.
 */
const onColor = (fill: Lch, palette: Palette, mode: Mode): Lch => {
  const white: Lch = [100, 0, 0, 1];
  const black: Lch = [0, 0, 0, 1];
  const lightInk = mode === "light" ? palette.neutral[0] : palette.neutral[100];
  const darkInk = mode === "dark" ? palette.neutral[10] : palette.neutral[100];
  const preferLight = getTextColor(fill)[0] >= 50;
  const preferredInk = preferLight ? lightInk : darkInk;
  if (apcaContrast(preferredInk, fill) >= ON_COLOR_FLOOR) {
    return preferredInk;
  }
  const preferredFallback = preferLight ? white : black;
  if (apcaContrast(preferredFallback, fill) >= ON_COLOR_FLOOR) {
    return preferredFallback;
  }
  // A mid-tone fill can fail the convention, and a button that cannot be read is
  // worse than one that swaps ink brightness.
  const alternateInk = preferLight ? darkInk : lightInk;
  if (apcaContrast(alternateInk, fill) >= ON_COLOR_FLOOR) {
    return alternateInk;
  }
  return apcaContrast(white, fill) >= apcaContrast(black, fill) ? white : black;
};

/** Pull a color back to a chroma ceiling without moving its lightness or hue. */
const withCappedChroma = (color: Lch, ceiling: number): Lch => {
  if (lchToOklch(color)[1] <= ceiling) {
    return color;
  }
  const [, ceilingChroma] = color;
  let low = 0;
  let high = ceilingChroma;
  for (let pass = 0; pass < 20; pass += 1) {
    const middle = (low + high) / 2;
    if (lchToOklch([color[0], middle, color[2], color[3]])[1] <= ceiling) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return [color[0], low, color[2], color[3]];
};

/**
 * Express a border as a veil over whatever is behind it.
 *
 * This is what makes one border token work on every surface: a popover that lifts off
 * the page keeps the same edge weight, because the border is a fraction of white or
 * black rather than a color computed from the page.
 */
const borderVeil = (border: Lch, background: Lch): Lch => {
  const isLight = background[0] > 50;
  const amount = isLight
    ? ((background[0] - border[0]) / Math.max(background[0], 1)) * 1.09
    : (border[0] - background[0]) / Math.max(100 - background[0], 1);
  return [isLight ? 0 : 100, 0, 0, clamp(amount, 0, 1)];
};

/** Turn a palette into the color tokens of one mode. */
export const buildColorTokens = (palette: Palette, mode: Mode): ColorTokens => {
  const neutral = (step: RampStep): Lch => palette.neutral[step];
  const accent = (step: RampStep): Lch => palette.accent[step];
  const color = (name: keyof typeof palette, step: RampStep): Lch =>
    palette[name][step];

  const surface = SURFACE_STEPS[mode];
  const background = neutral(surface.base);
  const foreground = neutral(100);
  const primary = accent(ACCENT_STEP);
  const border = borderVeil(neutral(CONTROL_STEPS.border), background);
  const ring =
    primary[1] < 20
      ? withCappedChroma(
          [
            primary[0],
            maxChromaInGamut(primary[0], FALLBACK_RING_HUE, 60),
            FALLBACK_RING_HUE,
            primary[3],
          ],
          MAX_RING_CHROMA
        )
      : withCappedChroma(primary, MAX_RING_CHROMA);
  const chartStep = CHART_STEPS[mode];

  const destructive = readableOn(color("red", ACCENT_STEP), background);
  const warning = readableOn(color("amber", WARNING_STEPS[mode]), background);
  const info = readableOn(color("blue", ACCENT_STEP), background);
  const success = readableOn(color("green", ACCENT_STEP), background);

  const primaryForeground = onColor(primary, palette, mode);

  return {
    extreme: neutral(0),
    background,
    foreground,

    card: neutral(surface.raised),
    "card-foreground": neutral(95),
    popover: neutral(surface.overlay),
    "popover-foreground": neutral(95),

    primary,
    "primary-foreground": primaryForeground,

    secondary: neutral(CONTROL_STEPS.secondary),
    "secondary-foreground": neutral(CONTROL_STEPS.secondaryForeground),
    muted: neutral(CONTROL_STEPS.muted),
    "muted-foreground": neutral(CONTROL_STEPS.mutedForeground),
    accent: accentVeil(background),
    "accent-foreground": foreground,

    destructive,
    "destructive-foreground": onColor(destructive, palette, mode),

    border,
    input: border,
    ring,

    "chart-1": accent(chartStep),
    "chart-2": color("teal", chartStep),
    "chart-3": color("orange", chartStep),
    "chart-4": color("purple", chartStep),
    "chart-5": color("green", chartStep),
    "chart-6": color("red", chartStep),

    sidebar: neutral(surface.sub),
    "sidebar-foreground": neutral(95),
    "sidebar-primary": primary,
    "sidebar-primary-foreground": primaryForeground,
    "sidebar-accent": neutral(CONTROL_STEPS.selectedSurface),
    "sidebar-accent-foreground": neutral(95),
    "sidebar-border": border,
    "sidebar-ring": ring,

    warning,
    "warning-foreground": onColor(warning, palette, mode),
    info,
    "info-foreground": onColor(info, palette, mode),
    success,
    "success-foreground": onColor(success, palette, mode),
  };
};

const BRIGHT_BLACK_FLOOR = 25;

const TERMINAL_SLOTS: Readonly<
  Record<
    Mode,
    {
      black: RampStep;
      brightBlack: RampStep;
      brightHue: RampStep;
      brightWhite: RampStep;
      white: RampStep;
    }
  >
> = {
  dark: {
    black: 18,
    brightBlack: 60,
    brightHue: 70,
    brightWhite: 100,
    white: 90,
  },
  light: {
    black: 90,
    brightBlack: 70,
    brightHue: 50,
    brightWhite: 14,
    white: 20,
  },
};

/**
 * Derive sixteen readable ANSI terminal colors (0 through 15) from a palette, or
 * return the palette's authored terminal palette untouched.
 */
export const buildTerminalPalette = (
  palette: Palette,
  mode: Mode,
  override?: TerminalPalette
): TerminalPalette => {
  if (override !== undefined) {
    return override;
  }
  const { 10: background } = palette.neutral;
  const slot = TERMINAL_SLOTS[mode];
  return [
    palette.neutral[slot.black],
    readableOn(palette.red[60], background),
    readableOn(palette.green[60], background),
    readableOn(palette.amber[60], background),
    readableOn(palette.blue[60], background),
    readableOn(palette.purple[60], background),
    readableOn(palette.teal[60], background),
    palette.neutral[slot.white],
    readableOn(
      palette.neutral[slot.brightBlack],
      background,
      BRIGHT_BLACK_FLOOR
    ),
    readableOn(palette.red[slot.brightHue], background),
    readableOn(palette.green[slot.brightHue], background),
    readableOn(palette.amber[slot.brightHue], background),
    readableOn(palette.blue[slot.brightHue], background),
    readableOn(palette.purple[slot.brightHue], background),
    readableOn(palette.teal[slot.brightHue], background),
    palette.neutral[slot.brightWhite],
  ];
};

/** One layer of a stacked shadow. */
type ShadowLayer = {
  x: number;
  y: number;
  blur: number;
  spread: number;
  alpha: number;
};

/**
 * The two shadow geometries.
 *
 * A light interface needs a far, very faint shadow: on a bright page a tight dark one
 * reads as dirt. A dark interface needs the opposite — a short offset at high opacity,
 * because a faint shadow on a dark page is invisible.
 */
const SHADOW_LAYERS: Readonly<Record<Mode, readonly ShadowLayer[]>> = {
  light: [
    { x: 0, y: 1, blur: 1, spread: -0.5, alpha: 0.04 },
    { x: 0, y: 3, blur: 3, spread: -1.5, alpha: 0.06 },
    { x: 0, y: 6, blur: 6, spread: -3, alpha: 0.08 },
    { x: 0, y: 12, blur: 12, spread: -6, alpha: 0.1 },
    { x: 0, y: 24, blur: 24, spread: -12, alpha: 0.12 },
    { x: 0, y: 48, blur: 48, spread: -24, alpha: 0.14 },
  ],
  dark: [
    { x: 0, y: 0.5, blur: 1, spread: 0, alpha: 0.3 },
    { x: 0, y: 1, blur: 2, spread: 0, alpha: 0.34 },
    { x: 0, y: 2, blur: 4, spread: -1, alpha: 0.38 },
    { x: 0, y: 4, blur: 8, spread: -2, alpha: 0.42 },
    { x: 0, y: 8, blur: 16, spread: -4, alpha: 0.46 },
    { x: 0, y: 16, blur: 32, spread: -8, alpha: 0.5 },
  ],
};

/** The opacity of the one-pixel rim that every shadow carries. */
const RING_ALPHA: Readonly<Record<Mode, number>> = { light: 0.06, dark: 0.08 };

/**
 * Shadow opacity rises with contrast.
 *
 * It is the one part of the scale that must answer a setting: a reader who asks for
 * more contrast is asking for more separation, and a shadow that does not move is a
 * shadow that disappears for them.
 */
const shadowFactor = (mode: Mode, contrast: number): number =>
  Math.max(1, 1 + Math.max(contrast - 30, 0) / (mode === "light" ? 50 : 10));

const shadowColor = (mode: Mode): string =>
  mode === "light" ? "oklch(0 0 0" : "oklch(1 0 0";

const layerToCss = ({ x, y, blur, spread, alpha }: ShadowLayer): string =>
  `${x}px ${y}px ${blur}px ${spread}px rgba(0 0 0 / ${alpha})`;

/** Turn a palette and a mode into the seven shadow tokens. */
export const buildShadowTokens = (
  _palette: Palette,
  mode: Mode,
  contrast: number,
  intensity = 1
): ShadowTokens => {
  const factor = shadowFactor(mode, contrast) * intensity;
  const layers = SHADOW_LAYERS[mode];
  const ring = `${shadowColor(mode)} / ${clamp(RING_ALPHA[mode] * factor, 0, 1)})`;
  const stack: string[] = [`0 0 0 1px ${ring}`];
  const shadows: Partial<Record<ShadowName, string>> = {};

  for (const [index, name] of SHADOW_NAMES.entries()) {
    const layer = layers[Math.min(index - 1, layers.length - 1)];
    if (index > 0 && layer) {
      stack.push(
        layerToCss({ ...layer, alpha: clamp(layer.alpha * factor, 0, 1) })
      );
    }
    shadows[name] = stack.join(", ");
  }

  return shadows as Record<ShadowName, string>;
};

/** The opacity a shadow carries, for the tests that check the contrast response. */
export const shadowOpacity = (mode: Mode, contrast: number): number =>
  clamp(
    (SHADOW_LAYERS[mode][0]?.alpha ?? 0) * shadowFactor(mode, contrast),
    0,
    1
  );

export { layerToCss };
