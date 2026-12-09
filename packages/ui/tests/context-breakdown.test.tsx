import type {
  AgentAssistantTurn,
  AgentToolSet,
  BranchMetrics,
  ContextBreakdown,
} from "@workspace/agent-client";
import { CONTEXT_BREAKDOWN_CATEGORY_KEYS } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  ContextBreakdownRows,
  itemLabel,
} from "../src/blocks/context-breakdown";
import { ContextOccupancyPanel } from "../src/blocks/token-context";
import { i18n } from "../src/i18n";

/** A breakdown with every category and the row kinds a real request makes. */
const breakdown: ContextBreakdown = {
  categories: [
    {
      items: [
        {
          kind: "instructionsSection",
          name: "core-instructions:rules",
          share: 0.075,
          tokens: 3000,
        },
        { kind: "baseInstructions", share: 0.025, tokens: 1000 },
      ],
      key: "systemPrompt",
      share: 0.1,
      tokens: 4000,
    },
    {
      items: [
        {
          kind: "contextFile",
          name: "/project/AGENTS.md",
          share: 0.1,
          tokens: 4000,
        },
      ],
      key: "contextFiles",
      share: 0.1,
      tokens: 4000,
    },
    {
      items: [
        { kind: "skillsIndex", count: 12, share: 0.0375, tokens: 1500 },
        {
          kind: "loadedSkill",
          count: 2,
          name: "alpha",
          share: 0.0125,
          tokens: 500,
        },
      ],
      key: "skills",
      share: 0.05,
      tokens: 2000,
    },
    {
      items: [
        { kind: "builtinTools", count: 23, share: 0.45, tokens: 18_000 },
        {
          kind: "mcpServer",
          count: 5,
          name: "github",
          share: 0.05,
          tokens: 2000,
        },
      ],
      key: "tools",
      share: 0.5,
      tokens: 20_000,
    },
    {
      items: [
        { kind: "compactionSummary", share: 0.025, tokens: 1000 },
        { kind: "userMessages", share: 0.075, tokens: 3000 },
        { kind: "assistantReplies", share: 0.075, tokens: 3000 },
        { kind: "toolCalls", share: 0.05, tokens: 2000 },
        { kind: "attachments", share: 0.025, tokens: 1000 },
      ],
      key: "messages",
      share: 0.25,
      tokens: 10_000,
    },
  ],
  totalTokens: 40_000,
};

const metrics: BranchMetrics = {
  durationMs: 8000,
  modelTimeMs: 6000,
  outputStreamMs: 4000,
  outputTokensPerSecond: 25,
  stepCount: 3,
  ttftCount: 2,
  ttftSumMs: 600,
  toolTimeMs: 2000,
  turnCount: 2,
  usage: {
    inputTokenDetails: {
      cacheReadTokens: 40_000,
      cacheWriteTokens: 5000,
      noCacheTokens: 20_000,
    },
    inputTokens: 65_000,
    outputTokenDetails: { reasoningTokens: 1000, textTokens: 4000 },
    outputTokens: 5000,
    totalTokens: 70_000,
  },
};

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

const text = (html: string): string => html.replaceAll(/<[^>]*>/gu, "");

const printedShares = (html: string): number[] =>
  [...html.matchAll(/>(\d+(?:\.\d+)?)%</gu)].map((match) => Number(match[1]));

const renderPanel = (input: {
  breakdown?: ContextBreakdown | null;
  turns?: readonly AgentAssistantTurn<AgentToolSet>[];
  unloadedTurnCount?: number;
}): string =>
  renderToStaticMarkup(
    <ContextOccupancyPanel
      breakdown={input.breakdown}
      maxTokens={100_000}
      metrics={metrics}
      turns={input.turns}
      unloadedTurnCount={input.unloadedTurnCount}
      usedTokens={40_000}
    />
  );

describe("the Context Breakdown bar", () => {
  test("draws one segment per present category", () => {
    const html = renderPanel({ breakdown });

    for (const fill of [
      "bg-chart-1",
      "bg-chart-2",
      "bg-chart-3",
      "bg-chart-4",
      "bg-chart-5",
    ]) {
      expect(html).toContain(fill);
    }
    expect(html.match(/bg-chart-[1-5]/gu) ?? []).toHaveLength(5);
    expect(html).not.toContain('data-slot="progress"');
  });

  test("falls back to the plain track without a breakdown", () => {
    const html = renderPanel({ breakdown: null });

    expect(html).toContain('data-slot="progress"');
    expect(html).not.toContain("bg-chart-");
    expect(text(html)).not.toContain("Estimated");
  });
});

