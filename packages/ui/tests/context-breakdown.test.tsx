import type { ContextBreakdown } from "@workspace/agent-client";
import { CONTEXT_BREAKDOWN_CATEGORY_KEYS } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  ContextCategoryList,
  ContextCompositionGrid,
  itemLabel,
  presentCategories,
} from "../src/blocks/metrics/context-breakdown";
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

const FILLED_COLOUR =
  /bg-(?:chart-\d|muted-foreground|primary)(?:\/\d+)?(?![-\w])/u;

const countEmpty = (html: string): number => count(html, /bg-muted(?![\w-])/gu);

const filledColours = (html: string): string[] =>
  [...html.matchAll(/<span[^>]*class="([^"]*aspect-square[^"]*)"/gu)]
    .map((match) => FILLED_COLOUR.exec(match[1] ?? "")?.[0])
    .filter((colour): colour is string => colour !== undefined);

const swatchColours = (html: string): string[] =>
  [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/gu)].flatMap((button) =>
    [...(button[1] ?? "").matchAll(/<span[^>]*class="([^"]*size-2\.5[^"]*)"/gu)]
      .map((match) => FILLED_COLOUR.exec(match[1] ?? "")?.[0])
      .filter((colour): colour is string => colour !== undefined)
  );

const renderList = (
  selectedKey?: ContextBreakdown["categories"][number]["key"]
) =>
  renderToStaticMarkup(
    <ContextCategoryList
      breakdown={breakdown}
      maxTokens={100_000}
      onSelect={() => {}}
      unusedTokens={0}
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

    expect(countEmpty(html)).toBe(48);
    expect(filledColours(html)).toHaveLength(48);
  });

  test("leaves every square empty on an unused window", () => {
    const html = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={breakdown} usedPercent={0} />
    );

    expect(countEmpty(html)).toBe(96);
    expect(filledColours(html)).toHaveLength(0);
  });

  test("fills every square on a full window", () => {
    const html = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={breakdown} usedPercent={1} />
    );

    expect(countEmpty(html)).toBe(0);
    expect(filledColours(html)).toHaveLength(96);
  });

  test("keeps a square for a category under one percent", () => {
    const tiny: ContextBreakdown = {
      categories: [
        { items: [], key: "systemPrompt", share: 0.999, tokens: 99_900 },
        { items: [], key: "memory", share: 0.001, tokens: 100 },
      ],
      totalTokens: 100_000,
    };
    const html = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={tiny} usedPercent={1} />
    );

    // The 0.1% category still takes a square of its own colour.
    expect(filledColours(html)).toContain("bg-primary/30");
  });

  test("does not hardcode colours in the grid or swatches", () => {
    const grid = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={breakdown} usedPercent={1} />
    );
    const list = renderList();
    const hex = /#[0-9a-f]{3,8}/iu;

    expect({ grid: hex.test(grid), list: hex.test(list) }).toStrictEqual({
      grid: false,
      list: false,
    });
  });

  test("gives every category its fixed colour", () => {
    const categories = CONTEXT_BREAKDOWN_CATEGORY_KEYS.map((key) => ({
      items: [],
      key,
      share: 1 / 6,
      tokens: 1,
    }));
    const all: ContextBreakdown = { categories, totalTokens: 6 };
    const grid = renderToStaticMarkup(
      <ContextCompositionGrid breakdown={all} usedPercent={0.05} />
    );
    const list = renderToStaticMarkup(
      <ContextCategoryList
        breakdown={all}
        maxTokens={100_000}
        onSelect={() => {}}
        unusedTokens={0}
      />
    );

    expect({
      gridColours: filledColours(grid),
      swatches: swatchColours(list),
    }).toStrictEqual({
      gridColours: [
        "bg-muted-foreground/40",
        "bg-muted-foreground/70",
        "bg-chart-4/50",
        "bg-chart-4",
        "bg-primary/30",
        "bg-primary",
      ],
      swatches: [
        "bg-muted-foreground/40",
        "bg-muted-foreground/70",
        "bg-chart-4/50",
        "bg-chart-4",
        "bg-primary/30",
        "bg-primary",
      ],
    });
  });

  test("dims the other colours and leaves the empty squares alone", () => {
    const html = renderToStaticMarkup(
      <ContextCompositionGrid
        breakdown={breakdown}
        hoveredKey="tools"
        onHover={() => {}}
        usedPercent={1}
      />
    );

    expect(count(html, /opacity-40/gu)).toBeGreaterThan(0);
    // The unused squares keep their own tone.
    expect(html).not.toMatch(
      /bg-muted(?![\w-])[^"]*opacity-40|opacity-40[^"]*bg-muted(?![\w-])/u
    );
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
    // Each row carries its share of the window beside its count.
    expect(
      ["4%", "2%", "20%", "10%"].filter((row) => !panel.includes(row))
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

  test("dims every other row while the pointer names one", () => {
    const html = renderToStaticMarkup(
      <ContextCategoryList
        breakdown={breakdown}
        hoveredKey="contextFiles"
        maxTokens={100_000}
        onSelect={() => {}}
        selectedKey="tools"
        unusedTokens={0}
      />
    );

    expect(count(html, /opacity-40/gu)).toBe(5);
    // No row keeps a selected fill; the details alone mark the selection.
    expect(html).not.toMatch(/bg-muted(?!-)/u);
  });

  test("names a selected section by its job", () => {
    const panel = text(renderList("systemPrompt"));

    expect(panel).toContain("Core rules");
    expect(panel).toContain("Base instructions");
  });

  test("labels a small positive share as under one percent", () => {
    const tiny: ContextBreakdown = {
      categories: [{ items: [], key: "memory", share: 0.001, tokens: 50 }],
      totalTokens: 50,
    };
    const html = renderToStaticMarkup(
      <ContextCategoryList
        breakdown={tiny}
        maxTokens={100_000}
        onSelect={() => {}}
        unusedTokens={0}
      />
    );

    // React escapes the leading `<`, so the markup carries the entity.
    expect(html).toContain("&lt;1%");
  });

  test("closes the selected category when the panel says so", () => {
    const html = renderToStaticMarkup(
      <ContextCategoryList
        breakdown={breakdown}
        maxTokens={100_000}
        onSelect={() => {}}
        open={false}
        selectedKey="contextFiles"
        unusedTokens={0}
      />
    );
    const panel = text(html);

    expect(count(html, /aria-expanded="true"/gu)).toBe(0);
    expect(panel).toContain("Files");
    expect(panel).not.toContain("AGENTS.md");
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

  test("localizes per-scope memoryIndex items", async () => {
    const operatorItem = {
      kind: "memoryIndex" as const,
      name: "operator",
      share: 0.01,
      tokens: 100,
    };
    const projectItem = {
      kind: "memoryIndex" as const,
      name: "project",
      share: 0.02,
      tokens: 200,
    };

    await i18n.changeLanguage("en-US");
    expect(itemLabel(operatorItem, i18n.t)).toBe("Operator memory");
    expect(itemLabel(projectItem, i18n.t)).toBe("Project memory");

    await i18n.changeLanguage("zh-CN");
    expect(itemLabel(operatorItem, i18n.t)).toBe("操作者记忆");
    expect(itemLabel(projectItem, i18n.t)).toBe("项目记忆");

    await i18n.changeLanguage("en-US");
  });
});
