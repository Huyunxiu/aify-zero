import { describe, expect, test } from "vitest";

import { codeViewOptions } from "../src/blocks/session-panel/code-preview";
import { loadHighlighter } from "../src/lib/highlighter";
import { paletteSyntaxThemes } from "../src/theme";

describe("syntax theme linkage", () => {
  test("passes matching diff syntax theme and transparent background for each palette", () => {
    const system = codeViewOptions({ isDark: true, palette: "system" });
    const catppuccin = codeViewOptions({
      isDark: false,
      layout: "split",
      palette: "catppuccin",
    });
    const dracula = codeViewOptions({ isDark: true, palette: "dracula" });

    expect(system.theme).toStrictEqual({
      dark: "pierre-dark",
      light: "pierre-light",
    });
    expect(catppuccin.theme).toStrictEqual({
      dark: "catppuccin-mocha",
      light: "catppuccin-latte",
    });
    expect(dracula.theme).toStrictEqual({ dark: "dracula", light: "dracula" });
    expect(dracula.unsafeCSS).toContain("--diffs-bg: transparent");
  });

  test("lazily loads Catppuccin and Dracula syntax themes in Shiki highlighter", async () => {
    const catppuccin = paletteSyntaxThemes("catppuccin");
    const catHighlight = await loadHighlighter("typescript", {
      dark: catppuccin.dark.code,
      light: catppuccin.light.code,
    });
    const dracula = paletteSyntaxThemes("dracula");
    const draculaHighlight = await loadHighlighter("typescript", {
      dark: dracula.dark.code,
      light: dracula.light.code,
    });

    const catResult = catHighlight?.highlight("const answer = 42;");
    const draculaResult = draculaHighlight?.highlight("const answer = 42;");

    expect(catResult?.lines[0]).toBeDefined();
    expect(draculaResult?.lines[0]).toBeDefined();
  });
});
