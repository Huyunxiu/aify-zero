import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentToolSet,
  TurnPerformance,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import type { LanguageModelUsage } from "ai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  TurnUsagePanel,
  TurnUsagePopover,
} from "../src/blocks/metrics/turn-usage";
import { i18n } from "../src/i18n";

const usage = (input: number, output: number): LanguageModelUsage => ({
  inputTokenDetails: {
    cacheReadTokens: 700,
    cacheWriteTokens: 0,
    noCacheTokens: input - 700,
  },
  inputTokens: input,
  outputTokenDetails: { reasoningTokens: 100, textTokens: output - 100 },
  outputTokens: output,
  totalTokens: input + output,
});

const step = (
  id: string,
  at: number,
  input: number,
  output: number
): AgentAssistantStep<AgentToolSet> => ({
  id,
  content: [{ state: "done", text: "Answer.", type: "text", createdAt: at }],
  createdAt: at,
  request: unrecordedRequestOf("deepseek-v4"),
  status: "done",
  type: "assistant",
  usage: usage(input, output),
});

const performance = (
  overrides: Partial<TurnPerformance> = {}
): TurnPerformance => ({
  durationMs: 2000,
  effort: "high",
  model: "deepseek-v4",
  modelTimeMs: 1700,
  outputStreamMs: 2000,
  outputTokensPerSecond: 650,
  stepCount: 2,
  timeToFirstOutputMs: 250,
  toolTimeMs: 300,
  ...overrides,
});

const turn = (): AgentAssistantTurn<AgentToolSet> => ({
  completedAt: 2000,
  content: [step("step-1", 1, 1000, 500), step("step-2", 1001, 1200, 800)],
  createdAt: 0,
  id: "turn-1",
  performance: performance(),
  status: "done",
  type: "assistant",
  usage: usage(2200, 1300),
});

const text = (html: string): string => html.replaceAll(/<[^>]*>/gu, "");

/** Every snippet the panel must show, as one readable failure. */
const missingFrom = (html: string, snippets: readonly string[]): string[] =>
  snippets.filter((snippet) => !html.includes(snippet));

describe("the Turn Popover body", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("names the model, the step count, and every reported token row", () => {
    const panel = text(renderToStaticMarkup(<TurnUsagePanel turn={turn()} />));

    expect(
      missingFrom(panel, [
        "deepseek-v4",
        "2 steps",
        "Input2,200",
        "Non-cached1,500",
        "Cache read700",
        "32%",
        "Output1,300",
        "Text1,200",
        "Reasoning100",
        "Total3,500",
      ])
    ).toStrictEqual([]);
  });

  test("reads the step count and the model of the header, not of the steps", () => {
    const reloaded: AgentAssistantTurn<AgentToolSet> = {
      ...turn(),
      content: [],
      performance: performance({ model: "other-model", stepCount: 5 }),
    };
    const panel = text(
      renderToStaticMarkup(<TurnUsagePanel turn={reloaded} />)
    );

    expect(missingFrom(panel, ["other-model", "5 steps"])).toStrictEqual([]);
  });

  test("draws the time of the turn", () => {
    const panel = text(renderToStaticMarkup(<TurnUsagePanel turn={turn()} />));

    expect(
      missingFrom(panel, [
        "Duration2s",
        "Model1.7s",
        "Tools300ms",
        "First output250ms",
        "Output speed650.0 t/s",
      ])
    ).toStrictEqual([]);
  });

  test("hides a zero or unreported sub-row", () => {
    const withoutTools: AgentAssistantTurn<AgentToolSet> = {
      ...turn(),
      performance: performance({ toolTimeMs: 0 }),
    };
    const panel = text(
      renderToStaticMarkup(<TurnUsagePanel turn={withoutTools} />)
    );

    // The cache write count is zero, and the turn ran no tool.
    expect(panel).not.toContain("Cache write");
    expect(panel).not.toContain("Tools");
  });

  test("a legacy turn draws the token rows and no time section", () => {
    const legacy = { ...turn(), performance: undefined };
    const panel = text(renderToStaticMarkup(<TurnUsagePanel turn={legacy} />));

    expect(panel).toContain("Total3,500");
    expect(panel).not.toContain("Duration");
    expect(panel).not.toContain("First output");
  });

  test("labels follow the active locale", async () => {
    await i18n.changeLanguage("zh-CN");
    const panel = text(renderToStaticMarkup(<TurnUsagePanel turn={turn()} />));

    expect(
      missingFrom(panel, ["输入", "缓存读取", "输出速度", "首次输出"])
    ).toStrictEqual([]);
  });

  test("the trigger names the turn usage and shows a compact total", () => {
    const html = renderToStaticMarkup(
      <TurnUsagePopover open={false} turn={turn()} onOpenChange={() => {}} />
    );
    const names = [...html.matchAll(/aria-label="([^"]*)"/gu)].map(
      (match) => match[1]
    );

    expect(names).toContain("Token usage of this turn");
    expect(text(html)).toContain("3.5K");
  });
});
