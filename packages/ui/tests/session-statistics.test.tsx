import type {
  AgentAssistantTurn,
  AgentToolSet,
  BranchMetrics,
} from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  SessionStatistics,
  SessionStatisticsPanel,
} from "../src/blocks/session-statistics";
import { i18n } from "../src/i18n";

const usage = {
  inputTokenDetails: {
    cacheReadTokens: 40_000,
    cacheWriteTokens: 5000,
    noCacheTokens: 20_000,
  },
  inputTokens: 65_000,
  outputTokenDetails: { reasoningTokens: 1000, textTokens: 4000 },
  outputTokens: 5000,
  totalTokens: 70_000,
};

const metrics = (overrides: Partial<BranchMetrics> = {}): BranchMetrics => ({
  durationMs: 8000,
  modelTimeMs: 6000,
  outputStreamMs: 4000,
  outputTokensPerSecond: 25,
  stepCount: 3,
  ttftCount: 2,
  ttftSumMs: 600,
  toolTimeMs: 2000,
  turnCount: 2,
  usage,
  ...overrides,
});

const assistantTurn = (
  id: string,
  rate: number,
  overrides: Partial<AgentAssistantTurn<AgentToolSet>["performance"]> = {}
): AgentAssistantTurn<AgentToolSet> => ({
  content: [],
  createdAt: 0,
  id,
  performance: {
    durationMs: 1000,
    model: "test-model",
    modelTimeMs: 900,
    outputTokensPerSecond: rate,
    stepCount: 1,
    timeToFirstOutputMs: 300,
    toolTimeMs: 100,
    ...overrides,
  },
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
});

/** Every snippet the panel must show, as one readable failure. */
const missingFrom = (html: string, snippets: readonly string[]): string[] =>
  snippets.filter((snippet) => !html.includes(snippet));

const renderPanel = (input: {
  metrics?: BranchMetrics;
  turns?: readonly AgentAssistantTurn<AgentToolSet>[];
  unloadedTurnCount?: number;
}): string =>
  renderToStaticMarkup(
    <SessionStatisticsPanel
      metrics={input.metrics ?? metrics()}
      turns={input.turns}
      unloadedTurnCount={input.unloadedTurnCount}
    />
  );

describe("the Composer performance button", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("is absent before a turn settles", () => {
    const html = renderToStaticMarkup(
      <SessionStatistics metrics={metrics({ stepCount: 0 })} />
    );

    expect(html).toBe("");
  });

  test("shows the branch speed and spend", () => {
    const html = renderToStaticMarkup(
      <SessionStatistics metrics={metrics()} />
    );

    expect(html).toContain('aria-label="Session statistics"');
    expect(html).toContain("25.0 t/s");
    expect(html).toContain("70K");
  });

  test("keeps the spend when no speed is known", () => {
    const html = renderToStaticMarkup(
      <SessionStatistics
        metrics={metrics({ outputTokensPerSecond: undefined })}
      />
    );

    expect(html).not.toContain("t/s");
    expect(html).toContain("70K");
  });

  test("falls back to input plus output when the total is absent", () => {
    const html = renderToStaticMarkup(
      <SessionStatistics
        metrics={metrics({ usage: { ...usage, totalTokens: undefined } })}
      />
    );

    expect(html).toContain("70K");
  });

  test("hides the numbers below the small breakpoint", () => {
    const html = renderToStaticMarkup(
      <SessionStatistics metrics={metrics()} />
    );
    const classNames = [...html.matchAll(/class="([^"]*)"/gu)].map(
      (match) => match[1] ?? ""
    );
    const numberSpan = classNames.find((value) =>
      value.includes("@min-[420px]:inline-flex")
    );

    // The variant and the hidden default must sit on one element.
    expect(numberSpan?.split(/\s+/u)).toContain("hidden");
  });
});

