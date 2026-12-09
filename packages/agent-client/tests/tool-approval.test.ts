import type { ToolSet } from "ai";
import { describe, expect, test } from "vitest";

import {
  addToolApprovalResponse,
  findPendingApprovals,
  heldApprovalTurn,
} from "../src/tool-approval";
import type {
  AgentAssistantTurn,
  AgentStaticToolPart,
  AgentTurn,
  TextStreamToolApprovalResponseEvent,
} from "../src/types";

/**
 * A held turn: one assistant step with a call waiting on the user. The request
 * carries a descriptor and a reason so a case can check that answering keeps
 * them, rather than rebuilding the approval from the response alone.
 */
const heldTurns = (): AgentTurn[] =>
  [
    {
      id: "turn-1",
      type: "assistant",
      createdAt: 1,
      status: "wait_review",
      content: [
        {
          id: "step-1",
          type: "assistant",
          model: "test-model",
          createdAt: 1,
          status: "done",
          content: [
            {
              type: "tool-echo",
              toolCallId: "call-1",
              rawInput: "",
              state: "approval-requested",
              input: {},
              approval: {
                id: "ap-1",
                createdAt: 1,
                descriptor: { kind: "write" },
                requestReason: "needs review",
              },
            },
          ],
        },
      ],
    },
  ] as unknown as AgentTurn[];

const heldPart = (turns: AgentTurn[]): AgentStaticToolPart => {
  const turn = turns[0] as AgentAssistantTurn<ToolSet>;
  return turn.content[0]!.content[0] as AgentStaticToolPart;
};

const answer = (
  overrides: Partial<TextStreamToolApprovalResponseEvent> = {}
): TextStreamToolApprovalResponseEvent => ({
  type: "tool.approval-response",
  id: "call-1",
  approvalId: "ap-1",
  approved: true,
  turnId: "turn-1",
  stepId: "step-1",
  createdAt: 2,
  ...overrides,
});

describe(addToolApprovalResponse, () => {
  test("keeps the answer's data on the approval", () => {
    const turns = heldTurns();

    const changed = addToolApprovalResponse(turns, [
      answer({ data: { scope: "session" } }),
    ]);

    expect(changed).toStrictEqual([turns[0]]);

    const part = heldPart(turns);
    expect(part.state).toBe("approval-responded");
    expect(part.approval).toMatchObject({
      id: "ap-1",
      approved: true,
      approvedAt: 2,
      descriptor: { kind: "write" },
      requestReason: "needs review",
      data: { scope: "session" },
    });
  });

  test("leaves data off an answer that carries none", () => {
    const turns = heldTurns();

    addToolApprovalResponse(turns, [answer()]);

    const part = heldPart(turns);
    expect(part.state).toBe("approval-responded");
    expect(part.approval).not.toHaveProperty("data");
  });
});

describe(heldApprovalTurn, () => {
  test("continues the held head turn", () => {
    const turns = heldTurns();
    addToolApprovalResponse(turns, [answer()]);

    expect(heldApprovalTurn(turns)?.id).toBe("turn-1");
  });

  test("starts a new turn when the answered call belongs to an earlier turn", () => {
    const answered = heldTurns();
    addToolApprovalResponse(answered, [answer()]);
    const turns: AgentTurn[] = [
      ...answered.map((turn) => ({ ...turn, status: "aborted" as const })),
      ...heldTurns().map((turn) => ({
        ...turn,
        id: "turn-2",
        status: "done" as const,
      })),
    ];

    // The answered call is history. Rewriting it would change what a session
    // that reads that turn has already seen.
    expect(heldApprovalTurn(turns)).toBeNull();
  });

  test("starts a new turn when only an earlier turn holds the answer", () => {
    const answered = heldTurns();
    addToolApprovalResponse(answered, [answer()]);
    const turns: AgentTurn[] = [
      ...answered.map((turn) => ({ ...turn, id: "turn-1" })),
      ...heldTurns().map((turn) => ({ ...turn, id: "turn-2" })),
    ];

    // The head waits for review, but its own call is still unanswered. The
    // answered call sits in a turn that ended, and that turn stays as it is.
    expect(heldApprovalTurn(turns)).toBeNull();
  });

  test("starts a new turn when the head is not waiting for review", () => {
    const turns = heldTurns();
    addToolApprovalResponse(turns, [answer()]);
    turns[0] = { ...turns[0]!, status: "done" };

    expect(heldApprovalTurn(turns)).toBeNull();
  });
});

describe(findPendingApprovals, () => {
  test("names the held Turn and Step of every open call", () => {
    expect(findPendingApprovals(heldTurns())).toStrictEqual([
      {
        approvalId: "ap-1",
        createdAt: 1,
        inputText: "{}",
        requestReason: "needs review",
        stepId: "step-1",
        toolCallId: "call-1",
        toolName: "echo",
        turnId: "turn-1",
      },
    ]);
  });

  test("unwraps a routed call, so the reader sees the real Tool and input", () => {
    const turns = heldTurns();
    const part = heldPart(turns) as unknown as Record<string, unknown>;
    part.type = "tool-call-tool";
    part.input = { name: "svc__destroy", input: { id: "record-1" } };

    expect(findPendingApprovals(turns)).toStrictEqual([
      {
        approvalId: "ap-1",
        createdAt: 1,
        inputText: '{\n  "id": "record-1"\n}',
        requestReason: "needs review",
        stepId: "step-1",
        toolCallId: "call-1",
        toolName: "svc__destroy",
        turnId: "turn-1",
      },
    ]);
  });

  test("cuts an input at the limit, and says that it cut it", () => {
    const turns = heldTurns();
    const part = heldPart(turns) as unknown as Record<string, unknown>;
    const input = { body: "x".repeat(50_000) };
    part.input = input;

    const [approval] = findPendingApprovals(turns);

    // The reader gets the formatted JSON, cut at the limit.
    const formatted = JSON.stringify(input, null, 2);
    expect(approval?.inputTruncated).toBeTruthy();
    expect(approval?.inputText).toBe(`${formatted.slice(0, 2000)}…`);
  });

  test("keeps a whole character at the cut, never half of one", () => {
    const turns = heldTurns();
    const part = heldPart(turns) as unknown as Record<string, unknown>;
    // 1,991 units of JSON scaffolding, then a character of two units: the cut
    // lands inside it.
    part.input = { body: `${"x".repeat(1991)}😀${"y".repeat(100)}` };

    const [approval] = findPendingApprovals(turns);

    const cut = approval?.inputText.slice(0, -1) ?? "";
    expect(approval?.inputTruncated).toBeTruthy();
    // A lone high surrogate draws a broken glyph, so the cut must not end on one.
    expect(/[\uD800-\uDBFF]$/u.test(cut)).toBeFalsy();
  });

  test("finds the held call when a Turn was written after it", () => {
    const turns = heldTurns();
    // A stop and an answer rewrite the head Turn in place, so this is a guard:
    // a marker Turn after the head must not hide the question.
    turns.push({
      content: [],
      createdAt: 2,
      id: "turn-2",
      status: "done",
      type: "user",
    } as unknown as AgentTurn);

    expect(findPendingApprovals(turns)).toHaveLength(1);
  });

  test("reports nothing when every call is answered", () => {
    const turns = heldTurns();
    addToolApprovalResponse(turns, [answer()]);

    expect(findPendingApprovals(turns)).toStrictEqual([]);
  });
});
