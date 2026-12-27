import { describe, expect, it } from "vitest";

import {
  matchPluginFileViewers,
  pluginFileViewerKey,
  resolveFileViewer,
  selectDefaultFileViewer,
} from "../src/viewer-registry";
import type { PluginFileViewerCandidate } from "../src/viewer-registry";

const SLIDES_VIEWER: PluginFileViewerCandidate = {
  canonicalId: "@aify/slides",
  viewId: "deck",
  title: "Slides Deck",
  extensions: [".slides.md"],
  entry: "./ui/deck.html",
  trust: "plugin",
};

const MD_VIEWER: PluginFileViewerCandidate = {
  canonicalId: "@aify/md-pro",
  viewId: "pro",
  title: "Markdown Pro",
  extensions: [".md"],
  entry: "./ui/md.html",
  trust: "plugin",
};

const SHEET_VIEWER: PluginFileViewerCandidate = {
  canonicalId: "@aify/sheets",
  viewId: "xlsx",
  title: "Sheet Viewer",
  extensions: [".xlsx"],
  mediaTypes: [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ],
  entry: "./ui/sheet.html",
  trust: "untrusted-content",
};

describe("plugin ui.fileViewers matching and default selection", () => {
  it("ranks longer compound extensions ahead of shorter extensions and MIME matches", () => {
    const matches = matchPluginFileViewers({
      path: "deck/q4.slides.md",
      mediaType: "text/markdown",
      viewers: [MD_VIEWER, SLIDES_VIEWER],
    });
    expect(
      matches.map((m) => ({
        key: m.viewerKey,
        ext: m.matchedExtension,
        specificity: m.specificity,
      }))
    ).toStrictEqual([
      {
        key: "@aify/slides:deck",
        ext: ".slides.md",
        specificity: ".slides.md".length,
      },
      {
        key: "@aify/md-pro:pro",
        ext: ".md",
        specificity: ".md".length,
      },
    ]);
  });

  it("matches by mediaType when file extension does not match", () => {
    const matches = matchPluginFileViewers({
      path: "exports/report.bin",
      mediaType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      viewers: [SHEET_VIEWER],
    });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.viewerKey).toBe(pluginFileViewerKey(SHEET_VIEWER));
    expect(matches[0]?.specificity).toBe(0);
  });

  it("defaults to plugin for file-card/code built-ins, keeps built-in for dedicated previews, and honors user preference", () => {
    const sheetBuiltIn = resolveFileViewer({ path: "budget.xlsx" });
    const sheetMatches = matchPluginFileViewers({
      path: "budget.xlsx",
      viewers: [SHEET_VIEWER],
    });
    const mdBuiltIn = resolveFileViewer({ path: "q4.slides.md" });
    const mdMatches = matchPluginFileViewers({
      path: "q4.slides.md",
      viewers: [MD_VIEWER, SLIDES_VIEWER],
    });
    expect({
      sheetBuiltIn: sheetBuiltIn.viewer,
      sheetDefault: selectDefaultFileViewer({
        builtIn: sheetBuiltIn,
        matchingPlugins: sheetMatches,
      }),
      mdBuiltIn: mdBuiltIn.viewer,
      mdDefault: selectDefaultFileViewer({
        builtIn: mdBuiltIn,
        matchingPlugins: mdMatches,
      }),
      mdPreferredPlugin: selectDefaultFileViewer({
        builtIn: mdBuiltIn,
        matchingPlugins: mdMatches,
        preferredKey: "@aify/slides:deck",
      }),
      sheetPreferredBuiltin: selectDefaultFileViewer({
        builtIn: sheetBuiltIn,
        matchingPlugins: sheetMatches,
        preferredKey: "builtin",
      }),
    }).toMatchObject({
      sheetBuiltIn: "file-card",
      sheetDefault: {
        kind: "plugin",
        match: { viewerKey: "@aify/sheets:xlsx" },
      },
      mdBuiltIn: "markdown",
      mdDefault: { kind: "builtin" },
      mdPreferredPlugin: {
        kind: "plugin",
        match: { viewerKey: "@aify/slides:deck" },
      },
      sheetPreferredBuiltin: { kind: "builtin" },
    });
  });
});
