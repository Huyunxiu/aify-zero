import { describe, expect, test } from "vitest";

import {
  casesBySurface,
  findUncoveredPanelViews,
  findUnmappedE2eCases,
  parsePickableViews,
} from "./e2e-guide-coverage.js";

const e2eGuide = [
  "# End-to-end tests",
  "",
  "### Outbox (`outbox.e2e.ts`)",
  "",
  "A prose mention of `outbox-hidden.e2e.ts` does not map a surface.",
  "",
  "## Cases by surface",
  "",
  "| Surface | Cases |",
  "| ------- | ----- |",
  "| Outbox | `outbox.e2e.ts` |",
  "",
  "## What the cases do",
].join("\n");

describe(casesBySurface, () => {
  test("reads only the surface table body", () => {
    expect(casesBySurface(e2eGuide)).toContain("outbox.e2e.ts");
    expect(casesBySurface(e2eGuide)).not.toContain("A prose mention");
    expect(casesBySurface(e2eGuide)).not.toContain("## What the cases do");
  });
});

describe(findUnmappedE2eCases, () => {
  test("accepts a changed case named in both acceptance entry points", () => {
    expect(
      findUnmappedE2eCases({
        changedPaths: ["e2e/outbox.e2e.ts"],
        e2eGuide,
        featureMap: "| Outbox | `outbox.e2e.ts` |",
      })
    ).toStrictEqual([]);
  });

  test("reports a case missing from the feature map", () => {
    expect(
      findUnmappedE2eCases({
        changedPaths: ["e2e/outbox.e2e.ts"],
        e2eGuide,
        featureMap: "",
      })
    ).toStrictEqual([{ file: "e2e/outbox.e2e.ts" }]);
  });

  test("reports a case missing from the surface table", () => {
    expect(
      findUnmappedE2eCases({
        changedPaths: ["e2e/outbox-hidden.e2e.ts"],
        e2eGuide: "",
        featureMap: "| Outbox | `outbox-hidden.e2e.ts` |",
      })
    ).toStrictEqual([{ file: "e2e/outbox-hidden.e2e.ts" }]);
  });

  test("reports a changed case mentioned only in prose", () => {
    expect(
      findUnmappedE2eCases({
        changedPaths: ["e2e/outbox-hidden.e2e.ts"],
        e2eGuide,
        featureMap: "",
      })
    ).toStrictEqual([{ file: "e2e/outbox-hidden.e2e.ts" }]);
  });

  test("ignores changed paths outside E2E cases", () => {
    expect(
      findUnmappedE2eCases({
        changedPaths: [
          "e2e/harness.ts",
          "docs/testing/e2e.md",
          "packages/ui/src/lib/read-mark.ts",
        ],
        e2eGuide,
        featureMap: "",
      })
    ).toStrictEqual([]);
  });
});

describe(parsePickableViews, () => {
  test("reads the ordered names from the views table", () => {
    const source = [
      "export const PICKABLE_VIEWS = [",
      '  "activity",',
      '  "files",',
      '  "terminal",',
      "] as const satisfies readonly OpenablePanelView[];",
    ].join("\n");

    expect(parsePickableViews(source)).toStrictEqual([
      "activity",
      "files",
      "terminal",
    ]);
  });

  test("returns an empty list when the table shape changed", () => {
    expect(parsePickableViews("export const OTHER = [];")).toStrictEqual([]);
  });
});

describe(findUncoveredPanelViews, () => {
  const mappedGuide = [
    "## Cases by surface",
    "| Files | `files.e2e.ts` |",
    "## What the cases do",
  ].join("\n");
  const mappedFeatures = "| Files | `files.e2e.ts` |";

  test("accepts a pickable view whose case is mapped in both entry points", () => {
    expect(
      findUncoveredPanelViews({
        pickableViews: ["files"],
        e2eGuide: mappedGuide,
        featureMap: mappedFeatures,
        viewCases: { files: ["e2e/files.e2e.ts"] },
        exceptions: {},
      })
    ).toStrictEqual([]);
  });

  test("reports a pickable view with no case and no exception", () => {
    expect(
      findUncoveredPanelViews({
        pickableViews: ["terminal"],
        e2eGuide: mappedGuide,
        featureMap: mappedFeatures,
        viewCases: {},
        exceptions: {},
      })
    ).toStrictEqual([{ kind: "unmapped-view", view: "terminal" }]);
  });

  test("accepts an explicit exception with a reason and rejects a blank one", () => {
    expect(
      findUncoveredPanelViews({
        pickableViews: ["terminal"],
        e2eGuide: mappedGuide,
        featureMap: mappedFeatures,
        viewCases: {},
        exceptions: { terminal: "No browser case yet." },
      })
    ).toStrictEqual([]);

    expect(
      findUncoveredPanelViews({
        pickableViews: ["terminal"],
        e2eGuide: mappedGuide,
        featureMap: mappedFeatures,
        viewCases: {},
        exceptions: { terminal: "   " },
      })
    ).toStrictEqual([{ kind: "unmapped-view", view: "terminal" }]);
  });

  test("reports a view case missing from each acceptance entry point", () => {
    expect(
      findUncoveredPanelViews({
        pickableViews: ["files"],
        e2eGuide: "## Cases by surface\n| Files | |",
        featureMap: "| Files | `files.e2e.ts` |",
        viewCases: { files: ["e2e/files.e2e.ts"] },
        exceptions: {},
      })
    ).toStrictEqual([
      { file: "e2e/files.e2e.ts", kind: "missing-surface", view: "files" },
    ]);

    expect(
      findUncoveredPanelViews({
        pickableViews: ["files"],
        e2eGuide: mappedGuide,
        featureMap: "| Files | |",
        viewCases: { files: ["e2e/files.e2e.ts"] },
        exceptions: {},
      })
    ).toStrictEqual([
      { file: "e2e/files.e2e.ts", kind: "missing-feature", view: "files" },
    ]);
  });
});
