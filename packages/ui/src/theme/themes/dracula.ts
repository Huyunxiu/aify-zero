/**
 * Dracula Classic palette: dark-only specification anchored on Purple (`#bd93f9`).
 *
 * Publishes dark mode only so Dracula keeps its signature `#282a36` foundation, paired
 * with the official Dracula syntax theme and 16-color terminal palette.
 */

import { hexToLch } from "../lch";
import type { TerminalPalette, ThemeSpec } from "../palette";

const DRACULA_TERMINAL: TerminalPalette = [
  hexToLch("#21222c"),
  hexToLch("#ff5555"),
  hexToLch("#50fa7b"),
  hexToLch("#f1fa8c"),
  hexToLch("#bd93f9"),
  hexToLch("#ff79c6"),
  hexToLch("#8be9fd"),
  hexToLch("#f8f8f2"),
  hexToLch("#6272a4"),
  hexToLch("#ff6e6e"),
  hexToLch("#69ff94"),
  hexToLch("#ffffa5"),
  hexToLch("#d6acff"),
  hexToLch("#ff92df"),
  hexToLch("#a4ffff"),
  hexToLch("#ffffff"),
];

export const draculaTheme: ThemeSpec = {
  name: "dracula",
  contrast: 30,
  accent: hexToLch("#bd93f9"),

  modes: {
    dark: {
      background: hexToLch("#282a36"),
      foreground: hexToLch("#f8f8f2"),
      extreme: hexToLch("#191a21"),
    },
  },

  overrides: {
    dark: {
      neutral: [
        [0, hexToLch("#191a21")],
        [6, hexToLch("#21222c")],
        [10, hexToLch("#282a36")],
        [16, hexToLch("#44475a")],
        [70, hexToLch("#6272a4")],
        [100, hexToLch("#f8f8f2")],
      ],
      accent: [[60, hexToLch("#bd93f9")]],
      red: [[60, hexToLch("#ff5555")]],
      orange: [[60, hexToLch("#ffb86c")]],
      amber: [[60, hexToLch("#f1fa8c")]],
      green: [[60, hexToLch("#50fa7b")]],
      teal: [[60, hexToLch("#8be9fd")]],
      blue: [[60, hexToLch("#8be9fd")]],
      purple: [[60, hexToLch("#bd93f9")]],
    },
  },

  syntax: {
    dark: { code: "dracula", diff: "dracula" },
  },

  terminal: {
    dark: DRACULA_TERMINAL,
  },
};

export default draculaTheme;
