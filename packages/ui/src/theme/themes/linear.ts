/**
 * The theme the interface ships with.
 *
 * The numbers are the ones the stylesheet already used, written the way the pipeline
 * reads them: a background, a foreground, an accent, and a contrast. Nothing here is a
 * decision about buttons or borders — those live in the recipe.
 */

import { parseOklch } from "../lch";
import type { ThemeSpec } from "../palette";

export const linearTheme: ThemeSpec = {
  name: "linear",

  /** 30 is the authored density: every step keeps the spacing it was designed with. */
  contrast: 30,

  /** The product's blue-violet. Its hue holds across both modes. */
  accent: parseOklch("oklch(0.488 0.243 264.376)"),

  modes: {
    light: {
      background: parseOklch("oklch(0.9823 0.0013 282.73)"),
      foreground: parseOklch("oklch(0.2223 0 0)"),
      extreme: [100, 0, 0, 1],
    },
    dark: {
      background: parseOklch("oklch(0.2438 0.0059 271.17)"),
      foreground: [100, 0, 0, 1],
      extreme: [0, 0, 0, 1],
    },
  },
};

export default linearTheme;
