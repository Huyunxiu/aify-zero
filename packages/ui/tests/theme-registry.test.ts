import { readFileSync } from "node:fs";

import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import { describe, expect, test } from "vitest";

import {
  isPaletteName,
  PALETTE_CLASS_PREFIX,
  paletteClass,
  paletteNames,
} from "../src/theme/registry";
import { SHIPPING_PALETTE, isDerivedMode } from "../src/theme/themes";

/**
 * A palette reaches the document as a class, and the class is the only thing tying a
 * chosen name to the block the generated stylesheet carries. The rule is small enough to
 * get wrong quietly: the shipping theme must take no class at all, because `:root`
 * already holds it, and every other theme must take exactly the class the generator
 * wrote.
 */

describe("a palette name", () => {
  test("names every palette the stylesheet carries a block for", () => {
    expect(paletteNames()).toContain(SHIPPING_PALETTE);
    expect(paletteNames()).toContain("paper");
  });

  test("accepts a name the registry holds and nothing else", () => {
    expect(isPaletteName("paper")).toBeTruthy();
    expect(isPaletteName("nope")).toBeFalsy();
    expect(isPaletteName(null)).toBeFalsy();
  });

  test("gives the shipping palette no class, because :root already holds it", () => {
    expect(paletteClass(SHIPPING_PALETTE)).toBeNull();
    expect(paletteClass("paper")).toBe("palette-paper");
  });

  test("puts every palette class under one prefix, so a stale one can be cleared", () => {
    expect(
      paletteClass("paper")?.startsWith(PALETTE_CLASS_PREFIX)
    ).toBeTruthy();
    expect(PALETTE_CLASS_PREFIX).toBe("palette-");
  });
});

describe("a derived mode", () => {
  // A palette that publishes one mode has the other written for it, and the settings
  // screen has to say so. The declaration lives on the spec, so a second palette that
  // arrives with one mode needs no edit here.
  test("is the mode the palette did not publish", () => {
    expect(isDerivedMode("paper", "dark")).toBeTruthy();
    expect(isDerivedMode("paper", "light")).toBeFalsy();
  });

  test("is no mode at all for a palette that publishes both", () => {
    expect(isDerivedMode("linear", "light")).toBeFalsy();
    expect(isDerivedMode("linear", "dark")).toBeFalsy();
  });
});

describe("the first-paint script", () => {
  // `apps/web/index.html` runs before any bundle, so it cannot import these values. It
  // spells them out instead, and this is the only thing that keeps the copy honest: the
  // keys, the prefix and the shipping name have to match the provider's.
  const html = readFileSync(
    new URL("../../../apps/web/index.html", import.meta.url),
    "utf-8"
  );

  test("reads the same two storage keys the provider writes", () => {
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.THEME}")`
    );
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.PALETTE}")`
    );
  });

  test("uses the same class prefix and the same shipping palette", () => {
    expect(html).toContain(`"${PALETTE_CLASS_PREFIX}" + palette`);
    expect(html).toContain(`palette !== "${SHIPPING_PALETTE}"`);
  });
});
