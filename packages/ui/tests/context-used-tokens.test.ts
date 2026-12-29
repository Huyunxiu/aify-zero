import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentCompactionStep,
  AgentCompactionTurn,
  AgentToolSet,
  AgentTurn,
  CompactionRecord,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import type { LanguageModelUsage } from "ai";
import { describe, expect, test } from "vitest";

import { contextUsedTokens } from "../src/blocks/metrics/context-used-tokens";

const usage = (totalTokens: number): LanguageModelUsage => ({
  inputTokenDetails: {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    noCacheTokens: 0,
  },
  inputTokens: 0,
  outputTokenDetails: {
    reasoningTokens: 0,
    textTokens: 0,
  },
  outputTokens: 0,
  totalTokens,
});

const assistantStep = (
  createdAt: number,
  totalTokens?: number
): AgentAssistantStep<AgentToolSet> => ({
  content: [],
  createdAt,
  id: `assistant-step-${createdAt}`,
  request: unrecordedRequestOf("test-model"),
  status: "done",
  type: "assistant",
  ...(totalTokens === undefined ? {} : { usage: usage(totalTokens) }),
});

const assistantTurn = (
  createdAt: number,
  ...steps: AgentAssistantStep<AgentToolSet>[]
): AgentAssistantTurn<AgentToolSet> => ({
  content: steps,
  createdAt,
  id: `assistant-turn-${createdAt}`,
  status: "done",
  type: "assistant",
});

/** A settled turn whose header holds the footprint of its last call. */
const settledTurn = (
  createdAt: number,
  contextTokens: number,
  ...steps: AgentAssistantStep<AgentToolSet>[]
): AgentAssistantTurn<AgentToolSet> => ({
  ...assistantTurn(createdAt, ...steps),
  completedAt: createdAt + 1,
  contextTokens,
});

/** A turn that is still streaming, with the steps that already ended. */
const streamingTurn = (
  createdAt: number,
  ...steps: AgentAssistantStep<AgentToolSet>[]
): AgentAssistantTurn<AgentToolSet> => ({
  ...assistantTurn(createdAt, ...steps),
  status: "streaming",
});

const compactionRecord = (
  createdAt: number,
  tokensAfter: number
): CompactionRecord => ({
  createdAt,
  id: `compaction-record-${createdAt}`,
  model: "test-model",
  shadowedSteps: 0,
  shadowedTokens: 0,
  shadowedTurns: 0,
  summary: "summary",
  tokensAfter,
  tokensBefore: 0,
  trigger: "manual",
  version: 1,
});

const compactionStep = (
  createdAt: number,
  record?: CompactionRecord
): AgentCompactionStep => ({
  content: [
    {
      createdAt,
      id: `compaction-part-${createdAt}`,
      state: "done",
      type: "compaction",
      ...(record === undefined ? {} : { record }),
    },
  ],
  createdAt,
  id: `compaction-step-${createdAt}`,
  request: unrecordedRequestOf("test-model"),
  status: "done",
  type: "compaction",
});

const compactionTurn = (
  createdAt: number,
  record?: CompactionRecord
): AgentCompactionTurn => ({
  content: [compactionStep(createdAt, record)],
  createdAt,
  id: `compaction-turn-${createdAt}`,
  status: "done",
  type: "compaction",
});

const turns = (
  ...entries: AgentTurn<AgentToolSet>[]
): AgentTurn<AgentToolSet>[] => entries;

describe("context used tokens", () => {
  test("a session with no turns has used no tokens", () => {
    expect(contextUsedTokens(turns())).toBe(0);
  });

  test("reads the latest assistant usage", () => {
    expect(
      contextUsedTokens(
        turns(
          assistantTurn(1, assistantStep(1, 100)),
          assistantTurn(2, assistantStep(2, 200))
        )
      )
    ).toBe(200);
  });

  test("ignores a zero-token usage", () => {
    expect(
      contextUsedTokens(
        turns(
          assistantTurn(1, assistantStep(1, 100)),
          assistantTurn(2, assistantStep(2, 0))
        )
      )
    ).toBe(100);
  });

  test("a newer compaction record wins over the last usage", () => {
    expect(
      contextUsedTokens(
        turns(
          assistantTurn(1, assistantStep(1, 100)),
          compactionTurn(2, compactionRecord(2, 60))
        )
      )
    ).toBe(60);
  });

  test("a newer assistant usage wins over the compaction record", () => {
    expect(
      contextUsedTokens(
        turns(
          compactionTurn(1, compactionRecord(1, 60)),
          assistantTurn(2, assistantStep(2, 100))
        )
      )
    ).toBe(100);
  });

  test("a compaction record wins a tie with the usage", () => {
    expect(
      contextUsedTokens(
        turns(
          assistantTurn(2, assistantStep(2, 100)),
          compactionTurn(2, compactionRecord(2, 60))
        )
      )
    ).toBe(60);
  });

  test("a compaction step without a record is ignored", () => {
    expect(
      contextUsedTokens(
        turns(assistantTurn(1, assistantStep(1, 100)), compactionTurn(3))
      )
    ).toBe(100);
  });

  test("reads the record time, not the step time", () => {
    expect(
      contextUsedTokens(
        turns(
          assistantTurn(5, assistantStep(5, 100)),
          compactionTurn(2, compactionRecord(10, 60))
        )
      )
    ).toBe(60);
  });

  test("the latest compaction record wins", () => {
    expect(
      contextUsedTokens(
        turns(
          compactionTurn(1, compactionRecord(1, 60)),
          compactionTurn(2, compactionRecord(2, 40))
        )
      )
    ).toBe(40);
  });

  test("a settled turn's header wins over the step it still holds", () => {
    expect(
      contextUsedTokens(
        turns(
          assistantTurn(1, assistantStep(1, 100)),
          // A hydrated turn holds only its surfaced step, so the header is the
          // authority: the step is not the last call of the turn.
          settledTurn(2, 500, assistantStep(2, 100))
        )
      )
    ).toBe(500);
  });

  test("a tool-only settled turn still reports its header footprint", () => {
    expect(contextUsedTokens(turns(settledTurn(1, 420)))).toBe(420);
  });

  test("a live streaming turn reports its latest completed step", () => {
    expect(
      contextUsedTokens(
        turns(
          settledTurn(1, 300, assistantStep(1, 300)),
          streamingTurn(10, assistantStep(20, 120), assistantStep(30, 150))
        )
      )
    ).toBe(150);
  });

  test("a newer compaction beats a live streaming step", () => {
    expect(
      contextUsedTokens(
        turns(
          streamingTurn(10, assistantStep(20, 120)),
          compactionTurn(50, compactionRecord(50, 80))
        )
      )
    ).toBe(80);
  });

  test("an older compaction does not replace a newer settled turn", () => {
    expect(
      contextUsedTokens(
        turns(
          compactionTurn(1, compactionRecord(1, 80)),
          settledTurn(2, 300, assistantStep(2, 300))
        )
      )
    ).toBe(300);
  });

  test("a turn saved before the header held a footprint reads its step", () => {
    expect(
      contextUsedTokens(
        turns(
          // Legacy: a header with no footprint, and one surfaced step.
          { ...assistantTurn(2, assistantStep(2, 210)), completedAt: 3000 }
        )
      )
    ).toBe(210);
  });
});
