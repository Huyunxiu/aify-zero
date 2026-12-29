import type { ContextBreakdown } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  ContextBreakdownBody,
  ContextOccupancy,
  ContextOccupancyPanel,
} from "../src/blocks/metrics/token-context";
import { i18n } from "../src/i18n";

const text = (html: string): string => html.replaceAll(/<[^>]*>/gu, "");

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

/** The same window with Tools as a second, smaller category. */
const withTools: ContextBreakdown = {
  categories: [
    ...breakdown.categories,
    {
      items: [{ kind: "builtinTools", count: 3, share: 0.1, tokens: 2000 }],
      key: "tools",
      share: 0.1,
      tokens: 2000,
    },
  ],
  totalTokens: 12_000,
};

const renderPanel = (input: {
  breakdown?: ContextBreakdown | null;
  usedTokens?: number;
  maxTokens?: number;
  modelName?: string;
  onCompact?: () => void;
  compactDisabled?: boolean;
}): string =>
  renderToStaticMarkup(
    <ContextOccupancyPanel
      breakdown={input.breakdown === undefined ? breakdown : input.breakdown}
      compactDisabled={input.compactDisabled ?? false}
      maxTokens={input.maxTokens ?? 100_000}
      {...(input.modelName === undefined ? {} : { modelName: input.modelName })}
      {...(input.onCompact === undefined ? {} : { onCompact: input.onCompact })}
      usedTokens={input.usedTokens ?? 12_000}
    />
  );

/** Every snippet the panel must show, as one readable failure. */
const missingFrom = (html: string, snippets: readonly string[]): string[] =>
  snippets.filter((snippet) => !html.includes(snippet));

const renderBody = (held: ContextBreakdown | undefined) => () =>
  renderToStaticMarkup(
    <ContextBreakdownBody
      breakdown={held}
      maxTokens={100_000}
      revisionKey=""
      sessionId="session-1"
      usedTokens={12_000}
    />
  );

describe("the Composer context gauge", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("is absent when the session reported no footprint", () => {
    const html = renderToStaticMarkup(
      <ContextOccupancy maxTokens={100_000} usedTokens={0} />
    );

    expect(html).toBe("");
  });

  test("shows the occupancy percentage beside the ring", () => {
    const html = renderToStaticMarkup(
      <ContextOccupancy maxTokens={100_000} usedTokens={40_000} />
    );

    expect(html).toContain('aria-label="Context window usage"');
    expect(text(html)).toContain("40%");
  });

  test("warns at 80% and turns destructive at 95%", () => {
    const normal = renderToStaticMarkup(
      <ContextOccupancy maxTokens={100_000} usedTokens={40_000} />
    );
    const warning = renderToStaticMarkup(
      <ContextOccupancy maxTokens={100_000} usedTokens={85_000} />
    );
    const danger = renderToStaticMarkup(
      <ContextOccupancy maxTokens={100_000} usedTokens={96_000} />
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
          revisionKey=""
          usedTokens={12_000}
        />
      )
    );

    expect(
      missingFrom(body, ["Context Window", "System Prompt", "12K", "Unused"])
    ).toStrictEqual([]);
  });

  test("reads the breakdown only when the caller holds none", () => {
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
        usedTokens={12_000}
      />
    );

    expect(html).toContain('aria-label="Context window usage"');
  });

  test("draws the window, the selected category, and its share", () => {
    const panel = text(renderPanel({}));

    expect(
      missingFrom(panel, [
        "Context Window",
        "12K",
        "System Prompt",
        "System Prompt · 12% of the window",
        "Unused",
        "88K",
      ])
    ).toStrictEqual([]);
  });

  test("selects the largest category and keeps the details closed", () => {
    const panel = text(renderPanel({ breakdown: withTools }));

    expect(panel).toContain("System Prompt");
    expect(panel).not.toContain("Base instructions");
    expect(panel).not.toContain("Built-in tools");
  });

  test("names the selected model beside the title", () => {
    expect(renderPanel({ modelName: "DeepSeek V4" })).toContain("DeepSeek V4");
    expect(renderPanel({})).not.toContain("DeepSeek V4");
  });

  test("falls back to the used share without a breakdown", () => {
    const html = renderPanel({ breakdown: null });

    expect(text(html)).toContain("12K / 100K");
    expect(html).toContain('data-slot="progress"');
    expect(text(html)).not.toContain("System Prompt");
  });

  test("offers Compact in the footer when the view can start one", () => {
    expect(text(renderPanel({}))).not.toContain("Compact");

    const enabled = renderToStaticMarkup(
      <ContextOccupancyPanel
        breakdown={breakdown}
        maxTokens={100_000}
        onCompact={() => {}}
        usedTokens={12_000}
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
        "系统提示",
        "未使用",
        "压缩",
        "占窗口",
        // Token counts keep Latin units in every locale.
        "12K",
      ])
    ).toStrictEqual([]);
  });
});
