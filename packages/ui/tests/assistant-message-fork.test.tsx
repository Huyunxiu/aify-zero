import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentToolSet,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { AssistantMessage } from "../src/blocks/assistant-message";
import "../src/i18n";

vi.mock(import("../src/hooks/use-subagent-address"), () => ({
  useSubagentAddress: () => ({
    selectedSubagentSessionId: undefined,
    select: () => {},
    clear: () => {},
  }),
}));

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

const toolWithSubagentTurn = (): AgentAssistantTurn<AgentToolSet> => ({
  id: "turn-sub",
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
        {
          type: "tool-create-subagent",
          toolCallId: "call-sub",
          rawInput: "",
          state: "output-available",
          input: {
            subagent_type: "explore",
            description: "Inspect UI blocks",
            prompt: "Inspect UI blocks",
          },
          output: {
            code: "ok",
            output: "started",
            metadata: { sessionId: "child-1", status: "running" },
          },
        },
        {
          type: "text",
          text: "Subagent launched.",
          createdAt: 2,
          state: "done",
        },
      ],
    } as AgentAssistantStep<AgentToolSet>,
  ],
});

const heldToolTurn = (): AgentAssistantTurn<AgentToolSet> => ({
  id: "turn-held",
  type: "assistant",
  createdAt: 1,
  status: "wait_review",
  content: [
    {
      id: "step-1",
      type: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 1,
      status: "done",
      content: [
        {
          type: "tool-bash",
          toolCallId: "call-bash",
          rawInput: "",
          state: "approval-requested",
          input: { command: "ls" },
          approval: { id: "ap-1", createdAt: 1 },
        },
      ],
    } as AgentAssistantStep<AgentToolSet>,
  ],
});

const toolOnlySettledTurn = (): AgentAssistantTurn<AgentToolSet> => ({
  id: "turn-steered",
  type: "assistant",
  createdAt: 1,
  completedAt: 6001,
  status: "done",
  content: [
    {
      id: "step-1",
      type: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 1,
      status: "done",
      content: [
        {
          type: "tool-glob",
          toolCallId: "call-glob",
          rawInput: "",
          state: "output-available",
          input: { pattern: "*.ts", limit: 50 },
          output: {
            code: "ok",
            output: "a.ts",
            metadata: {
              count: 1,
              path: ".",
              truncatedByBytes: false,
              truncatedByLines: false,
              exitCode: 0,
            },
          },
        },
      ],
    } satisfies AgentAssistantStep<AgentToolSet>,
  ],
});

const turnUsage = {
  inputTokenDetails: {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    noCacheTokens: 60,
  },
  inputTokens: 60,
  outputTokenDetails: { reasoningTokens: 0, textTokens: 40 },
  outputTokens: 40,
  totalTokens: 100,
};

const turnPerformance = {
  durationMs: 1000,
  modelTimeMs: 900,
  stepCount: 1,
  toolTimeMs: 0,
};

/** A settled answer that reports what it spent. */
const settledUsageTurn = (): AgentAssistantTurn<AgentToolSet> => ({
  ...answerTurn(),
  completedAt: 1000,
  performance: turnPerformance,
  usage: turnUsage,
});

/** A settled turn that called a tool and wrote no answer. */
const toolOnlyUsageTurn = (): AgentAssistantTurn<AgentToolSet> => ({
  ...toolOnlySettledTurn(),
  performance: turnPerformance,
  usage: turnUsage,
});

/** A turn that is still streaming, with a running total no reader may see. */
const streamingUsageTurn = (): AgentAssistantTurn<AgentToolSet> => ({
  ...answerTurn(),
  status: "streaming",
  usage: turnUsage,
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
  test("names the fork control and omits chain header on a plain-text reply", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage onFork={() => {}} turn={answerTurn()} />
    );

    expect(buttonNames(html)).toStrictEqual(["Copy to clipboard", "Fork"]);
    expect(html).not.toContain("aria-expanded=");
    expect(html).toContain("The answer.");
  });
});

describe("the token button of a settled turn", () => {
  test("sits to the right of Copy and Fork", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage onFork={() => {}} turn={settledUsageTurn()} />
    );

    expect(buttonNames(html)).toStrictEqual([
      "Copy to clipboard",
      "Fork",
      "Token usage of this turn",
    ]);
  });

  test("is the only action on a settled tool-only turn", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage onFork={() => {}} turn={toolOnlyUsageTurn()} />
    );

    expect(buttonNames(html)).toStrictEqual(["Token usage of this turn"]);
  });

  test("is absent while the turn still streams", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage onFork={() => {}} turn={streamingUsageTurn()} />
    );

    expect(buttonNames(html)).not.toContain("Token usage of this turn");
  });

  test("is absent when the turn reports no usage", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage onFork={() => {}} turn={answerTurn()} />
    );

    expect(buttonNames(html)).toStrictEqual(["Copy to clipboard", "Fork"]);
  });
});

describe("IM transcript rules in AssistantMessage", () => {
  test("starts tool chain collapsed and surfaces started subagent card with live status", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage
        subagentStatuses={{ "child-1": "done" }}
        turn={toolWithSubagentTurn()}
      />
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Inspect UI blocks");
    expect(html).toContain('aria-label="Done"');
    expect(html).toContain("Subagent launched.");
  });

  test("surfaces pending approval outside collapsed chain", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage
        onRespondToolApproval={() => {}}
        turn={heldToolTurn()}
      />
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Awaiting review");
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
  });

  test("omits answer and copy/fork actions on a tool-only turn settled by steering", () => {
    const html = renderToStaticMarkup(
      <AssistantMessage onFork={() => {}} turn={toolOnlySettledTurn()} />
    );
    // The duration sits in its own span, so read the markup as text.
    const text = html.replaceAll(/<[^>]*>/gu, "");

    expect(text).toContain("Worked for 6s");
    expect(text).not.toContain("Finished");
    expect(text).not.toContain("1 tool");
    expect(buttonNames(html)).toStrictEqual([]);
  });

  test("places elapsed duration on the left next to Working while keeping active step summary", () => {
    const runningTurn: AgentAssistantTurn<AgentToolSet> = {
      id: "turn-running",
      type: "assistant",
      createdAt: 1000,
      status: "streaming",
      content: [
        {
          id: "step-running",
          type: "assistant",
          request: unrecordedRequestOf("test-model"),
          createdAt: 1000,
          status: "streaming",
          content: [
            {
              type: "tool-read-file",
              toolCallId: "call-read",
              rawInput: "",
              state: "input-available",
              input: { path: "docs/notes.md" },
            },
          ],
        } as AgentAssistantStep<AgentToolSet>,
      ],
    };
    const html = renderToStaticMarkup(<AssistantMessage turn={runningTurn} />);

    expect(html).toContain("Working");
    expect(html).toContain("Read notes.md");
    expect(html).not.toContain("ml-auto");
    // Markup read as text: the heading, then a duration, then the active step
    // summary. A missing timer leaves no digits between the heading and the
    // summary.
    const text = html.replaceAll(/<[^>]*>/gu, "");
    expect(text).toMatch(/^Working\d[^]*Read notes\.md$/u);
  });

  test("aligns plain-text reply column with the avatar only when no chain header renders", () => {
    const plainHtml = renderToStaticMarkup(
      <AssistantMessage turn={answerTurn()} />
    );
    const toolHtml = renderToStaticMarkup(
      <AssistantMessage turn={toolOnlySettledTurn()} />
    );

    expect(plainHtml).toContain("flex-col gap-3 pt-1");
    expect(toolHtml).not.toContain("flex-col gap-3 pt-1");
  });
});
