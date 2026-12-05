/**
 * Catppuccin palette: Latte (light) and Mocha (dark), anchored on Mauve.
 *
 * Surface ramps follow Catppuccin's official Crust -> Mantle -> Base -> Surface ->
 * Overlay -> Subtext -> Text hierarchy, paired with the official syntax themes and
 * 16-color terminal palettes.
 */

import { hexToLch } from "../lch";
import type { TerminalPalette, ThemeSpec } from "../palette";

const LATTE_TERMINAL: TerminalPalette = [
  hexToLch("#5c5f77"),
  hexToLch("#d20f39"),
  hexToLch("#40a02b"),
  hexToLch("#df8e1d"),
  hexToLch("#1e66f5"),
  hexToLch("#ea76cb"),
  hexToLch("#179299"),
  hexToLch("#acb0be"),
  hexToLch("#6c6f85"),
  hexToLch("#de293e"),
  hexToLch("#49af3d"),
  hexToLch("#eea02d"),
  hexToLch("#456eff"),
  hexToLch("#fe85d8"),
  hexToLch("#2d9fa8"),
  hexToLch("#bcc0cc"),
];

const MOCHA_TERMINAL: TerminalPalette = [
  hexToLch("#45475a"),
  hexToLch("#f38ba8"),
  hexToLch("#a6e3a1"),
  hexToLch("#f9e2af"),
  hexToLch("#89b4fa"),
  hexToLch("#f5c2e7"),
  hexToLch("#94e2d5"),
  hexToLch("#a6adc8"),
  hexToLch("#585b70"),
  hexToLch("#f37799"),
  hexToLch("#89d88b"),
  hexToLch("#ebd391"),
  hexToLch("#74a8fc"),
  hexToLch("#f2aede"),
  hexToLch("#6bd7ca"),
  hexToLch("#bac2de"),
];

export const catppuccinTheme: ThemeSpec = {
  name: "catppuccin",
  contrast: 30,
  accent: hexToLch("#8839ef"),

  modes: {
    light: {
      background: hexToLch("#eff1f5"),
      foreground: hexToLch("#4c4f69"),
      extreme: hexToLch("#ffffff"),
    },
    dark: {
      background: hexToLch("#1e1e2e"),
      foreground: hexToLch("#cdd6f4"),
      extreme: hexToLch("#11111b"),
    },
  },

  overrides: {
    light: {
      neutral: [
        [0, hexToLch("#ffffff")],
        [10, hexToLch("#eff1f5")],
        [12, hexToLch("#e6e9ef")],
        [14, hexToLch("#dce0e8")],
        [16, hexToLch("#ccd0da")],
        [18, hexToLch("#bcc0cc")],
        [20, hexToLch("#acb0be")],
        [50, hexToLch("#9ca0b0")],
        [60, hexToLch("#7c7f93")],
        [70, hexToLch("#6c6f85")],
        [80, hexToLch("#5c5f77")],
        [90, hexToLch("#4c4f69")],
        [100, hexToLch("#4c4f69")],
      ],
      accent: [[60, hexToLch("#8839ef")]],
      red: [[60, hexToLch("#d20f39")]],
      orange: [[60, hexToLch("#fe640b")]],
      amber: [[60, hexToLch("#df8e1d")]],
      green: [[60, hexToLch("#40a02b")]],
      teal: [[60, hexToLch("#179299")]],
      blue: [[60, hexToLch("#1e66f5")]],
      purple: [[60, hexToLch("#8839ef")]],
    },
    dark: {
      neutral: [
        [0, hexToLch("#11111b")],
        [6, hexToLch("#181825")],
        [10, hexToLch("#1e1e2e")],
        [14, hexToLch("#313244")],
        [16, hexToLch("#45475a")],
        [18, hexToLch("#585b70")],
        [30, hexToLch("#6c7086")],
        [50, hexToLch("#7f849c")],
        [60, hexToLch("#9399b2")],
        [70, hexToLch("#a6adc8")],
        [90, hexToLch("#bac2de")],
        [100, hexToLch("#cdd6f4")],
      ],
      accent: [[60, hexToLch("#cba6f7")]],
      red: [[60, hexToLch("#f38ba8")]],
      orange: [[60, hexToLch("#fab387")]],
      amber: [[60, hexToLch("#f9e2af")]],
      green: [[60, hexToLch("#a6e3a1")]],
      teal: [[60, hexToLch("#94e2d5")]],
      blue: [[60, hexToLch("#89b4fa")]],
      purple: [[60, hexToLch("#cba6f7")]],
    },
  },

  syntax: {
    light: { code: "catppuccin-latte", diff: "catppuccin-latte" },
    dark: { code: "catppuccin-mocha", diff: "catppuccin-mocha" },
  },

  terminal: {
    light: LATTE_TERMINAL,
    dark: MOCHA_TERMINAL,
  },
};

export default catppuccinTheme;
