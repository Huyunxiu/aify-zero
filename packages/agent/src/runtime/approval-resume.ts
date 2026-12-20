import type {
  AgentTurn,
  TextStreamToolApprovalResponseEvent,
} from "@workspace/agent-client";
import {
  addToolApprovalResponse,
  findToolApprovalRequests,
} from "@workspace/agent-client";

import type { AgentStore } from "../storage";
import type { AgentToolSet } from "../types";
import { AgentRunnerError } from "./errors";

type ApprovalStore = Pick<AgentStore, "updateTurn" | "appendAction">;

/** The tool call an approval belongs to; its answer is recorded against that call. */
function toolCallIdOfApproval(
  turns: readonly AgentTurn<AgentToolSet>[],
  approvalId: string
): string | undefined {
  for (const turn of turns) {
    for (const step of turn.content) {
      for (const part of step.content as readonly {
        type?: string;
        toolCallId?: string;
        approval?: { id?: string };
      }[]) {
        if (part.approval?.id === approvalId) {
          return part.toolCallId;
        }
      }
    }
  }

  return undefined;
}

export type SettleApprovalAnswersInput = {
  store: ApprovalStore;
  sessionId: string;
  /** The turns the answers change in place. */
  turns: AgentTurn<AgentToolSet>[];
  events: readonly TextStreamToolApprovalResponseEvent[];
  /** When this click was answered; the action and its events share one clock. */
  at: number;
  /**
   * Whether a partial answer records its action too. The main runner records
   * only a complete answer; the supervisor records every answer.
   */
  recordActionWhenHeld?: boolean;
  /** Reject a changed turn that has no row in this session (the fork case). */
  requireChangedTurns?: boolean;
  /** Work between the in-memory answer and the write, such as resuming a host. */
  beforeWrite?: (openApprovals: number) => Promise<void> | void;
  /** Work after the turns are written and before a recorded action, such as remembering the model. */
  beforeAction?: () => Promise<void> | void;
  /** Release work from `beforeWrite` when the write fails. */
  onWriteError?: (error: unknown) => Promise<void> | void;
};

export type ApprovalDecision = {
  callId: string;
  decision: "approved" | "denied";
};

export type SettleApprovalAnswersResult = {
  openApprovals: number;
  decisions: ApprovalDecision[];
};

/**
 * Write a person's approval answers back to their turns and record the action.
 *
 * Both the main runner's `resume` and the subagent supervisor's
 * `respondApproval` use this path. They differ only in whether a partial answer
 * records an action and what work runs before the write.
 */
export async function settleApprovalAnswers(
  input: SettleApprovalAnswersInput
): Promise<SettleApprovalAnswersResult> {
  const changedTurns = addToolApprovalResponse(input.turns, [...input.events]);
  const open = findToolApprovalRequests(input.turns).length;

  await input.beforeWrite?.(open);

  const stepIds = new Set(input.events.map((event) => event.stepId));
  const decisions: ApprovalDecision[] = input.events.map((event) => ({
    callId:
      toolCallIdOfApproval(input.turns, event.approvalId) ?? event.approvalId,
    decision: event.approved ? "approved" : "denied",
  }));
  try {
    for (const turn of changedTurns) {
      const changed = await input.store.updateTurn(
        input.sessionId,
        turn.id,
        turn,
        { stepIds }
      );
      if (input.requireChangedTurns === true && changed === 0) {
        throw new AgentRunnerError("TURN_NOT_FOUND", {
          sessionId: input.sessionId,
          turnId: turn.id,
        });
      }
    }

    if (open === 0 || input.recordActionWhenHeld === true) {
      await input.beforeAction?.();
      const [first] = input.events;
      await input.store.appendAction({
        sessionId: input.sessionId,
        action: { kind: "approve", decisions },
        at: input.at,
        ...(first === undefined
          ? {}
          : { turnId: first.turnId, stepId: first.stepId }),
      });
    }
  } catch (error) {
    await input.onWriteError?.(error);
    throw error;
  }

  return { openApprovals: open, decisions };
}
