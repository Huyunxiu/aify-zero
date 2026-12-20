import { describe, expect, test } from "vitest";

import { findProblems, readManifest } from "./doc-pairs.js";

const problemsFor = (
  files: string[],
  manifest: string[] = [],
  changed: string[] = []
) => findProblems({ files, manifest, changed });

describe(findProblems, () => {
  test("a document without a copy is a problem", () => {
    expect(problemsFor(["docs/plan.md"])).toStrictEqual([
      { file: "docs/plan.md", reason: "missing copy" },
    ]);
  });

  test("a document with a copy passes", () => {
    expect(problemsFor(["docs/plan.md", "docs/plan.zh.md"])).toStrictEqual([]);
  });

  test("a copy without its document is a problem", () => {
    expect(problemsFor(["docs/plan.zh.md"])).toStrictEqual([
      { file: "docs/plan.zh.md", reason: "copy without a document" },
    ]);
  });

  test("a document in the manifest may stay without a copy", () => {
    expect(problemsFor(["docs/plan.md"], ["docs/plan.md"])).toStrictEqual([]);
  });

  test("a manifest entry that has a copy must be deleted", () => {
    expect(
      problemsFor(["docs/plan.md", "docs/plan.zh.md"], ["docs/plan.md"])
    ).toStrictEqual([
      {
        file: "docs/plan.md",
        reason: "has a copy; delete the manifest entry",
      },
    ]);
  });

  test("a manifest entry without a document is a problem", () => {
    expect(problemsFor([], ["docs/gone.md"])).toStrictEqual([
      { file: "docs/gone.md", reason: "manifest entry has no document" },
    ]);
  });

  test("a manifest entry that is a copy is a problem", () => {
    expect(problemsFor(["docs/plan.zh.md"], ["docs/plan.zh.md"])).toStrictEqual(
      [
        { file: "docs/plan.zh.md", reason: "copy without a document" },
        { file: "docs/plan.zh.md", reason: "manifest entry is a copy" },
      ]
    );
  });

  test("installed skills and the link to AGENTS.md are outside the rule", () => {
    expect(
      problemsFor([".agents/skills/hono/SKILL.md", "CLAUDE.md"])
    ).toStrictEqual([]);
  });

  test("a changed document still in the manifest is a problem until translated", () => {
    expect(
      problemsFor(["docs/plan.md"], ["docs/plan.md"], ["docs/plan.md"])
    ).toStrictEqual([
      {
        file: "docs/plan.md",
        reason:
          "manifest document changed; translate it and delete the manifest entry",
      },
    ]);
  });

  test("a changed document with its copy is reported through the manifest rule", () => {
    expect(
      problemsFor(
        ["docs/plan.md", "docs/plan.zh.md"],
        ["docs/plan.md"],
        ["docs/plan.md"]
      )
    ).toStrictEqual([
      {
        file: "docs/plan.md",
        reason: "has a copy; delete the manifest entry",
      },
    ]);
  });

  test("a changed document outside the manifest passes", () => {
    expect(
      problemsFor(["docs/plan.md", "docs/plan.zh.md"], [], ["docs/plan.md"])
    ).toStrictEqual([]);
  });
});

describe(readManifest, () => {
  test("reads the documents list", () => {
    expect(readManifest('{"documents":["docs/plan.md"]}')).toStrictEqual([
      "docs/plan.md",
    ]);
  });

  test("rejects a list that holds something else", () => {
    expect(() => readManifest('{"documents":[1]}')).toThrow(
      "the manifest needs a documents list of paths"
    );
  });
});
