import { describe, expect, test } from "vitest";

import {
  parseRunProgressSnapshot,
  RUN_PROGRESS_PLUGIN_ID,
  RUN_PROGRESS_SIGNAL_KIND,
  runProgressToJSON,
} from "../src/run-progress";

describe("run-progress signal contract", () => {
  test("exports stable plugin id and signal kind constants", () => {
    expect(RUN_PROGRESS_PLUGIN_ID).toBe("builtin.run-progress");
    expect(RUN_PROGRESS_SIGNAL_KIND).toBe("run-progress");
  });

  test("parses a valid active model snapshot", () => {
    const parsed = parseRunProgressSnapshot({
      phase: "active",
      summary: "Running tests",
      completed: 2,
      total: 4,
      source: "model",
      revision: 3,
      updatedAt: 1_700_000_000_000,
      items: [
        { id: "1", label: "Read extension files", status: "done" },
        { id: "2", label: "Update session stream", status: "done" },
        { id: "3", label: "Running tests", status: "in_progress" },
        { id: "4", label: "Verify UI dock", status: "pending" },
      ],
    });

    expect(parsed).toStrictEqual({
      phase: "active",
      summary: "Running tests",
      completed: 2,
      total: 4,
      source: "model",
      revision: 3,
      updatedAt: 1_700_000_000_000,
      items: [
        { id: "1", label: "Read extension files", status: "done" },
        { id: "2", label: "Update session stream", status: "done" },
        { id: "3", label: "Running tests", status: "in_progress" },
        { id: "4", label: "Verify UI dock", status: "pending" },
      ],
    });
  });

  test("parses rule-derived items with optional localization metadata and settled phase", () => {
    const parsed = parseRunProgressSnapshot({
      phase: "settled",
      summary: "Running tests",
      summaryRule: { category: "test", target: "vp test" },
      completed: 2,
      total: 2,
      source: "rules",
      revision: 5,
      updatedAt: 1_700_000_005_000,
      items: [
        {
          id: "explore:runner.ts",
          label: "Inspecting runner.ts",
          status: "done",
          rule: { category: "explore", target: "runner.ts" },
        },
        {
          id: "test:vp test",
          label: "Running tests",
          status: "failed",
          rule: { category: "test" },
        },
      ],
    });

    expect(parsed?.phase).toBe("settled");
    expect(parsed?.summaryRule).toStrictEqual({
      category: "test",
      target: "vp test",
    });
    expect(parsed?.items[0]?.rule).toStrictEqual({
      category: "explore",
      target: "runner.ts",
    });
    expect(parsed?.items[1]?.rule).toStrictEqual({ category: "test" });
    expect(parseRunProgressSnapshot(runProgressToJSON(parsed!))).toStrictEqual(
      parsed
    );
  });

  test("rejects malformed snapshots at the boundary", () => {
    const base = {
      phase: "active",
      summary: "Editing file",
      completed: 1,
      total: 2,
      source: "rules",
      revision: 1,
      updatedAt: 1000,
      items: [
        { id: "1", label: "Inspect file", status: "done" },
        { id: "2", label: "Edit file", status: "in_progress" },
      ],
    };

    const invalidCases: unknown[] = [
      null,
      "active",
      { ...base, phase: "running" },
      { ...base, summary: "   " },
      { ...base, completed: -1 },
      { ...base, completed: 1.5 },
      { ...base, completed: 3, total: 2 },
      { ...base, total: 0, completed: 0, items: [] },
      { ...base, items: [] },
      { ...base, source: "plugin" },
      { ...base, revision: 0 },
      { ...base, revision: 1.5 },
      { ...base, updatedAt: Number.NaN },
      { ...base, items: ["not-an-object"] },
      { ...base, items: [{ id: " ", label: "Inspect", status: "done" }] },
      { ...base, items: [{ id: "1", label: " ", status: "done" }] },
      {
        ...base,
        items: [{ id: "1", label: "Inspect", status: "unknown" }],
      },
      {
        ...base,
        items: [{ id: "1", label: "Inspect", status: "done", rule: "bad" }],
      },
      {
        ...base,
        items: [
          {
            id: "1",
            label: "Inspect",
            status: "done",
            rule: { category: "invalid" },
          },
        ],
      },
      {
        ...base,
        items: [
          {
            id: "1",
            label: "Inspect",
            status: "done",
            rule: { category: "explore", target: "   " },
          },
        ],
      },
      {
        ...base,
        summaryRule: { category: "invalid" },
      },
    ];

    expect(
      invalidCases.map((sample) => parseRunProgressSnapshot(sample))
    ).toStrictEqual(invalidCases.map(() => undefined));
  });
});
