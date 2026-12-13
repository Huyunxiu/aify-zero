import type { ContextBreakdown } from "@workspace/agent-client";
import { CONTEXT_BREAKDOWN_CATEGORY_KEYS } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  ContextCategoryList,
  ContextCompositionGrid,
  itemLabel,
  presentCategories,
} from "../src/blocks/context-breakdown";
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

const text = (html: string): string => html.replaceAll(/<[^>]*>/gu, "");

const count = (html: string, pattern: RegExp): number =>
  (html.match(pattern) ?? []).length;

const renderList = (
  selectedKey?: ContextBreakdown["categories"][number]["key"]
) =>
  renderToStaticMarkup(
    <ContextCategoryList
      breakdown={breakdown}
      onSelect={() => {}}
      {...(selectedKey === undefined ? {} : { selectedKey })}
    />
  );

describe("the category order", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("keeps the fixed order and leaves an empty category out", () => {
    const withEmpty: ContextBreakdown = {
      categories: [
        ...breakdown.categories,
        { items: [], key: "memory", share: 0, tokens: 0 },
      ],
      totalTokens: breakdown.totalTokens,
    };

    expect(
      presentCategories(withEmpty).map((category) => category.key)
    ).toStrictEqual(
      CONTEXT_BREAKDOWN_CATEGORY_KEYS.filter((key) => key !== "memory")
    );
  });
});

describe("the composition grid", () => {
  test("draws one square per share of the window", () => {
    const html = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={breakdown} usedPercent={0.5} />
    );

    expect(count(html, /aspect-square/gu)).toBe(96);
  });

  test("fills half the grid when the window is half full", () => {
    const html = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={breakdown} usedPercent={0.5} />
    );

    expect(count(html, /bg-muted/gu)).toBe(48);
    expect(count(html, /bg-chart-/gu)).toBe(48);
  });

  test("leaves every square empty on an unused window", () => {
    const html = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={breakdown} usedPercent={0} />
    );

    expect(count(html, /bg-muted/gu)).toBe(96);
    expect(count(html, /bg-chart-/gu)).toBe(0);
  });

  test("fills every square on a full window", () => {
    const html = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={breakdown} usedPercent={1} />
    );

    expect(count(html, /bg-muted/gu)).toBe(0);
    expect(count(html, /bg-chart-/gu)).toBe(96);
  });
});

describe("the category list", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("lists every present category with its count", () => {
    const panel = text(renderList());

    expect(
      ["System Prompt", "Files", "Skills", "Tools", "Conversation"].filter(
        (label) => !panel.includes(label)
      )
    ).toStrictEqual([]);
    expect(
      ["4K", "2K", "20K", "10K"].filter((row) => !panel.includes(row))
    ).toStrictEqual([]);
    expect(count(renderList(), /aria-expanded="false"/gu)).toBe(5);
  });

  test("opens only the selected category", () => {
    const html = renderList("contextFiles");
    const panel = text(html);

    expect(count(html, /aria-expanded="true"/gu)).toBe(1);
    expect(count(html, /aria-expanded="false"/gu)).toBe(4);
    expect(panel).toContain("AGENTS.md");
    expect(panel).not.toContain("/project/AGENTS.md");
    expect(panel).not.toContain("Base instructions");
  });

  test("names a selected section by its job", () => {
    const panel = text(renderList("systemPrompt"));

    expect(panel).toContain("Core rules");
    expect(panel).toContain("Base instructions");
  });

  test("follows the active locale", async () => {
    await i18n.changeLanguage("zh-CN");
    const panel = text(renderList());

    expect(
      ["系统提示", "文件", "技能", "工具", "对话"].filter(
        (label) => !panel.includes(label)
      )
    ).toStrictEqual([]);
  });
});

describe("the item labels", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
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
});
