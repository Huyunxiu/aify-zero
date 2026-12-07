import { describe, expect, test } from "vitest";

import {
  findContentProblems,
  findProblems,
  readManifest,
} from "./doc-pairs.js";

const problemsFor = (files: string[], manifest: string[] = []) =>
  findProblems({ files, manifest });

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
});

describe(findContentProblems, () => {
  test("accepts a Chinese copy with canonical banner and Chinese body", () => {
    const files = new Map([
      ["docs/guide.md", "# Guide\n\nEnglish text."],
      [
        "docs/guide.zh.md",
        "# 指南\n\n> 中文副本。以 `guide.md` 为准。\n\n这是中文内容。",
      ],
    ]);
    expect(findContentProblems({ files, manifest: [] })).toStrictEqual([]);
  });

  test("flags a copy missing its canonical banner or Chinese text", () => {
    const files = new Map([
      ["docs/guide.md", "# Guide\n\nEnglish text."],
      ["docs/guide.zh.md", "# Guide\n\nStill English."],
    ]);
    expect(findContentProblems({ files, manifest: [] })).toStrictEqual([
      {
        file: "docs/guide.zh.md",
        reason: "copy missing canonical source banner",
      },
      { file: "docs/guide.zh.md", reason: "copy has no Chinese text" },
    ]);
  });

  test("flags Chinese prose in an English document outside the manifest", () => {
    const files = new Map([
      ["docs/guide.md", "# Guide\n\n这里混入了中文。"],
      [
        "docs/guide.zh.md",
        "# 指南\n\n> 中文副本。以 `guide.md` 为准。\n\n中文。",
      ],
    ]);
    expect(findContentProblems({ files, manifest: [] })).toStrictEqual([
      {
        file: "docs/guide.md",
        reason: "English document contains Chinese text",
      },
    ]);
  });

  test("flags new duplicate ADR numbers", () => {
    const files = new Map([
      ["docs/adr/0099-first.md", "# First\n\nEnglish."],
      ["docs/adr/0099-second.md", "# Second\n\nEnglish."],
    ]);
    expect(findContentProblems({ files, manifest: [] })).toStrictEqual([
      { file: "docs/adr/0099-first.md", reason: "duplicate ADR number" },
      { file: "docs/adr/0099-second.md", reason: "duplicate ADR number" },
    ]);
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
