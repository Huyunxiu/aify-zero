/**
 * The themes the generator can name.
 *
 * A theme is a palette plus the recipe, so adding one here is all it takes for
 * `scripts/generate-theme.ts --theme <name>` to be able to write it.
 */

import type { ThemeSpec } from "../palette";
import { linearTheme } from "./linear";
import { paperTheme } from "./paper";

export const THEMES: Readonly<Record<string, ThemeSpec>> = {
  linear: linearTheme,
  paper: paperTheme,
};

export { linearTheme, paperTheme };
