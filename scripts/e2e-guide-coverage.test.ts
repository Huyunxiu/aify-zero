import { describe, expect, test } from "vitest";

import { casesBySurface, findUnmappedE2eCases } from "./e2e-guide-coverage.js";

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
