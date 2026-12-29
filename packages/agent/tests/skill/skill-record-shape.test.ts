import type { AgentTurn } from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { retainedSkillBlocks } from "../../src/compaction/retained-skills.js";
import { messageTexts, toolResultText } from "../../src/skill/format.js";
import type { AgentToolSet } from "../../src/types.js";
import { convertAgentTurnToModalMessage } from "../../src/utils/convert-to-model-message.js";

const BLOCK =
  '<skill_content name="tdd">\n# TDD\n\nWrite the test first.\n</skill_content>';

/**
 * One finished `load-skill` call, built the way a session stores it.
 *
 * The output is the tool's own result — `{ code, output, metadata }` — not the
 * text the model reads. The projection decides the rest, and a case that
 * restated the projected shape would only agree with itself.
 */
const turnWithLoad = (block: string): AgentTurn<AgentToolSet>[] =>
  [
    {
      id: "turn-1",
      type: "assistant",
      createdAt: 1000,
      status: "done",
      content: [
        {
          id: "step-1",
          type: "assistant",
          request: unrecordedRequestOf("test-model"),
          createdAt: 1000,
          status: "done",
          content: [
            {
              type: "tool-load-skill",
              toolCallId: "call-1",
              rawInput: '{"skill":"tdd"}',
              input: { skill: "tdd" },
              state: "output-available",
              output: {
                code: "ok",
                output: block,
                metadata: { type: "file", filepath: "/skills/tdd/SKILL.md" },
              },
            },
          ],
        },
      ],
    },
  ] as AgentTurn<AgentToolSet>[];

describe("a skill read back from storage", () => {
  test("should reach the retention check as a block", async () => {
    const messages = await convertAgentTurnToModalMessage(turnWithLoad(BLOCK));

    expect(retainedSkillBlocks(messages).blocks).toStrictEqual([BLOCK]);
  });

  test("should reach the text reader as a block", async () => {
    const messages = await convertAgentTurnToModalMessage(turnWithLoad(BLOCK));
    const toolMessage = messages.find((message) => message.role === "tool");

    expect(toolMessage).toBeDefined();
    if (!toolMessage) {
      throw new Error("expected a tool message");
    }
    expect(messageTexts(toolMessage)).toStrictEqual([BLOCK]);
  });

  test("should keep the envelope out of the text the model reads", async () => {
    const messages = await convertAgentTurnToModalMessage(turnWithLoad(BLOCK));
    const toolMessage = messages.find((message) => message.role === "tool");
    if (!toolMessage) {
      throw new Error("expected a tool message");
    }
    const [part] = toolMessage.content;

    expect(part?.type).toBe("tool-result");
    expect(
      part?.type === "tool-result" ? toolResultText(part) : undefined
    ).toBe(BLOCK);
  });
});
