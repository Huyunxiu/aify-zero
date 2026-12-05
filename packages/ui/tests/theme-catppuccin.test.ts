import { describe, expect, test } from "vitest";

import {
  buildTheme,
  catppuccinTheme,
  lchToHex,
  modeThemeOf,
  paletteSyntaxThemes,
  supportedModesOf,
} from "../src/theme/index";

describe("catppuccin palette", () => {
  const theme = buildTheme(catppuccinTheme);

  test("publishes both Latte (light) and Mocha (dark) modes", () => {
    expect(supportedModesOf(catppuccinTheme)).toStrictEqual(["light", "dark"]);
    expect(theme.modes.light).toBeDefined();
    expect(theme.modes.dark).toBeDefined();
  });

  test("matches official Latte surfaces and Mauve accent", () => {
    const { modeTheme: light } = modeThemeOf(theme, "light");
    expect(lchToHex(light.colors.background)).toBe("#eff1f5");
    expect(lchToHex(light.colors.sidebar)).toBe("#e6e9ef");
    expect(lchToHex(light.colors.foreground)).toBe("#4c4f69");
    expect(lchToHex(light.colors.primary)).toBe("#8839ef");
    expect(lchToHex(light.colors["primary-foreground"])).toBe("#ffffff");
  });

  test("matches official Mocha surfaces, Mauve accent, and dark base button ink", () => {
    const { modeTheme: dark } = modeThemeOf(theme, "dark");
    expect(lchToHex(dark.colors.background)).toBe("#1e1e2e");
    expect(lchToHex(dark.colors.sidebar)).toBe("#181825");
    expect(lchToHex(dark.colors.foreground)).toBe("#cdd6f4");
    expect(lchToHex(dark.colors.primary)).toBe("#cba6f7");
    expect(lchToHex(dark.colors["primary-foreground"])).toBe("#1e1e2e");
  });

  test("links Latte and Mocha syntax themes and terminal palettes", () => {
    const { modeTheme: light } = modeThemeOf(theme, "light");
    const { modeTheme: dark } = modeThemeOf(theme, "dark");
    expect(paletteSyntaxThemes("catppuccin")).toStrictEqual({
      dark: { code: "catppuccin-mocha", diff: "catppuccin-mocha" },
      light: { code: "catppuccin-latte", diff: "catppuccin-latte" },
    });
    expect(lchToHex(light.terminal[1])).toBe("#d20f39");
    expect(lchToHex(dark.terminal[4])).toBe("#89b4fa");
    expect(lchToHex(dark.terminal[5])).toBe("#f5c2e7");
  });
});
