import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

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

const html = readFileSync(
  new URL("../../../apps/web/index.html", import.meta.url),
  "utf-8"
);

function runFirstPaint(
  stored: Record<string, string>,
  desktopPlatform?: string
) {
  const attributes = new Map<string, string>();
  const styles = new Map<string, string>();
  const root = {
    classList: {
      add: () => undefined,
      remove: () => undefined,
    },
    removeAttribute: (name: string) => {
      attributes.delete(name);
    },
    setAttribute: (name: string, value: string) => {
      attributes.set(name, value);
    },
    style: {
      setProperty: (name: string, value: string) => {
        styles.set(name, value);
      },
    },
  };
  const script = /<script>([\s\S]*?)<\/script>/u.exec(html)?.[1] ?? "";
  runInNewContext(script, {
    document: { documentElement: root },
    localStorage: {
      getItem: (key: string) => stored[key] ?? null,
    },
    window: {
      aifyDesktop: desktopPlatform ? { platform: desktopPlatform } : undefined,
      matchMedia: () => ({ matches: false }),
    },
  });
  return { attributes, styles };
}

describe("the first-paint script", () => {
  test("reads the same storage keys the providers write", () => {
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.THEME}")`
    );
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.UI_THEME}")`
    );
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.TRANSPARENCY}")`
    );
    expect(html).toContain(
      `localStorage.getItem("${LOCAL_STORAGE_KEYS.TRANSPARENCY_LEVEL}")`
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

  test("applies Transparency and its default level before first paint", () => {
    const page = runFirstPaint({ theme: "light", transparency: "true" });
    expect(page.attributes.has("data-transparency")).toBeTruthy();
    expect(page.styles.get("--transparency-level")).toBe("0.6");
    expect(page.attributes.has("data-native-glass")).toBeFalsy();
  });

  test("uses a stored level and marks native glass only on macOS desktop", () => {
    const mac = runFirstPaint(
      { theme: "light", transparency: "true", "transparency-level": "75" },
      "darwin"
    );
    expect(mac.styles.get("--transparency-level")).toBe("0.75");
    expect(mac.attributes.has("data-native-glass")).toBeTruthy();
    const windows = runFirstPaint(
      { theme: "light", transparency: "true" },
      "win32"
    );
    expect(windows.attributes.has("data-native-glass")).toBeFalsy();
  });

  test("ignores a stored level outside the slider range", () => {
    const page = runFirstPaint({
      theme: "light",
      transparency: "true",
      "transparency-level": "125",
    });
    expect(page.styles.get("--transparency-level")).toBe("0.6");
  });

  test("leaves the root opaque when Transparency is off", () => {
    const page = runFirstPaint({
      theme: "light",
      transparency: "false",
      "transparency-level": "75",
    });
    expect(page.attributes.has("data-transparency")).toBeFalsy();
    expect(page.styles.has("--transparency-level")).toBeFalsy();
  });
});
