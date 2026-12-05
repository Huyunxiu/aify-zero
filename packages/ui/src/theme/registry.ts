/**
 * How a palette name reaches the document.
 *
 * The generated stylesheet carries the shipping palette on `:root` and `.dark`, and every
 * other one under `.palette-<name>`. So a chosen palette is a class, and the shipping one
 * is the absence of a class. Keeping the rule here rather than in the provider is what
 * makes it checkable without a DOM.
 */

import type { PaletteName } from "./themes";
import { SHIPPING_PALETTE, THEMES } from "./themes";

/** The prefix every palette class carries, so a stale one can be cleared. */
export const PALETTE_CLASS_PREFIX = "palette-";

/** Every palette the stylesheet carries a block for. */
export const paletteNames = (): readonly PaletteName[] =>
  Object.keys(THEMES) as PaletteName[];

/** Whether a value read from storage or a prop names a palette. */
export const isPaletteName = (value: string | null): value is PaletteName =>
  value !== null && Object.hasOwn(THEMES, value);

/** The class that selects a palette, or null for the one `:root` already holds. */
export const paletteClass = (name: PaletteName): string | null => {
  const label: string = name;
  return label === SHIPPING_PALETTE ? null : `${PALETTE_CLASS_PREFIX}${label}`;
};
