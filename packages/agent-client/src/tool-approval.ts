import { isAgentToolPart } from "./types";
import type {
  AgentToolPart,
  AgentTurn,
  TextStreamToolApprovalResponseEvent,
} from "./types";

export function findToolApprovalRequests(turns: AgentTurn[]) {
  const turn = turns.findLast((e) => e.type === "assistant");
  if (!turn) {
    return [];
  }

  const parts: AgentToolPart[] = [];

  for (const step of turn.content) {
    for (const part of step.content) {
      if (isAgentToolPart(part) && part.state === "approval-requested") {
        parts.push(part);
      }
    }
  }

  return parts;
}

export function findToolPartByToolCallId(
  turns: AgentTurn[],
  toolCallId: string | undefined
) {
  if (!toolCallId) {
    return null;
  }

  for (const turn of turns) {
    for (const step of turn.content) {
      for (const part of step.content) {
        if (isAgentToolPart(part) && part.toolCallId === toolCallId) {
          return { turn, step, part };
        }
      }
    }
  }

  return null;
}

/** One answered call, with the step that holds its answer. */
export type AnsweredCall = {
  stepId: string;
  part: AgentToolPart;
};

/**
 * The calls of one turn that a person answered, and that the tool has not run.
 *
 * The answer lands on the step, and executing it takes the next run. So this is the
 * set of calls one run was given the right to make and did not make. `approved`
 * tells the two endings apart: an approved call still has to run, while a denial
 * runs nothing and only has to reach the turn's history.
 */
export function answeredPendingCalls(turn: AgentTurn): AnsweredCall[] {
  const calls: AnsweredCall[] = [];

  for (const step of turn.content) {
    for (const part of step.content) {
      if (isAgentToolPart(part) && part.state === "approval-responded") {
        calls.push({ part, stepId: step.id });
      }
    }
  }

  return calls;
}

/** Whether one turn is still holding an approved call that has not run. */
export function holdsApprovedPendingCall(turn: AgentTurn): boolean {
  return answeredPendingCalls(turn).some(
    ({ part }) => part.approval?.approved === true
  );
}

/**
 * The first turn of a branch that holds an answered call the tool has not run.
 *
 * It reads the whole branch, not the head: a compaction check asks whether any
 * turn is still waiting before it cuts, and a cut must not pass one.
 */
export function findTurnWithoutToolResult(
  turns: AgentTurn[]
): AgentTurn | null {
  return turns.find((turn) => answeredPendingCalls(turn).length > 0) ?? null;
}

/**
 * The turn a run continues, when the head of the branch is still waiting for
 * review and holds an answered call that has not run.
 *
 * Only the head is a candidate. A turn that ended earlier is history: no new run
 * writes it, or a session that reads that turn would see its past change.
 */
export function heldApprovalTurn(turns: AgentTurn[]): AgentTurn | null {
  const head = turns.at(-1);
  if (head?.type !== "assistant" || head.status !== "wait_review") {
    return null;
  }

  return answeredPendingCalls(head).length > 0 ? head : null;
}

export function addToolApprovalResponse(
  turns: AgentTurn[],
  approvals?: TextStreamToolApprovalResponseEvent[]
): AgentTurn[] {
  if (!approvals?.length || !turns.length) {
    return [];
  }

  const changedTurns: AgentTurn[] = [];
  for (const approval of approvals) {
    const turn = turns.find((e) => e.id === approval.turnId);
    if (!turn) {
      continue;
    }

    const step = turn.content.find((e) => e.id === approval.stepId);
    if (!step) {
      continue;
    }

    const part = step.content.find(
      (e) =>
        isAgentToolPart(e) &&
        e.state === "approval-requested" &&
        e.approval.id === approval.approvalId
    ) as AgentToolPart | undefined;
    if (!part) {
      continue;
    }

    part.state = "approval-responded";
    part.approval = {
      ...(part.approval ?? {
        id: approval.approvalId,
        createdAt: approval.createdAt,
      }),
      id: approval.approvalId,
      approved: approval.approved,
      approvedAt: approval.createdAt,
      ...(approval.reason ? { reason: approval.reason } : {}),
      ...(approval.data ? { data: approval.data } : {}),
    };
    if (approval.providerExecuted) {
      part.providerExecuted = approval.providerExecuted;
    }
    if (approval.providerMetadata) {
      part.callProviderMetadata = approval.providerMetadata;
    }

    if (!changedTurns.includes(turn)) {
      changedTurns.push(turn);
    }
  }

  return changedTurns;
}
