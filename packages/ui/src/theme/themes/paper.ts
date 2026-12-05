/**
 * Paper: warm botanical tones, from a palette that arrives with its own steps.
 *
 * Unlike `linear`, nothing here is generated from three colours. The author published
 * the surface, the border, the two text weights, the accent and a sixteen-colour
 * terminal palette, so the theme hands those to the ramp and only asks the recipe for
 * the depth. That is the point of splitting the two (ADR-0054): the same steps land on
 * the same tokens, and the result looks like Paper rather than like Linear in green.
 *
 * The published spec carries a light mode only. The dark mode below is derived from it —
 * the same hue, the page and the text swapped — and `derivedModes` says so, so nobody
 * reads it as the author's intent.
 */

import type { Lch } from "../lch";
import { adjustTo, clamp, hexToLch, maxChromaInGamut } from "../lch";
import type { ThemeSpec } from "../palette";
import type { RampStep } from "../ramp";

/** The values the spec publishes. */
const SURFACE = "#FCFBF9";
const FOREGROUND = "#1A1A1A";
const PANEL = "#F5F4F0";
const BORDER = "#E0DFD5";
const SECONDARY = "#8C8A80";
const ACCENT = "#2B5A38";

/**
 * One colour of the terminal palette, placed where the recipe reads it.
 *
 * Step 60 is the step the recipe turns into `--destructive`, `--warning`, `--info`,
 * `--success` and the chart series, so the published colour lands there exactly. The two
 * ends are extrapolated from it, and are pulled back into sRGB rather than clipped,
 * because clipping a channel shifts the hue.
 */
const rampFrom = (base: Lch): [RampStep, Lch][] => {
  const end = (lightness: number, chroma: number): Lch => [
    lightness,
    clamp(chroma, 0, maxChromaInGamut(lightness, base[2])),
    base[2],
    1,
  ];
  return [
    [0, end(97, base[1] * 0.12)],
    [60, base],
    [100, end(10, base[1])],
  ];
};

const rampFromHex = (hex: string): [RampStep, Lch][] => rampFrom(hexToLch(hex));

export const paperTheme: ThemeSpec = {
  name: "paper",

  contrast: 30,

  /** The author published a light mode only; the dark values below are derived. */
  derivedModes: ["dark"],

  /** The published shadow is `0 1px 2px rgba(0,0,0,0.02)`, softer than the reference. */
  shadowIntensity: 0.5,

  accent: hexToLch(ACCENT),

  modes: {
    light: {
      background: hexToLch(SURFACE),
      foreground: hexToLch(FOREGROUND),
      extreme: [100, 0, 0, 1],
    },
    dark: {
      // Derived. Warm, not neutral: the published palette leans yellow-green.
      background: adjustTo(hexToLch(SURFACE), { l: 14, c: 3 }),
      foreground: adjustTo(hexToLch(SURFACE), { l: 93, c: 1 }),
      extreme: [0, 0, 0, 1],
    },
  },

  overrides: {
    light: {
      /**
       * The whole neutral ladder, at the steps the recipe reads.
       *
       * Steps 12 and 14 share a colour on purpose: the published spec uses one value for
       * both the panel and the hover surface, and a plateau keeps that true instead of
       * inventing a difference the author did not draw.
       */
      neutral: [
        [0, [100, 0, 0, 1]],
        [10, hexToLch(SURFACE)],
        [12, hexToLch(PANEL)],
        [14, hexToLch(PANEL)],
        [18, hexToLch(BORDER)],
        [70, hexToLch(SECONDARY)],
        [100, hexToLch(FOREGROUND)],
      ],
      /**
       * The accent keeps its own ramp rather than borrowing the neutral one. The
       * generated placement assumes the two ladders share a shape; a palette that
       * arrives with its own steps does not, and the green would land fourteen L* too
       * light.
       */
      accent: rampFrom(hexToLch(ACCENT)),
      red: rampFromHex("#A33A3A"),
      orange: rampFromHex("#A85A20"),
      amber: rampFromHex("#C88A50"),
      green: rampFromHex("#2B5A38"),
      teal: rampFromHex("#3A7A6A"),
      blue: rampFromHex("#4A7A8A"),
      purple: rampFromHex("#4A3A6A"),
    },
    dark: {
      // Derived, like the dark surface: the same green, lifted to read on a dark page.
      accent: rampFrom(adjustTo(hexToLch(ACCENT), { l: 50, c: 24 })),
    },
  },
};

export default paperTheme;
