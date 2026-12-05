import { readFileSync } from "node:fs";

import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import { describe, expect, test } from "vitest";

import {
  CUSTOM_PALETTE,
  CUSTOM_STYLE_ID,
  isPaletteChoice,
  paletteChoiceClass,
  paletteChoiceNames,
} from "../src/theme/custom";
import {
  isPaletteName,
  PALETTE_CLASS_PREFIX,
  paletteClass,
  paletteNames,
} from "../src/theme/registry";
import {
  lockedPaletteMode,
  paletteModes,
  paletteSyntaxThemes,
  SHIPPING_PALETTE,
  THEMES,
} from "../src/theme/themes";
import type { PaletteName } from "../src/theme/themes";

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
    expect(paletteNames()).not.toContain(CUSTOM_PALETTE);
  });

  test("accepts a name the registry holds and nothing else", () => {
    expect(isPaletteName(SHIPPING_PALETTE)).toBeTruthy();
    expect(isPaletteName("nope")).toBeFalsy();
    expect(isPaletteName(null)).toBeFalsy();
  });

  test("gives the shipping palette no class, because :root already holds it", () => {
    expect(paletteClass(SHIPPING_PALETTE)).toBeNull();
  });

  test("puts every palette class under one prefix, so a stale one can be cleared", () => {
    expect(
      paletteChoiceClass(CUSTOM_PALETTE)?.startsWith(PALETTE_CLASS_PREFIX)
    ).toBeTruthy();
    expect(PALETTE_CLASS_PREFIX).toBe("palette-");
  });

  test("includes runtime custom in selectable choices but not built-in registry", () => {
    expect(paletteNames()).not.toContain(CUSTOM_PALETTE);
    expect(paletteChoiceNames()).toContain(CUSTOM_PALETTE);
    expect(isPaletteChoice(CUSTOM_PALETTE)).toBeTruthy();
    expect(isPaletteChoice(SHIPPING_PALETTE)).toBeTruthy();
    expect(isPaletteChoice("nope")).toBeFalsy();
  });

  test("maps selectable palette choices to their class names", () => {
    expect(paletteChoiceClass(SHIPPING_PALETTE)).toBeNull();
    expect(paletteChoiceClass(CUSTOM_PALETTE)).toBe(
      `${PALETTE_CLASS_PREFIX}${CUSTOM_PALETTE}`
    );
  });
});

describe("palette modes and syntax mapping", () => {
  test("reports supported modes and locked mode accurately", () => {
    expect(paletteModes("system")).toStrictEqual(["light", "dark"]);
    expect(paletteModes("catppuccin")).toStrictEqual(["light", "dark"]);
    expect(paletteModes("dracula")).toStrictEqual(["dark"]);
    expect(lockedPaletteMode("system")).toBeNull();
    expect(lockedPaletteMode("dracula")).toBe("dark");
  });

  test("maps code and diff syntax themes for each palette choice", () => {
    expect(paletteSyntaxThemes("system").dark).toStrictEqual({
      code: "github-dark",
      diff: "pierre-dark",
    });
    expect(paletteSyntaxThemes("custom").light).toStrictEqual({
      code: "github-light",
      diff: "pierre-light",
    });
    expect(paletteSyntaxThemes("catppuccin")).toStrictEqual({
      dark: { code: "catppuccin-mocha", diff: "catppuccin-mocha" },
      light: { code: "catppuccin-latte", diff: "catppuccin-latte" },
    });
    expect(paletteSyntaxThemes("dracula").dark).toStrictEqual({
      code: "dracula",
      diff: "dracula",
    });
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

  test("restores the cached custom palette mode and stylesheet before paint", () => {
    expect(html).toContain(`palette === "${CUSTOM_PALETTE}"`);
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.CUSTOM_PALETTE}")`
    );
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.CUSTOM_PALETTE_CSS}")`
    );
    expect(html).toContain(`"${CUSTOM_STYLE_ID}"`);
  });

  test("locks single-mode palettes before first paint", () => {
    const lockedEntries = (Object.keys(THEMES) as PaletteName[])
      .map((name) => [name, lockedPaletteMode(name)] as const)
      .filter(
        (entry): entry is readonly [PaletteName, "light" | "dark"] =>
          entry[1] !== null
      );
    for (const [name, locked] of lockedEntries) {
      expect(html).toContain(`${name}: "${locked}"`);
    }
  });
});
