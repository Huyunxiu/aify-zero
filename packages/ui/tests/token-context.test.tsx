import type { BranchMetrics, ContextBreakdown } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  ContextBreakdownBody,
  ContextOccupancy,
  ContextOccupancyPanel,
} from "../src/blocks/token-context";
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

const text = (html: string): string => html.replaceAll(/<[^>]*>/gu, "");

const renderPanel = (input: {
  usedTokens?: number;
  maxTokens?: number;
  metrics?: BranchMetrics;
  onCompact?: () => void;
  compactDisabled?: boolean;
}): string =>
  renderToStaticMarkup(
    <ContextOccupancyPanel
      compactDisabled={input.compactDisabled ?? false}
      maxTokens={input.maxTokens ?? 100_000}
      metrics={input.metrics ?? metrics()}
      {...(input.onCompact === undefined ? {} : { onCompact: input.onCompact })}
      usedTokens={input.usedTokens ?? 40_000}
    />
  );

/** A breakdown with one category, so an offline render shows a labelled row. */
const breakdown: ContextBreakdown = {
  categories: [
    {
      items: [
        { kind: "baseInstructions", share: 0.8333, tokens: 10_000 },
        {
          kind: "instructionsSection",
          name: "core-instructions:rules",
          share: 0.1667,
          tokens: 2000,
        },
      ],
      key: "systemPrompt",
      share: 1,
      tokens: 12_000,
    },
  ],
  totalTokens: 12_000,
};

/** Every snippet the panel must show, as one readable failure. */
const missingFrom = (html: string, snippets: readonly string[]): string[] =>
  snippets.filter((snippet) => !html.includes(snippet));

describe("the Composer context gauge", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("is absent on an empty session", () => {
    const html = renderToStaticMarkup(
      <ContextOccupancy
        maxTokens={100_000}
        metrics={metrics({ turnCount: 0, usage: undefined, stepCount: 0 })}
        usedTokens={0}
      />
    );

    expect(html).toBe("");
  });

  test("is absent when the session reported no footprint", () => {
    const html = renderToStaticMarkup(
      <ContextOccupancy
        maxTokens={100_000}
        metrics={metrics({ stepCount: 3, turnCount: 3, usage: undefined })}
        usedTokens={0}
      />
    );

    expect(html).toBe("");
  });

  test("shows the occupancy percentage beside the ring", () => {
    const html = renderToStaticMarkup(
      <ContextOccupancy
        maxTokens={100_000}
        metrics={metrics()}
        usedTokens={40_000}
      />
    );

    expect(html).toContain('aria-label="Context window usage"');
    expect(text(html)).toContain("40%");
  });

  test("warns at 80% and turns destructive at 95%", () => {
    const normal = renderToStaticMarkup(
      <ContextOccupancy
        maxTokens={100_000}
        metrics={metrics()}
        usedTokens={40_000}
      />
    );
    const warning = renderToStaticMarkup(
      <ContextOccupancy
        maxTokens={100_000}
        metrics={metrics()}
        usedTokens={85_000}
      />
    );
    const danger = renderToStaticMarkup(
      <ContextOccupancy
        maxTokens={100_000}
        metrics={metrics()}
        usedTokens={96_000}
      />
    );

    expect(normal).toContain("text-muted-foreground");
    expect(warning).toContain("text-warning");
    expect(danger).toContain("text-destructive");
  });
});

describe("the Composer context Popover body", () => {
  test("draws a breakdown the caller holds with no query client", () => {
    // No QueryClientProvider stands above this tree: a body that read the
    // breakdown would throw here.
    const body = text(
      renderToStaticMarkup(
        <ContextBreakdownBody
          breakdown={breakdown}
          maxTokens={100_000}
          metrics={metrics()}
          revisionKey=""
          usedTokens={12_000}
        />
      )
    );

    expect(
      missingFrom(body, ["Context Window", "System Prompt", "12K", "Estimated"])
    ).toStrictEqual([]);
  });

  test("reads the breakdown only when the caller holds none", () => {
    const renderBody = (held: ContextBreakdown | undefined) => () =>
      renderToStaticMarkup(
        <ContextBreakdownBody
          breakdown={held}
          maxTokens={100_000}
          metrics={metrics()}
          revisionKey=""
          sessionId="session-1"
          usedTokens={12_000}
        />
      );

    const held: ContextBreakdown | undefined = breakdown;
    const none: ContextBreakdown | undefined = undefined;

    expect(renderBody(held)).not.toThrow();
    // A caller that holds no breakdown makes the body read the session, which
    // needs a QueryClient: no client here, so it must throw.
    expect(renderBody(none)).toThrow(/No QueryClient/u);
  });

  test("draws the gauge trigger of a caller that holds the breakdown", () => {
    const html = renderToStaticMarkup(
      <ContextOccupancy
        breakdown={breakdown}
        maxTokens={100_000}
        metrics={metrics()}
        usedTokens={12_000}
      />
    );

    expect(html).toContain('aria-label="Context window usage"');
  });

  test("draws the window, the branch usage, and the branch performance", () => {
    const panel = text(renderPanel({}));

    expect(
      missingFrom(panel, [
        "Context Window",
        "40%",
        "40K / 100K",
        "Session Usage",
        "Total70,000",
        "Session Performance",
        // Weighted time over the branch, and the average first output of it.
        "Duration8s",
        "Model6s",
        "Tools2s",
        "Avg first output300ms",
        "Output speed25.0 tok/s",
      ])
    ).toStrictEqual([]);
  });

  test("leaves the performance section out when no turn reported time", () => {
    const panel = text(
      renderPanel({ metrics: metrics({ stepCount: 0, ttftCount: 0 }) })
    );

    expect(panel).toContain("Session Usage");
    expect(panel).not.toContain("Session Performance");
    expect(panel).not.toContain("Avg first output");
  });

  test("offers Compact only when the view can start one", () => {
    expect(text(renderPanel({}))).not.toContain("Compact");

    const enabled = renderToStaticMarkup(
      <ContextOccupancyPanel
        maxTokens={100_000}
        metrics={metrics()}
        onCompact={() => {}}
        usedTokens={40_000}
      />
    );
    expect(text(enabled)).toContain("Compact");
    expect(enabled).not.toContain('disabled=""');

    const disabled = renderPanel({
      compactDisabled: true,
      onCompact: () => {},
    });
    expect(disabled).toContain('disabled=""');
  });

  test("labels follow the active locale", async () => {
    await i18n.changeLanguage("zh-CN");
    const panel = text(renderPanel({ onCompact: () => {} }));

    expect(
      missingFrom(panel, [
        "上下文窗口",
        "压缩",
        "会话用量",
        "会话性能",
        "平均首次输出",
      ])
    ).toStrictEqual([]);
  });
});
