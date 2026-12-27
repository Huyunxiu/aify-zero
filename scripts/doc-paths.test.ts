import { describe, expect, test } from "vitest";

import { removedPathsFromNameStatus, scanDocument } from "./doc-paths.js";

const topLevels = new Set(["docs", "packages", "scripts"]);

describe(scanDocument, () => {
  test("reads normalized repository paths on the selected lines", () => {
    const source = [
      "See `packages/agent/src/foo.ts:12-20` and `docs/plan.md`.",
      "Ignore `src/foo.ts`, `*.ts`, `https://example.test/a`, and `/abs/path`.",
      "Later line names `scripts/tool.ts`.",
    ].join("\n");

    expect(scanDocument({ source, lines: [1, 2], topLevels })).toStrictEqual([
      { line: 1, path: "packages/agent/src/foo.ts" },
      { line: 1, path: "docs/plan.md" },
    ]);
  });

  test("keeps the first occurrence of a path and skips rejected paths", () => {
    const source = [
      "`docs/one.md` and `docs/skip.md`",
      "`docs/one.md` and `docs/skip.md`",
    ].join("\n");

    expect(
      scanDocument({
        source,
        lines: [1, 2],
        topLevels,
        accept: (path) => path !== "docs/skip.md",
      })
    ).toStrictEqual([{ line: 1, path: "docs/one.md" }]);
  });

  test("resolves a bare e2e case filename below e2e/", () => {
    const source =
      "See `artifacts-and-deliverables.e2e.ts` and `docs/plan.md`.";
    const withE2e = new Set([...topLevels, "e2e"]);

    expect(
      scanDocument({ source, lines: [1], topLevels: withE2e })
    ).toStrictEqual([
      { line: 1, path: "e2e/artifacts-and-deliverables.e2e.ts" },
      { line: 1, path: "docs/plan.md" },
    ]);
  });

  test("reports an exact extra path without a slash", () => {
    const source = "Old `DESIGN.md` stays.";

    expect(
      scanDocument({
        source,
        lines: [1],
        topLevels,
        extraPaths: new Set(["DESIGN.md"]),
      })
    ).toStrictEqual([{ line: 1, path: "DESIGN.md" }]);
  });
});

describe(removedPathsFromNameStatus, () => {
  test("reads deleted paths and the old path of a rename", () => {
    const output = [
      "D\0packages/agent/src/old.ts\0",
      "R100\0tests/helpers/old.ts\0tests/helpers/new.ts\0",
    ].join("");

    expect(removedPathsFromNameStatus(output)).toStrictEqual([
      "packages/agent/src/old.ts",
      "tests/helpers/old.ts",
    ]);
  });

  test("ignores other statuses and a trailing NUL", () => {
    expect(
      removedPathsFromNameStatus("M\0docs/a.md\0D\0docs/b.md\0")
    ).toStrictEqual(["docs/b.md"]);
  });

  test("reads paths with spaces", () => {
    expect(removedPathsFromNameStatus("D\0docs/a b.md\0")).toStrictEqual([
      "docs/a b.md",
    ]);
  });
});
