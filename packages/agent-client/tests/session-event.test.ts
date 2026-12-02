import { describe, expect, test } from "vitest";

import {
  applyStepSummaryDelta,
  emptyTurnSummary,
  summarizeTurn,
  unrecordedRequestOf,
} from "../src/session-event.js";
import type { AgentAssistantStep, AgentTurn } from "../src/types.js";

const makeAssistantStep = (
  id: string,
  content: AgentAssistantStep<any>["content"]
): AgentAssistantStep<any> => ({
  id,
  type: "assistant",
  createdAt: 100,
  completedAt: 200,
  status: "done",
  request: unrecordedRequestOf("test-model"),
  content,
});

describe("TurnSummary incremental delta and reduction", () => {
  test("plain-text reply has hasChain false and points answerStepSeq to step 0", () => {
    const turn: AgentTurn = {
      id: "a1",
      type: "assistant",
      createdAt: 100,
      status: "done",
      content: [
        makeAssistantStep("s0", [
          { type: "text", text: "Hello!", state: "done", createdAt: 100 },
        ]),
      ],
    };

    expect(summarizeTurn(turn)).toStrictEqual({
      stepCount: 1,
      hasChain: false,
      toolCount: 0,
      failedToolCount: 0,
      awaitingApprovalCount: 0,
      changedFiles: [],
      textPartCount: 1,
      chainPartCount: 0,
      answerStepSeq: 0,
      subagentStepSeqs: [],
      pendingStepSeqs: [],
      startedSubagentIds: [],
      startedJobIds: [],
    });
  });

  test("tracks tools, failures, changed files, subagents, pending approvals, and updates cleanly on rewrite", () => {
    const step0 = makeAssistantStep("s0", [
      { type: "reasoning", text: "thinking", state: "done", createdAt: 100 },
      {
        type: "tool-edit-file",
        toolCallId: "tc-edit",
        rawInput: "{}",
        state: "output-available",
        input: { path: "src/app.ts" },
        output: { output: "ok", code: "ok" },
      },
      {
        type: "tool-bash",
        toolCallId: "tc-bash",
        rawInput: "{}",
        state: "output-error",
        input: { command: "false" },
        errorText: "exit 1",
      },
    ]);

    const step1Pending = makeAssistantStep("s1", [
      {
        type: "tool-create-subagent",
        toolCallId: "tc-sub",
        rawInput: "{}",
        state: "output-available",
        input: {
          subagent_type: "research",
          description: "Check docs",
          prompt: "go",
        },
        output: {
          output: "started",
          code: "ok",
          metadata: { status: "started", name: "AGENT-1", sessionId: "sub-1" },
        },
      },
      {
        type: "tool-write-file",
        toolCallId: "tc-write",
        rawInput: "{}",
        state: "approval-requested",
        input: { path: "src/new.ts", content: "x" },
        approval: { id: "apr-1", createdAt: 150 },
      },
    ]);

    const step1Resolved = makeAssistantStep("s1", [
      step1Pending.content[0]!,
      {
        type: "tool-write-file",
        toolCallId: "tc-write",
        rawInput: "{}",
        state: "output-available",
        input: { path: "src/new.ts", content: "x" },
        output: { output: "written", code: "ok" },
        approval: {
          id: "apr-1",
          approved: true,
          createdAt: 150,
          approvedAt: 160,
        },
      },
    ]);

    const step2Answer = makeAssistantStep("s2", [
      { type: "text", text: "All done.", state: "done", createdAt: 180 },
    ]);

    let summary = emptyTurnSummary();
    summary = applyStepSummaryDelta(summary, 0, undefined, step0);
    summary = applyStepSummaryDelta(summary, 1, undefined, step1Pending);

    expect(summary).toStrictEqual({
      stepCount: 2,
      hasChain: true,
      toolCount: 4,
      failedToolCount: 1,
      awaitingApprovalCount: 1,
      changedFiles: ["src/app.ts", "src/new.ts"],
      textPartCount: 0,
      chainPartCount: 5,
      subagentStepSeqs: [1],
      pendingStepSeqs: [1],
      startedSubagentIds: ["sub-1"],
      startedJobIds: [],
    });

    // Rewriting step 1 clears pending approval without double-counting steps or tools.
    summary = applyStepSummaryDelta(summary, 1, step1Pending, step1Resolved);
    summary = applyStepSummaryDelta(summary, 2, undefined, step2Answer);

    const expected = summarizeTurn({
      id: "a2",
      type: "assistant",
      createdAt: 100,
      status: "done",
      content: [step0, step1Resolved, step2Answer],
    });

    expect(summary).toStrictEqual(expected);
    expect(summary).toStrictEqual({
      stepCount: 3,
      hasChain: true,
      toolCount: 4,
      failedToolCount: 1,
      awaitingApprovalCount: 0,
      changedFiles: ["src/app.ts", "src/new.ts"],
      textPartCount: 1,
      chainPartCount: 5,
      answerStepSeq: 2,
      subagentStepSeqs: [1],
      pendingStepSeqs: [],
      startedSubagentIds: ["sub-1"],
      startedJobIds: [],
    });
  });

  test("marks hasChain true when an assistant turn has multiple text parts without tools", () => {
    const turn: AgentTurn = {
      id: "a3",
      type: "assistant",
      createdAt: 100,
      status: "done",
      content: [
        makeAssistantStep("s0", [
          { type: "text", text: "First note", state: "done", createdAt: 100 },
        ]),
        makeAssistantStep("s1", [
          { type: "text", text: "Final reply", state: "done", createdAt: 110 },
        ]),
      ],
    };

    const summary = summarizeTurn(turn);
    expect(summary.hasChain).toBeTruthy();
    expect(summary.answerStepSeq).toBe(1);
    expect(summary.textPartCount).toBe(2);
  });
});