describe("the Context Breakdown rows", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("lists every non-empty category, collapsed, with its share", () => {
    const panel = text(renderPanel({ breakdown }));

    expect(
      ["System Prompt", "Context Files", "Skills", "Tools", "Messages"].filter(
        (label) => !panel.includes(label)
      )
    ).toStrictEqual([]);
    expect(
      renderPanel({ breakdown }).match(/aria-expanded="false"/gu) ?? []
    ).toHaveLength(5);
    // A detail stays out until the reader opens its category, and the share
    // reads against the whole Context Occupancy.
    expect(
      ["/project/AGENTS.md", "github"].filter((row) => panel.includes(row))
    ).toStrictEqual([]);
    expect(
      ["10%", "25%", "Estimated"].filter((row) => !panel.includes(row))
    ).toStrictEqual([]);
  });

  test("names the Bot management section in both languages", async () => {
    const item = {
      kind: "instructionsSection" as const,
      name: "bots-tools:guidance",
      share: 0.01,
      tokens: 100,
    };

    await i18n.changeLanguage("en-US");
    expect(itemLabel(item, i18n.t)).toBe("Bots");

    await i18n.changeLanguage("zh-CN");
    expect(itemLabel(item, i18n.t)).toBe("Bot 管理");

    await i18n.changeLanguage("en-US");
  });

  test("omits a category that the record does not hold", () => {
    const onlyPrompt: ContextBreakdown = {
      categories: breakdown.categories.filter(
        (category) =>
          category.key === "systemPrompt" || category.key === "contextFiles"
      ),
      totalTokens: 40_000,
    };
    const panel = text(renderPanel({ breakdown: onlyPrompt }));

    expect(panel).toContain("System Prompt");
    expect(panel).toContain("Context Files");
    expect(panel).not.toContain("Messages");
  });

  test("prints shares that add to 100 percent", () => {
    const tokens = [61, 61, 61, 61, 56, 50];
    const uneven: ContextBreakdown = {
      categories: CONTEXT_BREAKDOWN_CATEGORY_KEYS.map((key, index) => ({
        items: [],
        key,
        share: (tokens[index] ?? 0) / 300,
        tokens: tokens[index] ?? 0,
      })),
      totalTokens: 300,
    };
    const shares = printedShares(
      renderToStaticMarkup(<ContextBreakdownRows breakdown={uneven} />)
    );

    expect(shares).toHaveLength(6);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(100, 10);
  });

  test("renders Bot Memory as the sixth category", () => {
    const withMemory: ContextBreakdown = {
      categories: [
        ...breakdown.categories,
        {
          items: [{ kind: "memoryIndex", share: 0.025, tokens: 1000 }],
          key: "memory",
          share: 0.025,
          tokens: 1000,
        },
      ],
      totalTokens: 41_000,
    };
    const panel = text(renderPanel({ breakdown: withMemory }));

    expect(panel).toContain("Memory");
    expect(
      renderPanel({ breakdown: withMemory }).match(/aria-expanded="false"/gu) ??
        []
    ).toHaveLength(6);
  });

  test("follows the active locale", async () => {
    await i18n.changeLanguage("zh-CN");
    const panel = text(renderPanel({ breakdown }));

    expect(
      ["系统提示", "上下文文件", "技能", "工具", "消息", "估算值"].filter(
        (label) => !panel.includes(label)
      )
    ).toStrictEqual([]);
  });
});

describe("the output throughput sparkline", () => {
  test("is absent with fewer than two turns that reported a speed", () => {
    const html = renderPanel({ turns: [assistantTurn("a1", 20)] });

    expect(html).not.toContain("Output speed of the recent turns");
  });

  test("draws the speed of the recent turns and names the latest", () => {
    const html = renderPanel({
      turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
    });
    const panel = text(html);

    expect(html).toContain("Output speed of the recent turns");
    expect(
      [
        "Turn 2",
        "30.0 tok/s",
        "test-model",
        "Output 100",
        "First output 300ms",
      ].filter((row) => !panel.includes(row))
    ).toStrictEqual([]);
  });

  test("keeps the turn number of an older page", () => {
    const panel = text(
      renderPanel({
        turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)],
        unloadedTurnCount: 5,
      })
    );

    expect(panel).toContain("Turn 7");
  });

  test("draws the step badge only for a multi-step turn", () => {
    const single = text(
      renderPanel({ turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)] })
    );
    const multi = text(
      renderPanel({
        turns: [
          assistantTurn("a1", 20),
          assistantTurn("a2", 30, { stepCount: 3 }),
        ],
      })
    );

    expect(single).not.toContain("1 step");
    expect(multi).toContain("3 steps");
  });

  test("marks a non-default effort and leaves the default out", () => {
    const plain = text(
      renderPanel({ turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)] })
    );
    const high = text(
      renderPanel({
        turns: [
          assistantTurn("a1", 20),
          assistantTurn("a2", 30, { effort: "high" }),
        ],
      })
    );

    expect(plain).not.toContain("High");
    expect(high).toContain("High");
  });

  test("names no streaming state", () => {
    const panel = text(
      renderPanel({ turns: [assistantTurn("a1", 20), assistantTurn("a2", 30)] })
    );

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
});
