import type { LanguageModelUsage, StepResultPerformance } from "ai";
import { describe, expect, test } from "vitest";

import { unrecordedRequestOf } from "../src/session-event.js";
import type { AgentToolSet } from "../src/tool-contracts.js";
import {
  branchMetricsOf,
  completedAssistantSteps,
  emptyBranchMetrics,
  mergeBranchMetrics,
  sessionMetricsOf,
  totalTokensOf,
  turnMetricsOf,
} from "../src/turn-metrics.js";
import type { TurnMetrics } from "../src/turn-metrics.js";
import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentTurn,
} from "../src/types.js";

const usage = (
  inputTokens: number,
  outputTokens: number,
  details: {
    cacheRead?: number;
    cacheWrite?: number;
    noCache?: number;
    reasoning?: number;
    text?: number;
  } = {}
): LanguageModelUsage => ({
  inputTokens,
  inputTokenDetails: {
    noCacheTokens: details.noCache ?? inputTokens,
    cacheReadTokens: details.cacheRead ?? 0,
    cacheWriteTokens: details.cacheWrite ?? 0,
  },
  outputTokens,
  outputTokenDetails: {
    textTokens: details.text ?? outputTokens,
    reasoningTokens: details.reasoning ?? 0,
  },
  totalTokens: inputTokens + outputTokens,
});

const performance = (
  overrides: Partial<StepResultPerformance> = {}
): StepResultPerformance => ({
  effectiveOutputTokensPerSecond: 10,
  outputTokensPerSecond: undefined,
  inputTokensPerSecond: undefined,
  effectiveTotalTokensPerSecond: 10,
  stepTimeMs: 1000,
  responseTimeMs: 800,
  toolExecutionMs: {},
  timeToFirstOutputMs: undefined,
  ...overrides,
});

const assistantStep = (
  id: string,
  createdAt: number,
  overrides: {
    status?: AgentAssistantStep<AgentToolSet>["status"];
    usage?: ReturnType<typeof usage>;
    performance?: StepResultPerformance;
    model?: string;
  } = {}
): AgentAssistantStep<AgentToolSet> =>
  ({
    id,
    type: "assistant",
    createdAt,
    completedAt: createdAt + 1000,
    status: overrides.status ?? "done",
    request: unrecordedRequestOf(overrides.model ?? "test-model"),
    content: [],
    ...(overrides.usage === undefined ? {} : { usage: overrides.usage }),
    ...(overrides.performance === undefined
      ? {}
      : { metadata: { performance: overrides.performance } }),
    ...(overrides.status === "error"
      ? { error: new Error("The model failed.") }
      : {}),
  }) as AgentAssistantStep<AgentToolSet>;

const assistantTurn = (
  id: string,
  createdAt: number,
  steps: AgentAssistantStep<AgentToolSet>[],
  overrides: { completedAt?: number; status?: string } = {}
): AgentAssistantTurn<AgentToolSet> =>
  ({
    id,
    type: "assistant",
    createdAt,
    completedAt: overrides.completedAt ?? createdAt + 2000,
    status: overrides.status ?? "done",
    content: steps,
  }) as AgentAssistantTurn<AgentToolSet>;

const compactionTurn = (createdAt: number, tokensAfter: number): AgentTurn => ({
  id: `c-${createdAt}`,
  type: "compaction",
  createdAt,
  completedAt: createdAt,
  status: "done",
  content: [
    {
      id: `cs-${createdAt}`,
      type: "compaction",
      createdAt,
      completedAt: createdAt,
      status: "done",
      request: unrecordedRequestOf("test-model"),
      content: [
        {
          id: `cp-${createdAt}`,
          type: "compaction",
          state: "done",
          createdAt,
          record: {
            version: 1,
            id: `cr-${createdAt}`,
            trigger: "manual",
            summary: "summary",
            tokensBefore: 100,
            tokensAfter,
            shadowedSteps: 1,
            shadowedTurns: 1,
            shadowedTokens: 100,
            createdAt,
            model: "test-model",
          },
        },
      ],
    },
  ],
});

