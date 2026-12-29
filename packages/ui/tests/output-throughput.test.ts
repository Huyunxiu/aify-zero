import type {
  AgentAssistantTurn,
  AgentToolSet,
  AgentUserTurn,
} from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import {
  averageThroughput,
  nearestThroughputPoint,
  outputThroughputPoints,
  peakThroughput,
} from "../src/blocks/metrics/output-throughput";

/** A settled Assistant Turn whose header states an output speed. */
const assistantTurn = (
  id: string,
  rate?: number
): AgentAssistantTurn<AgentToolSet> => ({
  content: [],
  createdAt: 0,
  id,
  status: "done",
  type: "assistant",
  usage: {
    inputTokenDetails: {
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      noCacheTokens: 20,
    },
    inputTokens: 20,
    outputTokenDetails: { reasoningTokens: 0, textTokens: 100 },
    outputTokens: 100,
    totalTokens: 120,
  },
  ...(rate === undefined
    ? {}
    : {
        performance: {
          durationMs: 1000,
          model: "test-model",
          modelTimeMs: 900,
          outputTokensPerSecond: rate,
          stepCount: 2,
          timeToFirstOutputMs: 300,
          toolTimeMs: 100,
        },
      }),
});

const userTurn = (id: string): AgentUserTurn => ({
  content: [],
  createdAt: 0,
  id,
  status: "done",
  type: "user",
});

describe("the output throughput points", () => {
  test("keeps the turns with a speed, oldest first", () => {
    const points = outputThroughputPoints([
      userTurn("u1"),
      assistantTurn("a1", 20),
      assistantTurn("a2"),
      assistantTurn("a3", 30),
    ]);

    expect(points.map((point) => point.outputTokensPerSecond)).toStrictEqual([
      20, 30,
    ]);
    expect(points.map((point) => point.turnNumber)).toStrictEqual([1, 3]);
  });

  test("keeps the turn number of an older page", () => {
    const points = outputThroughputPoints([assistantTurn("a4", 25)], {
      unloadedTurnCount: 3,
    });

    expect(points[0]?.turnNumber).toBe(4);
  });

  test("leaves out a turn that still streams", () => {
    const streaming: AgentAssistantTurn<AgentToolSet> = {
      ...assistantTurn("a1", 40),
      status: "streaming",
    };
    const points = outputThroughputPoints([streaming, assistantTurn("a2", 20)]);

    expect(points.map((point) => point.turnNumber)).toStrictEqual([1]);
  });

  test("draws only the last twenty turns", () => {
    const turns = Array.from({ length: 25 }, (_, index) =>
      assistantTurn(`a${index}`, index + 1)
    );
    const points = outputThroughputPoints(turns);

    expect(points).toHaveLength(20);
    expect(points[0]?.outputTokensPerSecond).toBe(6);
    expect(points.at(-1)?.outputTokensPerSecond).toBe(25);
  });

  test("carries the header facts of the selected turn", () => {
    const [point] = outputThroughputPoints([assistantTurn("a1", 20)]);

    expect(point).toMatchObject({
      model: "test-model",
      outputTokens: 100,
      stepCount: 2,
      timeToFirstOutputMs: 300,
    });
  });

  test("carries the cache hit rate of each turn", () => {
    const cached: AgentAssistantTurn<AgentToolSet> = {
      ...assistantTurn("a1", 20),
      usage: {
        inputTokenDetails: {
          cacheReadTokens: 75,
          cacheWriteTokens: 0,
          noCacheTokens: 25,
        },
        inputTokens: 100,
        outputTokenDetails: { reasoningTokens: 0, textTokens: 10 },
        outputTokens: 10,
        totalTokens: 110,
      },
    };
    const points = outputThroughputPoints([cached, assistantTurn("a2", 30)]);

    expect(points[0]?.cacheHitRate).toBe(0.75);
  });

  test("leaves the cache hit rate out when a turn counted no input", () => {
    const bare: AgentAssistantTurn<AgentToolSet> = {
      ...assistantTurn("a1", 20),
      usage: {
        inputTokenDetails: {
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          noCacheTokens: 0,
        },
        inputTokens: 0,
        outputTokenDetails: { reasoningTokens: 0, textTokens: 10 },
        outputTokens: 10,
        totalTokens: 10,
      },
    };
    const [point] = outputThroughputPoints([bare]);

    expect(point?.cacheHitRate).toBeUndefined();
  });
});

describe("the sparkline selection", () => {
  const points = outputThroughputPoints(
    ["a1", "a2", "a3", "a4", "a5"].map((id) => assistantTurn(id, 10))
  );

  test("snaps to the nearest turn", () => {
    expect(nearestThroughputPoint(points, 0)).toBe(0);
    expect(nearestThroughputPoint(points, 0.2)).toBe(1);
    expect(nearestThroughputPoint(points, 0.3)).toBe(1);
    expect(nearestThroughputPoint(points, 0.38)).toBe(2);
    expect(nearestThroughputPoint(points, 1)).toBe(4);
  });

  test("clamps a pointer outside the plot", () => {
    expect(nearestThroughputPoint(points, -1)).toBe(0);
    expect(nearestThroughputPoint(points, 2)).toBe(4);
  });

  test("names no point when the chart is empty", () => {
    expect(nearestThroughputPoint([], 0.5)).toBeUndefined();
  });
});

describe("the average throughput", () => {
  test("is the mean of the drawn turns", () => {
    const points = outputThroughputPoints([
      assistantTurn("a1", 10),
      assistantTurn("a2", 20),
      assistantTurn("a3", 30),
    ]);

    expect(averageThroughput(points)).toBe(20);
  });

  test("is absent when there is no point", () => {
    expect(averageThroughput([])).toBeUndefined();
  });
});

describe("the peak throughput", () => {
  test("is the highest speed of the drawn turns", () => {
    const points = outputThroughputPoints([
      assistantTurn("a1", 10),
      assistantTurn("a2", 30),
      assistantTurn("a3", 20),
    ]);

    expect(peakThroughput(points)).toBe(30);
  });

  test("is absent when there is no point", () => {
    expect(peakThroughput([])).toBeUndefined();
  });
});
