import type { AgentToolSet } from "@workspace/agent";
import {
  findToolApprovalRequests,
  isAgentTextPart,
  isInterruptReason,
  readApprovalTarget,
} from "@workspace/agent-client";
import type { AgentTurn } from "@workspace/agent-client";
import type {
  OutboxDeliveryKind,
  OutboxDeliveryReason,
} from "@workspace/shared/ws-protocol";

const BODY_LIMIT = 120;

const QUESTIONNAIRE_TOOL = "questionnaire";

const normalizeSnippet = (raw: string): string => {
  const text = raw.replaceAll(/\s+/g, " ").trim();

  return text.length <= BODY_LIMIT ? text : `${text.slice(0, BODY_LIMIT - 1)}…`;
};

const readQuestionnaireTopic = (input: unknown): string => {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return "";
  }

  const { questions, title } = input as {
    questions?: unknown;
    title?: unknown;
  };

  if (typeof title === "string") {
    const normalized = normalizeSnippet(title);
    if (normalized !== "") {
      return normalized;
    }
  }

  if (Array.isArray(questions) && questions.length > 0) {
    const first = questions[0] as { prompt?: unknown } | undefined;
    if (typeof first?.prompt === "string") {
      return normalizeSnippet(first.prompt);
    }
  }

  return "";
};

/**
 * Extract the last non-empty assistant text snippet from a settled turn.
 *
 * @param turn - Settled turn; returns `""` when absent or without assistant text.
 * @returns Normalized and truncated snippet.
 */
export const deliveryBody = (turn?: AgentTurn<AgentToolSet> | null): string => {
  if (turn?.type !== "assistant") {
    return "";
  }

  for (const step of [...turn.content].toReversed()) {
    if (step.type !== "assistant") {
      continue;
    }

    for (const part of [...step.content].toReversed()) {
      if (!isAgentTextPart(part)) {
        continue;
      }

      const text = normalizeSnippet(part.text);

      if (text !== "") {
        return text;
      }
    }
  }

  return "";
};

export type DeliveryContent = {
  readonly body: string;
  readonly reason?: OutboxDeliveryReason;
};

/**
 * Derive the wire-level delivery snippet and optional sub-reason for an Outbox
 * delivery kind (ADR-0094).
 *
 * Returns `null` only for silent `done` turns that have no visible text; every
 * other delivery always dispatches, with an empty `body` letting the desktop
 * render localized copy.
 */
export const deliveryContent = (
  kind: OutboxDeliveryKind,
  turn?: AgentTurn<AgentToolSet> | null
): DeliveryContent | null => {
  switch (kind) {
    case "done": {
      const body = deliveryBody(turn);

      return body === "" ? null : { body };
    }
    case "wait_review": {
      const pending = turn ? findToolApprovalRequests([turn]) : [];
      const targets = pending.map((part) => readApprovalTarget(part));
      const questionnaire = targets.find(
        (target) => target.toolName === QUESTIONNAIRE_TOOL
      );

      if (questionnaire !== undefined) {
        return {
          body: readQuestionnaireTopic(questionnaire.input),
          reason: "questionnaire",
        };
      }

      const firstTool = targets[0]?.toolName;

      return {
        body: firstTool ? normalizeSnippet(firstTool) : "",
        reason: "approval",
      };
    }
    case "interrupted": {
      const reason =
        turn?.type === "assistant" &&
        turn.status === "interrupted" &&
        isInterruptReason(turn.interruptReason)
          ? turn.interruptReason
          : undefined;

      return reason === undefined ? { body: "" } : { body: "", reason };
    }
    case "error": {
      const message =
        turn?.type === "assistant" &&
        turn.status === "error" &&
        typeof turn.error === "string"
          ? normalizeSnippet(turn.error)
          : "";

      return { body: message };
    }
    default: {
      return null;
    }
  }
};