describe("completed assistant steps", () => {
  test("keeps only assistant steps that ended", () => {
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1),
      assistantStep("s2", 2, { status: "streaming" }),
      assistantStep("s3", 3, { status: "error" }),
      {
        ...assistantStep("title", 4),
        type: "assistant",
        content: [
          { id: "p", type: "session.title", state: "done", createdAt: 4 },
        ],
      } as unknown as AgentAssistantStep<AgentToolSet>,
    ]);

    expect(completedAssistantSteps(turn).map((step) => step.id)).toStrictEqual([
      "s1",
      "title",
    ]);
  });

  test("a compaction turn has no assistant step", () => {
    expect(completedAssistantSteps(compactionTurn(1, 10))).toStrictEqual([]);
  });
});

describe("turn metrics", () => {
  test("sums the usage of every completed step", () => {
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, { usage: usage(10, 5) }),
      assistantStep("s2", 2, { usage: usage(20, 7) }),
    ]);

    expect(turnMetricsOf(turn).usage).toStrictEqual(usage(30, 12));
  });

  test("leaves a failed or streaming step out of the total", () => {
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, { usage: usage(10, 5) }),
      assistantStep("s2", 2, { usage: usage(20, 7), status: "error" }),
      assistantStep("s3", 3, { usage: usage(30, 9), status: "streaming" }),
    ]);

    expect(turnMetricsOf(turn).usage).toStrictEqual(usage(10, 5));
  });

  test("reads the last completed step for the context footprint", () => {
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, { usage: usage(100, 10) }),
      assistantStep("s2", 2, { usage: usage(120, 20) }),
    ]);

    expect(turnMetricsOf(turn).contextTokens).toBe(140);
  });

  test("adds input and output when the provider omits the total", () => {
    const partial = { ...usage(100, 10), totalTokens: undefined };
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, { usage: partial }),
    ]);

    expect(turnMetricsOf(turn).contextTokens).toBe(110);
  });

  test("a newer compaction replaces the context footprint", () => {
    const withCompaction = assistantTurn("a1", 0, [
      assistantStep("s1", 1, { usage: usage(100, 10) }),
      {
        id: "cs",
        type: "compaction",
        createdAt: 2,
        completedAt: 2,
        status: "done",
        request: unrecordedRequestOf("test-model"),
        content: [
          {
            id: "cp",
            type: "compaction",
            state: "done",
            createdAt: 5,
            record: {
              version: 1,
              id: "cr",
              trigger: "pressure",
              summary: "summary",
              tokensBefore: 200,
              tokensAfter: 60,
              shadowedSteps: 1,
              shadowedTurns: 1,
              shadowedTokens: 200,
              createdAt: 5,
              model: "test-model",
            },
          },
        ],
      } as never,
    ]);

    expect(turnMetricsOf(withCompaction).contextTokens).toBe(60);
  });

  test("an older compaction does not replace a newer call", () => {
    const turn = assistantTurn("a1", 0, [
      {
        id: "cs",
        type: "compaction",
        createdAt: 1,
        completedAt: 1,
        status: "done",
        request: unrecordedRequestOf("test-model"),
        content: [
          {
            id: "cp",
            type: "compaction",
            state: "done",
            createdAt: 1,
            record: {
              version: 1,
              id: "cr",
              trigger: "manual",
              summary: "summary",
              tokensBefore: 200,
              tokensAfter: 60,
              shadowedSteps: 1,
              shadowedTurns: 1,
              shadowedTokens: 200,
              createdAt: 1,
              model: "test-model",
            },
          },
        ],
      } as never,
      assistantStep("s1", 2, { usage: usage(100, 10) }),
    ]);

    expect(turnMetricsOf(turn).contextTokens).toBe(110);
  });

  test("weights the output rate by the time each step streamed", () => {
    // Step one streams 100 tokens at 100 tokens a second: 1s.
    // Step two does not stream; its 50 tokens take the model 400ms.
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, {
        usage: usage(10, 100),
        performance: performance({
          outputTokensPerSecond: 100,
          stepTimeMs: 1200,
          responseTimeMs: 1100,
        }),
      }),
      assistantStep("s2", 2, {
        usage: usage(10, 50),
        performance: performance({
          outputTokensPerSecond: undefined,
          stepTimeMs: 500,
          responseTimeMs: 400,
        }),
      }),
    ]);

    const { performance: turnPerformance } = turnMetricsOf(turn);

    expect(turnPerformance?.outputStreamMs).toBeCloseTo(1400);
    expect(turnPerformance?.outputTokensPerSecond).toBeCloseTo(150 / 1.4);
  });

  test("keeps the first step's time to first output", () => {
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, {
        performance: performance({ timeToFirstOutputMs: 320 }),
      }),
      assistantStep("s2", 2, {
        performance: performance({ timeToFirstOutputMs: 90 }),
      }),
    ]);

    expect(turnMetricsOf(turn).performance?.timeToFirstOutputMs).toBe(320);
  });

  test("a first step that did not stream reports no time to first output", () => {
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, {
        performance: performance({ timeToFirstOutputMs: undefined }),
      }),
      assistantStep("s2", 2, {
        performance: performance({ timeToFirstOutputMs: 90 }),
      }),
    ]);

    expect(
      turnMetricsOf(turn).performance?.timeToFirstOutputMs
    ).toBeUndefined();
  });

  test("sums model and tool time and names the model and effort", () => {
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, {
        model: "first-model",
        performance: performance({
          responseTimeMs: 700,
          toolExecutionMs: { call1: 30, call2: 40 },
        }),
      }),
      {
        ...assistantStep("s2", 2, {
          performance: performance({
            responseTimeMs: 800,
            toolExecutionMs: { call3: 50 },
          }),
        }),
        request: {
          ...unrecordedRequestOf("second-model"),
          effort: "high" as const,
        },
      },
    ]);

    const { performance: turnPerformance } = turnMetricsOf(turn);

    expect(turnPerformance).toMatchObject({
      model: "second-model",
      effort: "high",
      modelTimeMs: 1500,
      toolTimeMs: 120,
      stepCount: 2,
      durationMs: 2000,
    });
  });

  test("a turn with no completed step has no performance", () => {
    const turn = assistantTurn("a1", 0, [
      assistantStep("s1", 1, { status: "error" }),
    ]);

    expect(turnMetricsOf(turn).performance).toBeUndefined();
    expect(turnMetricsOf(turn).usage).toBeUndefined();
  });

  test("a compaction turn reports its footprint and nothing else", () => {
    expect(turnMetricsOf(compactionTurn(1, 60))).toStrictEqual({
      contextTokens: 60,
    });
  });
});

