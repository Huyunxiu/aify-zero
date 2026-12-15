import { readApprovalRequestDescriptor } from "./allow-rule";
import type { SubagentPendingApproval } from "./background-activity";
import { getToolName, isAgentToolPart, mergeExtensionBags } from "./types";
import type {
  AgentToolApprovalPending,
  AgentToolApprovalResolved,
  AgentToolPart,
  AgentTurn,
  TextStreamToolApprovalResponseEvent,
} from "./types";

/** A Tool part that waits for a person, with the rows that hold it. */
type HeldToolPart = Extract<AgentToolPart, { state: "approval-requested" }>;

/** One held call, with the Turn and Step rows that hold it. */
type HeldPart = {
  readonly turnId: string;
  readonly stepId: string;
  readonly part: HeldToolPart;
};

/**
 * Every call of the head assistant Turn that waits for a person.
 *
 * One walk feeds both readers below: the question itself, and the rows an
 * answer must land on. Two walks would be two chances to disagree.
 */
function heldParts(turns: AgentTurn[]): HeldPart[] {
  const turn = turns.findLast((candidate) => candidate.type === "assistant");
  if (!turn) {
    return [];
  }

  const held: HeldPart[] = [];

  for (const step of turn.content) {
    for (const part of step.content) {
      if (isAgentToolPart(part) && part.state === "approval-requested") {
        held.push({ part, stepId: step.id, turnId: turn.id });
      }
    }
  }

  return held;
}

export function findToolApprovalRequests(turns: AgentTurn[]) {
  return heldParts(turns).map((held) => held.part);
}

/**
 * The name of the Tool that routes a call to a Tool the model cannot see.
 *
 * The routing Tool's input names the real Tool and that Tool's input, so a
 * question about the routing Tool would hide what a person is deciding.
 */
const CATALOG_CALL_TOOL = "call-tool";

/**
 * The real Tool a routed call reaches, or the call itself when it is not routed.
 *
 * A surface that names the call reads it here, so the card and the bar name the
 * same Tool.
 */
export function readApprovalTarget(part: AgentToolPart): {
  toolName: string;
  input: unknown;
} {
  const toolName = getToolName(part);
  const { input } = part;

  if (toolName !== CATALOG_CALL_TOOL) {
    return { toolName, input };
  }

  if (
    typeof input === "object" &&
    input !== null &&
    typeof (input as { name?: unknown }).name === "string"
  ) {
    const routed = input as { name: string; input?: unknown };

    return { toolName: routed.name, input: routed.input ?? {} };
  }

  return { toolName, input };
}

/**
 * The most text one approval carries.
 *
 * The input travels in every activity event, and a reader decides from the
 * arguments, not from a whole file body that some Tool argument carries. The cut
 * is marked rather than silent, so a reader knows there is more.
 */
const APPROVAL_INPUT_LIMIT = 2000;

/**
 * A Tool input as the text a reader checks, cut when it is longer than the limit.
 *
 * The card and the bar cut a call the same way, so one long input cannot read
 * whole in one place and half in the other.
 */
export function formatApprovalInput(input: unknown): {
  readonly text: string;
  readonly truncated: boolean;
} {
  const text = typeof input === "string" ? input : stringifyInput(input);

  if (text.length <= APPROVAL_INPUT_LIMIT) {
    return { text, truncated: false };
  }

  // Cut on a code point: half of a surrogate pair draws a broken glyph.
  const cut = text.slice(0, APPROVAL_INPUT_LIMIT);
  const head = /[\uD800-\uDBFF]$/u.test(cut) ? cut.slice(0, -1) : cut;

  return { text: `${head}…`, truncated: true };
}

function stringifyInput(input: unknown): string {
  try {
    return JSON.stringify(input, null, 2) ?? "";
  } catch {
    return "";
  }
}

/**
 * The Tool calls a `Subagent` waits on, in the order its head Turn asked them.
 *
 * A child parks with one request for each call of the step that a person has not
 * answered, so this is what every approval surface draws. The Turn and Step ids
 * travel with each item: an answer names the approval, and the writer needs the
 * two rows it lands on.
 */
export function findPendingApprovals(
  turns: AgentTurn[]
): SubagentPendingApproval[] {
  return heldParts(turns).map(({ part, stepId, turnId }) => {
    const target = readApprovalTarget(part);
    const input = formatApprovalInput(target.input);

    const descriptor = readApprovalRequestDescriptor(part.approval.descriptor);

    return {
      approvalId: part.approval.id,
      createdAt: part.approval.createdAt,
      inputText: input.text,
      ...(input.truncated ? { inputTruncated: true } : {}),
      ...(part.approval.requestReason
        ? { requestReason: part.approval.requestReason }
        : {}),
      ...(descriptor ? { descriptor } : {}),
      stepId,
      toolCallId: part.toolCallId,
      toolName: target.toolName,
      turnId,
    };
  });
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

/**
 * Merges a tool approval response into an existing approval record, preserving
 * symmetrical `outcome` (including `allowRuleScope`) and namespaced `extensions`.
 * @param existingApproval - Prior pending or resolved approval state on the part.
 * @param approval - Incoming approval response event.
 * @returns Updated resolved approval object.
 */
export function mergeToolApprovalResponse(
  existingApproval:
    | AgentToolApprovalPending
    | AgentToolApprovalResolved
    | undefined,
  approval: TextStreamToolApprovalResponseEvent
): AgentToolApprovalResolved & { approvedAt: number } {
  const mergedExtensions = mergeExtensionBags(
    existingApproval?.extensions,
    approval.extensions
  );
  const outcome =
    approval.outcome !== undefined || approval.allowRuleScope !== undefined
      ? {
          ...existingApproval?.outcome,
          ...approval.outcome,
          ...(approval.allowRuleScope === undefined
            ? {}
            : { allowRuleScope: approval.allowRuleScope }),
        }
      : existingApproval?.outcome;

  return {
    ...(existingApproval ?? {
      id: approval.approvalId,
      createdAt: approval.createdAt,
    }),
    id: approval.approvalId,
    approved: approval.approved,
    approvedAt: approval.createdAt,
    ...(approval.reason ? { reason: approval.reason } : {}),
    ...(approval.data ? { data: approval.data } : {}),
    ...(outcome ? { outcome } : {}),
    ...(mergedExtensions ? { extensions: mergedExtensions } : {}),
  };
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
      (e): e is AgentToolPart =>
        isAgentToolPart(e) &&
        e.state === "approval-requested" &&
        e.approval.id === approval.approvalId
    );
    const existingApproval = part?.approval;
    if (!part || !existingApproval) {
      continue;
    }

    part.state = "approval-responded";
    part.approval = mergeToolApprovalResponse(existingApproval, approval);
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
