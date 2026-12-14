import type { ModelMessage } from "ai";
import { describe, expect, test } from "vitest";

import { retainedSkillBlocks } from "../../src/compaction/retained-skills.js";

const block = (name: string, body = "step") =>
  `<skill_content name="${name}">\n${body}\n</skill_content>`;

const toolResult = (name: string, value: string): ModelMessage => ({
  role: "tool",
  content: [
    {
      type: "tool-result",
      toolCallId: `call-${name}`,
      toolName: "load-skill",
      output: { type: "text", value },
    },
  ],
});

describe(retainedSkillBlocks, () => {
  test("should take a block out of a tool result", () => {
    const { blocks } = retainedSkillBlocks([toolResult("tdd", block("tdd"))]);

    expect(blocks).toStrictEqual([block("tdd")]);
  });

  test("should take a block out of an earlier checkpoint", () => {
    const checkpoint: ModelMessage = {
      role: "user",
      content: [
        "<compacted-summary>",
        "Earlier work.",
        "</compacted-summary>",
        "<retained-skills>",
        "These skills are still in force.",
        block("tdd"),
        "</retained-skills>",
      ].join("\n"),
    };

    const { blocks } = retainedSkillBlocks([checkpoint]);

    expect(blocks).toStrictEqual([block("tdd")]);
  });

  test("should take a block out of a result reprojected from storage", () => {
    // This is the shape production sends: the output went to storage and came
    // back as JSON, with the instruction one level down.
    const stored: ModelMessage = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-stored",
          toolName: "load-skill",
          output: {
            type: "json",
            value: { output: block("tdd"), code: "ok" },
          },
        },
      ],
    };

    const { blocks } = retainedSkillBlocks([stored]);

    expect(blocks).toStrictEqual([block("tdd")]);
  });

  test("should keep one block per name", () => {
    const { blocks } = retainedSkillBlocks([
      toolResult("a", block("tdd")),
      toolResult("b", block("tdd", "newer")),
    ]);

    expect(blocks).toStrictEqual([block("tdd", "newer")]);
  });

  test("should leave out a block the pruner cut", () => {
    const cut = `<skill_content name="tdd">\nstart\n\n[... tool result middle pruned ...]\n\nend\n</skill_content>`;

    expect(retainedSkillBlocks([toolResult("tdd", cut)]).blocks).toStrictEqual(
      []
    );
  });

  test("should say how many blocks it left out", () => {
    const messages = ["a", "b", "c", "d", "e", "f"].map((name) =>
      toolResult(name, block(name))
    );

    const { blocks, omitted } = retainedSkillBlocks(messages);

    expect(blocks).toHaveLength(4);
    expect(omitted).toBe(2);
  });
});
