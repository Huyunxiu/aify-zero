import { describe, expect, test } from "vitest";

import {
  buildTheme,
  draculaTheme,
  lchToHex,
  lockedPaletteMode,
  modeThemeOf,
  paletteSyntaxThemes,
  supportedModesOf,
} from "../src/theme/index";

describe("dracula palette", () => {
  const theme = buildTheme(draculaTheme);

  test("publishes dark mode only and locks mode to dark", () => {
    expect(supportedModesOf(draculaTheme)).toStrictEqual(["dark"]);
    expect(lockedPaletteMode("dracula")).toBe("dark");
    expect(theme.modes.light).toBeUndefined();
    expect(theme.modes.dark).toBeDefined();
  });

  test("matches official Dracula Classic surface and text colors", () => {
    const { modeTheme: dark } = modeThemeOf(theme, "dark");
    expect(lchToHex(dark.colors.background)).toBe("#282a36");
    expect(lchToHex(dark.colors.sidebar)).toBe("#21222c");
    expect(lchToHex(dark.colors.popover)).toBe("#44475a");
    expect(lchToHex(dark.colors["muted-foreground"])).toBe("#6272a4");
    expect(lchToHex(dark.colors.foreground)).toBe("#f8f8f2");
  });

  test("uses Purple accent with Dracula background ink on filled primary buttons", () => {
    const { modeTheme: dark } = modeThemeOf(theme, "dark");
    expect(lchToHex(dark.colors.primary)).toBe("#bd93f9");
    expect(lchToHex(dark.colors["primary-foreground"])).toBe("#282a36");
    expect(lchToHex(dark.colors.destructive)).toBe("#ff5555");
    expect(lchToHex(dark.colors.success)).toBe("#50fa7b");
  });

  test("links Dracula syntax theme and official 16-color terminal palette", () => {
    const { modeTheme: dark } = modeThemeOf(theme, "dark");
    expect(paletteSyntaxThemes("dracula").dark).toStrictEqual({
      code: "dracula",
      diff: "dracula",
    });
    expect(lchToHex(dark.terminal[0])).toBe("#21222c");
    expect(lchToHex(dark.terminal[1])).toBe("#ff5555");
    expect(lchToHex(dark.terminal[4])).toBe("#bd93f9");
    expect(lchToHex(dark.terminal[5])).toBe("#ff79c6");
  });
});
