import { readFileSync } from "node:fs";

import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import { describe, expect, test } from "vitest";

import {
  DEFAULT_THEME_ID,
  isThemeId,
  lockedThemeMode,
  THEME_ATTR,
  THEMES,
  themeIds,
  themeModes,
  themeSyntaxThemes,
} from "../src/theme";
import type { ThemeId } from "../src/theme";

describe("theme registry", () => {
  test("lists all shipped themes and keeps system as the default", () => {
    expect(themeIds()).toStrictEqual([
      "system",
      "slate",
      "cinder",
      "frost",
      "paper",
    ]);
    expect(DEFAULT_THEME_ID).toBe("system");
    expect(THEME_ATTR).toBe("data-theme");
  });

  test("validates theme identifiers strictly", () => {
    for (const id of themeIds()) {
      expect(isThemeId(id)).toBeTruthy();
    }
    expect(isThemeId("nope")).toBeFalsy();
    expect(isThemeId(null)).toBeFalsy();
  });

  test("reports supported modes accurately", () => {
    expect(themeModes("system")).toStrictEqual(["light", "dark"]);
    expect(themeModes("slate")).toStrictEqual(["dark"]);
    expect(themeModes("cinder")).toStrictEqual(["dark"]);
    expect(themeModes("frost")).toStrictEqual(["light"]);
    expect(themeModes("paper")).toStrictEqual(["light"]);
  });

  test("reports locked mode accurately", () => {
    expect(lockedThemeMode("system")).toBeNull();
    expect(lockedThemeMode("slate")).toBe("dark");
    expect(lockedThemeMode("cinder")).toBe("dark");
    expect(lockedThemeMode("frost")).toBe("light");
    expect(lockedThemeMode("paper")).toBe("light");
  });

  test("resolves syntax themes for dual-mode and single-mode themes", () => {
    expect(themeSyntaxThemes("system")).toStrictEqual({
      light: { code: "github-light", diff: "pierre-light" },
      dark: { code: "github-dark", diff: "pierre-dark" },
    });
    expect(themeSyntaxThemes("slate").dark).toStrictEqual({
      code: "github-dark",
      diff: "pierre-dark",
    });
    expect(themeSyntaxThemes("frost").light).toStrictEqual({
      code: "github-light",
      diff: "pierre-light",
    });
  });
});

describe("the first-paint script", () => {
  const html = readFileSync(
    new URL("../../../apps/web/index.html", import.meta.url),
    "utf-8"
  );

  test("reads the same two storage keys the provider writes", () => {
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.THEME}")`
    );
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.UI_THEME}")`
    );
  });

  test("sets the same data-theme attribute and validates stored theme ids", () => {
    expect(html).toContain(`setAttribute("${THEME_ATTR}", uiTheme)`);
    expect(html).toContain(`removeAttribute("${THEME_ATTR}")`);
    expect(html).toContain("if (validTheme)");
  });

  test("lists every non-default theme and locked mode before first paint", () => {
    const nonDefaultEntries = (Object.keys(THEMES) as ThemeId[])
      .filter((id) => id !== DEFAULT_THEME_ID)
      .map((id) => [id, lockedThemeMode(id)] as const);
    for (const [id, locked] of nonDefaultEntries) {
      const expectedValue = locked === null ? "null" : `"${locked}"`;
      expect(html).toMatch(
        new RegExp(`["']?${id}["']?:\\s*${expectedValue}`, "u")
      );
    }
  });
});
