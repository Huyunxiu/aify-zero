/* oxlint-disable vitest/max-expects */
import type { ModelMessage } from "ai";
import { describe, expect, test } from "vitest";

import {
  CompactionError,
  compactHistory,
} from "../../src/compaction/compact.js";
import { resolvePolicy } from "../../src/compaction/policy.js";
import type {
  ProjectedHistory,
  SummarizeFn,
} from "../../src/compaction/types.js";

const messages: ModelMessage[] = Array.from({ length: 10 }, (_, index) => ({
  role: index % 2 === 0 ? "user" : "assistant",
  content: "x".repeat(4000),
}));

const history: ProjectedHistory = {
  messages,
  turnAnchors: [],
  stepAnchors: [],
};

const policy = resolvePolicy({ contextWindow: 100_000 });

const summarize =
  (text: string, finishReason = "stop"): SummarizeFn =>
  () =>
    Promise.resolve({ text, finishReason });

describe(compactHistory, () => {
  test("produces a checkpoint and a record", async () => {
    const result = await compactHistory({
      projected: history,
      policy,
      trigger: "manual",
      modelId: "test-model",
      summarize: summarize("A short summary."),
      region: { start: 0, end: 5 },
    });

    expect(result).not.toBeNull();
    if (!result) {
      throw new Error("expected a compaction result");
    }
    expect(result).toMatchObject({
      checkpoint: { role: "user" },
      record: { model: "test-model", summary: "A short summary." },
    });
    expect(result.record.tokensBefore).toBeGreaterThan(0);
    expect(result.record.tokensAfter).toBeLessThan(result.record.tokensBefore);
    expect(JSON.stringify(result.checkpoint.content)).toContain(
      "<compacted-summary>"
    );
  });

  test("carries a loaded skill past the summary", async () => {
    const skill = `<skill_content name="tdd">\n${"step ".repeat(200)}\n</skill_content>`;
    const withSkill: ProjectedHistory = {
      messages: [
        { role: "user", content: "load the skill" },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "load-skill",
              output: { type: "text", value: skill },
            },
          ],
        },
        ...messages.slice(2, 5),
      ],
      turnAnchors: [],
      stepAnchors: [],
    };

    const result = await compactHistory({
      projected: withSkill,
      policy,
      trigger: "manual",
      modelId: "test-model",
      summarize: summarize("A short summary."),
      region: { start: 0, end: 3 },
    });

    if (!result) {
      throw new Error("expected a compaction result");
    }
    expect(result.checkpoint.content).toContain('<skill_content name="tdd">');
  });

  test("says how many skills the checkpoint left out", async () => {
    const skills = Array.from({ length: 5 }, (_, index) => ({
      role: "tool" as const,
      content: [
        {
          type: "tool-result" as const,
          toolCallId: `call-${index}`,
          toolName: "load-skill",
          output: {
            type: "text" as const,
            value: `<skill_content name="s${index}">\n${"step ".repeat(600)}\n</skill_content>`,
          },
        },
      ],
    }));
    const withSkills: ProjectedHistory = {
      messages: [
        { role: "user", content: "x".repeat(20_000) },
        { role: "assistant", content: "Load them." },
        ...skills,
      ],
      turnAnchors: [],
      stepAnchors: [],
    };

    const result = await compactHistory({
      projected: withSkills,
      policy,
      trigger: "manual",
      modelId: "test-model",
      summarize: summarize("A short summary."),
      region: { start: 0, end: withSkills.messages.length },
    });

    if (!result) {
      throw new Error("expected a compaction result");
    }
    expect(result.checkpoint.content).toContain(
      "(1 more skills were loaded earlier"
    );
  });

  test("stores the blocks the checkpoint carries", async () => {
    const skill = `<skill_content name="tdd">\n${"step ".repeat(200)}\n</skill_content>`;
    const withSkill: ProjectedHistory = {
      messages: [
        { role: "user", content: "x".repeat(20_000) },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              toolName: "load-skill",
              output: { type: "text", value: skill },
            },
          ],
        },
      ],
      turnAnchors: [],
      stepAnchors: [],
    };

    const result = await compactHistory({
      projected: withSkill,
      policy,
      trigger: "manual",
      modelId: "test-model",
      summarize: summarize("A short summary."),
      region: { start: 0, end: 2 },
    });

    if (!result) {
      throw new Error("expected a compaction result");
    }
    // The record is what the next projection reads; a block kept only in the
    // returned message does not survive the rebuild.
    expect(result.record.retained?.blocks).toStrictEqual([skill]);
    expect(result.checkpoint.content).toContain(skill);
  });

  test("compacts a history whose skills outweigh it", async () => {
    const heavy = Array.from({ length: 4 }, (_, index) => ({
      role: "tool" as const,
      content: [
        {
          type: "tool-result" as const,
          toolCallId: `heavy-${index}`,
          toolName: "load-skill",
          output: {
            type: "text" as const,
            value: `<skill_content name="h${index}">\n${"step ".repeat(3000)}\n</skill_content>`,
          },
        },
      ],
    }));
    const heavyHistory: ProjectedHistory = {
      messages: [{ role: "user", content: "work" }, ...heavy],
      turnAnchors: [],
      stepAnchors: [],
    };

    const result = await compactHistory({
      projected: heavyHistory,
      policy,
      trigger: "manual",
      modelId: "test-model",
      summarize: summarize("A short summary."),
      region: { start: 0, end: heavyHistory.messages.length },
    });

    if (!result) {
      throw new Error("expected a compaction result");
    }
    // The skills are named as left out, not silently dropped.
    expect(result.checkpoint.content).toContain(
      "4 more skills were loaded earlier"
    );
    expect(result.checkpoint.content).not.toContain(
      '<skill_content name="h0">'
    );
  });

  test("rejects an empty summary", async () => {
    await expect(
      compactHistory({
        projected: history,
        policy,
        trigger: "manual",
        modelId: "test-model",
        summarize: summarize("   "),
        region: { start: 0, end: 5 },
      })
    ).rejects.toBeInstanceOf(CompactionError);
  });

  test("rejects a summary truncated at the token cap", async () => {
    await expect(
      compactHistory({
        projected: history,
        policy,
        trigger: "manual",
        modelId: "test-model",
        summarize: summarize("partial", "length"),
        region: { start: 0, end: 5 },
      })
    ).rejects.toBeInstanceOf(CompactionError);
  });

  test("rejects a summary that is not smaller", async () => {
    await expect(
      compactHistory({
        projected: history,
        policy,
        trigger: "manual",
        modelId: "test-model",
        summarize: summarize("x".repeat(20_000)),
        region: { start: 0, end: 5 },
      })
    ).rejects.toBeInstanceOf(CompactionError);
  });

  test("honours an aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      compactHistory({
        projected: history,
        policy,
        trigger: "manual",
        modelId: "test-model",
        summarize: summarize("summary"),
        region: { start: 0, end: 5 },
        signal: controller.signal,
      })
    ).rejects.toThrow(/abort/i);
  });

  test("returns null for an empty region", async () => {
    const result = await compactHistory({
      projected: history,
      policy,
      trigger: "manual",
      modelId: "test-model",
      summarize: summarize("summary"),
      region: { start: 3, end: 3 },
    });
    expect(result).toBeNull();
  });
});