describe("the Composer statistics Popover body", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("draws the branch totals, speeds, cache, and times", () => {
    const panel = renderToStaticMarkup(
      <SessionStatisticsPanel metrics={metrics()} />
    );
    const plain = panel.replaceAll(/<[^>]*>/gu, "");

    expect(
      missingFrom(plain, [
        "Session statistics",
        "Turns / Steps2 / 3",
        "Total tokens70K",
        "Average speed25.0 t/s",
        "Cache hit61.5%",
        "Uncached input20K",
        "Cache read40K",
        "Output5K",
        "Model time6s",
        "Tool time2s",
        "Avg first token300ms",
      ])
    ).toStrictEqual([]);
  });

  test("leaves the time rows out when no turn reported time", () => {
    const panel = renderPanel({
      metrics: metrics({ stepCount: 0, ttftCount: 0 }),
    });
    const plain = panel.replaceAll(/<[^>]*>/gu, "");

    expect(plain).not.toContain("Average speed");
    expect(plain).not.toContain("Avg first token");
  });

  test("labels follow the active locale", async () => {
    await i18n.changeLanguage("zh-CN");
    const plain = renderPanel({}).replaceAll(/<[^>]*>/gu, "");

    expect(
      missingFrom(plain, ["会话统计", "轮次 / 步数", "缓存命中", "模型用时"])
    ).toStrictEqual([]);
  });
});

describe("the output throughput sparkline", () => {
  test("is absent with fewer than two turns that reported a speed", () => {
    const html = renderPanel({ turns: [assistantTurn("a1", 20)] });

    expect(html).not.toContain(
      "Output speed and cache hit rate of the recent turns"
    );
  });

  test("draws the speed of the recent turns and names the latest", () => {
    const html = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
    });
    const panel = html.replaceAll(/<[^>]*>/gu, "");

    expect(html).toContain(
      "Output speed and cache hit rate of the recent turns"
    );
    expect(
      [
        "Peak speed30.0 t/s",
        "Latest speed30.0 t/s",
        "Turn 2",
        "30.0 t/s · 0.0%",
        "test-model",
        "Output 100",
        "First output 300ms",
      ].filter((row) => !panel.includes(row))
    ).toStrictEqual([]);
  });

  test("keeps the turn number of an older page", () => {
    const panel = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
      unloadedTurnCount: 5,
    }).replaceAll(/<[^>]*>/gu, "");

    expect(panel).toContain("Turn 7");
  });

  test("draws the step badge only for a multi-step turn", () => {
    const single = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
    }).replaceAll(/<[^>]*>/gu, "");
    const multi = renderPanel({
      turns: [
        assistantTurn("a1", 20),
        assistantTurn("a2", 30, { stepCount: 3 }),
      ],
    }).replaceAll(/<[^>]*>/gu, "");

    expect(single).not.toContain("1 step");
    expect(multi).toContain("3 steps");
  });

  test("marks a non-default effort and leaves the default out", () => {
    const plain = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
    }).replaceAll(/<[^>]*>/gu, "");
    const high = renderPanel({
      turns: [
        assistantTurn("a1", 20),
        assistantTurn("a2", 30, { effort: "high" }),
      ],
    }).replaceAll(/<[^>]*>/gu, "");

    expect(plain).not.toContain("High");
    expect(high).toContain("High");
  });

  test("names no streaming state", () => {
    const panel = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
    }).replaceAll(/<[^>]*>/gu, "");

    expect(panel).not.toContain("Streaming");
  });

  test("uses only the palette tokens of the chart", () => {
    const html = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
    });

    expect(html).toContain("var(--chart-1)");
    expect(html).toContain("var(--border)");
    expect(html).toContain("var(--popover)");
    // The average line is the only dashed stroke; the crosshair is solid.
    expect(html).toContain('stroke-dasharray="3 3"');
    expect(html).not.toMatch(/#[0-9a-f]{3,8}/iu);
  });

  test("fades a gradient wash under the line", () => {
    const html = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
    });

    // A flat fill would leave the area under the line as one colour.
    expect(html).toContain("<linearGradient");
    expect(html).toContain('stop-opacity="0"');
  });

  test("draws the cache series with the second chart token", () => {
    const html = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
    });

    expect(html).toContain("var(--chart-2)");
    expect(html).toContain("Cache hit (%)");
  });
});
