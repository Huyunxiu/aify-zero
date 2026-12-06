import type { ModelMessage } from "ai";
import { describe, expect, test } from "vitest";

import { computeContextBreakdown } from "../../src/context-breakdown/index.js";
import type { ContextBreakdownSection } from "../../src/context-breakdown/index.js";

/** A section as the request stored it: its id and its rendered text. */
const section = (id: string, text: string): ContextBreakdownSection => ({
  id,
  text,
});

/** Join the blocks the way the prompt writer does. */
const promptOf = (base: string, sections: readonly ContextBreakdownSection[]) =>
  [base, ...sections.map((entry) => entry.text)]
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .join("\n\n");

/** The tools JSON as `serializeDeclaredTools` writes it. */
const toolsJson = (
  tools: readonly { name: string; description?: string }[]
): string =>
  JSON.stringify(
    tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: { type: "object" },
    })),
    null,
    2
  );

const categoryOf = (
  breakdown: NonNullable<ReturnType<typeof computeContextBreakdown>>,
  key: string
) => breakdown.categories.find((category) => category.key === key);

const itemsOf = (
  breakdown: NonNullable<ReturnType<typeof computeContextBreakdown>>,
  key: string
) => categoryOf(breakdown, key)?.items ?? [];

describe("the Context Breakdown", () => {
  const skillsIndex = section(
    "filesystem-skills:skills",
    "## Available Skills\n\nA description is a summary.\n\n- **alpha**: Does alpha.\n- **beta**: Does beta."
  );
  const contextFiles = section(
    "filesystem-context:context",
    '## Project instructions\n\n<project_instructions path="/project/AGENTS.md">\nUse tabs.\n</project_instructions>\n\n<project_instructions path="/project/CLAUDE.md">\nPrefer small files.\n</project_instructions>'
  );
  const rules = section(
    "core-instructions:rules",
    "## How to work\n\n- Read first."
  );
  const environment = section("environment:environment", "You run on macOS.");
  const toolCatalog = section("tool-catalog", "Search the catalog.");
  const sections = [rules, environment, contextFiles, skillsIndex, toolCatalog];
  const base = "You are the assistant.";

  const messages: ModelMessage[] = [
    {
      role: "user",
      content: [
        { type: "text", text: "Fix the build." },
        {
          type: "file",
          mediaType: "application/pdf",
          data: { type: "url", url: new URL("https://example.test/spec.pdf") },
        },
      ],
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "I will read the skill." },
        { type: "reasoning", text: "The task needs the alpha skill." },
        {
          type: "tool-call",
          toolCallId: "call-skill",
          toolName: "load-skill",
          input: { skill: "alpha" },
        },
        {
          type: "tool-call",
          toolCallId: "call-read",
          toolName: "read-file",
          input: { path: "src/index.ts" },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-skill",
          toolName: "load-skill",
          output: {
            type: "text",
            value:
              '<skill_content name="alpha">\nDo alpha well.\n</skill_content>',
          },
        },
        {
          type: "tool-result",
          toolCallId: "call-read",
          toolName: "read-file",
          output: {
            type: "content",
            value: [
              { type: "text", text: "export const value = 1;" },
              {
                type: "file",
                mediaType: "image/png",
                data: {
                  type: "data",
                  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
                },
              },
            ],
          },
        },
      ],
    },
  ];

  const compute = (
    overrides: Partial<Parameters<typeof computeContextBreakdown>[0]> = {}
  ) =>
    computeContextBreakdown({
      totalTokens: 1000,
      prompt: promptOf(base, sections),
      sections,
      declaredToolsJson: toolsJson([
        { name: "read-file" },
        { name: "github__create_issue" },
        { name: "github__list_repos" },
      ]),
      messages,
      hasCompactionSummary: false,
      ...overrides,
    });

  test("sums to the authoritative total at both levels", () => {
    const breakdown = compute();
    expect(breakdown).not.toBeNull();
    if (breakdown === null) {
      return;
    }

    expect(
      breakdown.categories.reduce((sum, category) => sum + category.tokens, 0)
    ).toBe(1000);
    for (const category of breakdown.categories) {
      expect(category.items.reduce((sum, item) => sum + item.tokens, 0)).toBe(
        category.tokens
      );
    }
    expect(
      breakdown.categories.reduce((sum, category) => sum + category.share, 0)
    ).toBeCloseTo(1, 10);
  });

  test("keeps a present category visible when its weight is under one percent", () => {
    const breakdown = compute({ totalTokens: 300 });

    // The raw weights put Messages far below one token of 300. A category that
    // holds leaves is not empty, so it keeps a token and stays on the list.
    expect(breakdown?.categories.map((category) => category.key)).toStrictEqual(
      ["systemPrompt", "contextFiles", "skills", "tools", "messages"]
    );
    expect(categoryOf(breakdown!, "messages")?.tokens).toBeGreaterThanOrEqual(
      1
    );
    expect(
      breakdown?.categories.reduce((sum, category) => sum + category.tokens, 0)
    ).toBe(300);
  });

  test("lists the categories in the fixed order and omits an empty one", () => {
    expect(compute()?.categories.map((category) => category.key)).toStrictEqual(
      ["systemPrompt", "contextFiles", "skills", "tools", "messages"]
    );

    const onlyPrompt = compute({
      prompt: base,
      sections: [],
      declaredToolsJson: "[]",
      messages: [],
    });
    expect(
      onlyPrompt?.categories.map((category) => category.key)
    ).toStrictEqual(["systemPrompt"]);
  });

  test("splits the System Prompt into the base and each built-in section", () => {
    const items = itemsOf(compute()!, "systemPrompt");

    expect(
      items
        .filter((item) => item.kind === "instructionsSection")
        .map((item) => item.name)
        .toSorted((left, right) => (left ?? "").localeCompare(right ?? ""))
    ).toStrictEqual(
      [
        "core-instructions:rules",
        "environment:environment",
        "tool-catalog",
      ].toSorted((left, right) => left.localeCompare(right))
    );
    expect(
      items.filter((item) => item.kind === "baseInstructions")
    ).toHaveLength(1);
    // The details read from the largest to the smallest.
    expect(items.map((item) => item.tokens)).toStrictEqual(
      items.map((item) => item.tokens).toSorted((left, right) => right - left)
    );
  });

  test("lists one Context Files item per loaded file", () => {
    const items = itemsOf(compute()!, "contextFiles");

    expect(
      items
        .map((item) => item.name)
        .toSorted((left, right) => (left ?? "").localeCompare(right ?? ""))
    ).toStrictEqual(
      ["/project/AGENTS.md", "/project/CLAUDE.md"].toSorted((left, right) =>
        left.localeCompare(right)
      )
    );
  });

  test("counts the skills index beside the skills actually loaded", () => {
    const items = itemsOf(compute()!, "skills");

    expect(items.find((item) => item.kind === "skillsIndex")?.count).toBe(2);
    expect(items.find((item) => item.kind === "loadedSkill")).toMatchObject({
      count: 1,
      name: "alpha",
    });
  });

  test("counts built-in tools apart from each directly declared MCP server", () => {
    const items = itemsOf(compute()!, "tools");

    expect(items.find((item) => item.kind === "builtinTools")?.count).toBe(1);
    expect(items.find((item) => item.kind === "mcpServer")).toMatchObject({
      count: 2,
      name: "github",
    });
  });

  test("splits the Messages into their kinds", () => {
    const items = itemsOf(compute()!, "messages");
    const kinds = items.map((item) => item.kind).toSorted();

    expect(kinds).toStrictEqual(
      [
        "assistantReplies",
        "attachments",
        "toolCalls",
        "userMessages",
      ].toSorted()
    );
  });

  test("keeps a load-skill call and its result out of Messages", () => {
    const onlySkill: ModelMessage[] = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-skill",
            toolName: "load-skill",
            input: { skill: "alpha" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-skill",
            toolName: "load-skill",
            output: { type: "text", value: "Loaded." },
          },
        ],
      },
    ];
    const breakdown = compute({ messages: onlySkill });
    expect(categoryOf(breakdown!, "messages")).toBeUndefined();
    expect(
      itemsOf(breakdown!, "skills").map((item) => item.kind)
    ).toStrictEqual(["skillsIndex", "loadedSkill"]);
  });

  test("leaves a failed load-skill in the tool activity", () => {
    const failed: ModelMessage[] = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-miss",
            toolName: "load-skill",
            input: { skill: "missing" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-miss",
            toolName: "load-skill",
            output: { type: "error-text", value: "Skill not found: missing" },
          },
        ],
      },
    ];
    const breakdown = compute({ messages: failed, sections: [] });

    expect(
      itemsOf(breakdown!, "messages").map((item) => item.kind)
    ).toStrictEqual(["toolCalls"]);
    expect(itemsOf(breakdown!, "skills")).toStrictEqual([]);
  });

  test("aggregates a skill that was loaded twice into one item", () => {
    const twice: ModelMessage[] = [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "load-skill",
            input: { skill: "alpha" },
          },
          {
            type: "tool-call",
            toolCallId: "call-2",
            toolName: "load-skill",
            input: { skill: "alpha" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-1",
            toolName: "load-skill",
            output: { type: "text", value: "Loaded once." },
          },
          {
            type: "tool-result",
            toolCallId: "call-2",
            toolName: "load-skill",
            output: { type: "text", value: "Loaded twice." },
          },
        ],
      },
    ];
    const breakdown = compute({ messages: twice, sections: [] });
    const loaded = itemsOf(breakdown!, "skills").filter(
      (item) => item.kind === "loadedSkill"
    );

    expect(loaded.map((item) => [item.name, item.count])).toStrictEqual([
      ["alpha", 2],
    ]);
  });

  test("reads a compaction checkpoint as the Compaction Summary", () => {
    const withCheckpoint: ModelMessage[] = [
      { role: "user", content: "Checkpoint: the earlier work." },
      { role: "user", content: "Now continue." },
    ];
    const breakdown = compute({
      hasCompactionSummary: true,
      messages: withCheckpoint,
      sections: [],
    });
    const kinds = itemsOf(breakdown!, "messages").map((item) => item.kind);

    expect(kinds).toContain("compactionSummary");
    expect(kinds).toContain("userMessages");
    expect(kinds.filter((kind) => kind === "userMessages")).toHaveLength(1);
  });

  test("returns null for a non-positive total", () => {
    expect(compute({ totalTokens: 0 })).toBeNull();
    expect(compute({ totalTokens: -1 })).toBeNull();
  });

  test("falls back cleanly on malformed tool JSON", () => {
    const breakdown = compute({ declaredToolsJson: "{ not json" });

    expect(breakdown).not.toBeNull();
    expect(categoryOf(breakdown!, "tools")).toBeUndefined();
  });

  test("drops a leaf whose estimate is zero", () => {
    const breakdown = compute({
      prompt: "",
      sections: [section("environment:environment", "")],
      declaredToolsJson: "[]",
      messages: [],
    });

    expect(breakdown).toBeNull();
  });
});
