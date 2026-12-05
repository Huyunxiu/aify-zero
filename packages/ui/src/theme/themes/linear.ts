/**
 * The theme the interface ships with.
 *
 * The neutral anchors match Linear's built-in Light and Dark presets while `accent`
 * keeps aify-zero's own blue. Nothing here decides buttons or borders — those live in
 * the shared recipe.
 */

import { parseOklch } from "../lch";
import type { ThemeSpec } from "../palette";

export const linearTheme: ThemeSpec = {
  name: "linear",

  /** 30 is the authored density: every step keeps the spacing it was designed with. */
  contrast: 30,

  /** aify-zero's blue. Its hue holds across both modes. */
  accent: parseOklch("oklch(0.488 0.243 264.376)"),

  modes: {
    light: {
      background: [97.94, 0.5, 282, 1],
      foreground: [9.79, 0, 282, 1],
      extreme: [100, 0, 0, 1],
    },
    dark: {
      background: [5.52, 0.4, 272, 1],
      foreground: [100, 0, 272, 1],
      extreme: [0, 0, 0, 1],
    },
  },
};

export default linearTheme;