describe("total tokens", () => {
  test("a missing usage reports nothing", () => {
    expect(totalTokensOf()).toBeUndefined();
  });

  test("a usage with no count reports nothing", () => {
    expect(
      totalTokensOf({
        ...usage(0, 0),
        inputTokens: undefined,
        outputTokens: undefined,
        totalTokens: undefined,
      })
    ).toBeUndefined();
  });

  test("a reported zero is a count", () => {
    expect(totalTokensOf(usage(0, 0))).toBe(0);
  });
});

/** A settled turn that carries its header facts and no step at all. */
const headers = (
  turnId: string,
  metrics: TurnMetrics
): AgentAssistantTurn<AgentToolSet> =>
  ({
    id: turnId,
    type: "assistant",
    createdAt: 0,
    completedAt: 1000,
    status: "done",
    content: [],
    ...metrics,
  }) as AgentAssistantTurn<AgentToolSet>;

describe("branch metrics", () => {
  test("a branch with no turn is empty", () => {
    expect(branchMetricsOf([])).toStrictEqual(emptyBranchMetrics());
  });

  test("sums the settled header facts of every assistant turn", () => {
    const branch = branchMetricsOf([
      headers("a1", {
        usage: usage(10, 5),
        performance: {
          durationMs: 2000,
          modelTimeMs: 900,
          toolTimeMs: 100,
          timeToFirstOutputMs: 200,
          outputStreamMs: 1000,
          outputTokensPerSecond: 5,
          stepCount: 1,
        },
      }),
      headers("a2", {
        usage: usage(20, 10),
        performance: {
          durationMs: 2000,
          modelTimeMs: 900,
          toolTimeMs: 0,
          timeToFirstOutputMs: 400,
          outputStreamMs: 1000,
          outputTokensPerSecond: 10,
          stepCount: 1,
        },
      }),
    ]);

    expect(branch).toMatchObject({
      durationMs: 4000,
      modelTimeMs: 1800,
      toolTimeMs: 100,
      stepCount: 2,
      turnCount: 2,
      ttftCount: 2,
      ttftSumMs: 600,
    });
    expect(branch.usage).toStrictEqual(usage(30, 15));
    expect(branch.outputTokensPerSecond).toBeCloseTo(7.5);
  });

  test("a streaming turn does not count", () => {
    const branch = branchMetricsOf([
      { ...headers("a1", { usage: usage(10, 5) }), status: "streaming" },
    ]);

    expect(branch).toStrictEqual(emptyBranchMetrics());
  });

  test("user and compaction turns do not count", () => {
    expect(
      branchMetricsOf([
        {
          id: "u1",
          type: "user",
          createdAt: 0,
          completedAt: 1,
          status: "done",
          content: [],
          usage: usage(10, 5),
        } as never,
      ])
    ).toStrictEqual(emptyBranchMetrics());
  });

  test("merging two segments equals one pass over both", () => {
    const first = headers("a1", {
      usage: usage(10, 5),
      performance: {
        durationMs: 1000,
        modelTimeMs: 900,
        toolTimeMs: 100,
        timeToFirstOutputMs: 200,
        outputStreamMs: 500,
        outputTokensPerSecond: 10,
        stepCount: 1,
      },
    });
    const second = headers("a2", {
      usage: usage(20, 10),
      performance: {
        durationMs: 3000,
        modelTimeMs: 2800,
        toolTimeMs: 0,
        outputStreamMs: 2000,
        outputTokensPerSecond: 5,
        stepCount: 2,
      },
    });

    const merged = mergeBranchMetrics(
      branchMetricsOf([first]),
      branchMetricsOf([second])
    );

    expect(merged).toStrictEqual(branchMetricsOf([first, second]));
    expect(merged.outputTokensPerSecond).toBeCloseTo(15 / 2.5);
  });

  test("a session total joins the unloaded page to the turns in hand", () => {
    const older = Array.from({ length: 6 }, (_, index) =>
      headers(`old-${index}`, { usage: usage(60, 40) })
    );
    const newer = Array.from({ length: 3 }, (_, index) =>
      headers(`new-${index}`, { usage: usage(60, 40) })
    );

    const total = sessionMetricsOf(branchMetricsOf(older), newer);

    expect(total).toStrictEqual(branchMetricsOf([...older, ...newer]));
    expect({
      total: totalTokensOf(total.usage),
      turnCount: total.turnCount,
    }).toStrictEqual({ total: 900, turnCount: 9 });
  });

  test("an empty segment changes nothing", () => {
    const one = branchMetricsOf([headers("a1", { usage: usage(10, 5) })]);

    expect(mergeBranchMetrics(one, emptyBranchMetrics())).toStrictEqual(one);
    expect(mergeBranchMetrics(emptyBranchMetrics(), one)).toStrictEqual(one);
  });
});
