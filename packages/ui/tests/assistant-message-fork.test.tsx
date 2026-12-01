import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentToolSet,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { AssistantMessage } from "../src/blocks/assistant-message";

/** One finished answer: the only turn that draws the fork control. */
const answerTurn = (): AgentAssistantTurn<AgentToolSet> => ({
  id: "turn-1",
  type: "assistant",
  createdAt: 1,
  status: "done",
  content: [
    {
      id: "step-1",
      type: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 1,
      status: "done",
      content: [
        { type: "text", text: "The answer.", createdAt: 1, state: "done" },
      ],
    } satisfies AgentAssistantStep<AgentToolSet>,
  ],
});

/**
 * The accessible names of the buttons, in the order the turn draws them.
 *
 * These tests render a block to static markup, so there is no DOM to query. A
 * screen reader and a role query both read the name from this attribute, so
 * the name is the seam and the markup is only how this test reaches it.
 */
const buttonNames = (html: string): string[] =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/gu)].map(
    (match) => match[1] ?? ""
  );

describe("the action row of an answer", () => {
  test("names the fork control, so a role query can find it", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage onFork={() => {}} turn={answerTurn()} />
    );

    expect(buttonNames(html)).toStrictEqual(["Copy to clipboard", "Fork"]);
  });
});
