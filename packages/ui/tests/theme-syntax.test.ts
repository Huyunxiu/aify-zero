import { describe, expect, test } from "vitest";

import { codeViewOptions } from "../src/blocks/session-panel/code-preview";
import { loadHighlighter } from "../src/lib/highlighter";
import { themeSyntaxThemes } from "../src/theme";

describe("syntax theme linkage", () => {
  test("passes matching diff syntax theme and transparent background for each theme", () => {
    const system = codeViewOptions({ isDark: true, themeId: "system" });
    const frost = codeViewOptions({
      isDark: false,
      layout: "split",
      themeId: "frost",
    });
    const slate = codeViewOptions({
      isDark: true,
      themeId: "slate",
    });

    expect(system.theme).toStrictEqual({
      dark: "pierre-dark",
      light: "pierre-light",
    });
    expect(frost.theme).toStrictEqual({
      dark: "pierre-light",
      light: "pierre-light",
    });
    expect(slate.theme).toStrictEqual({
      dark: "pierre-dark",
      light: "pierre-dark",
    });
    expect(slate.unsafeCSS).toContain("--diffs-bg: transparent");
  });

  test("highlights code using the theme's syntax mapping", async () => {
    const syntax = themeSyntaxThemes("cinder");
    const highlighter = await loadHighlighter("typescript", {
      dark: syntax.dark.code,
      light: syntax.light.code,
    });

    const result = highlighter?.highlight("const answer = 42;");
    expect(result?.lines[0]).toBeDefined();
  });
});
