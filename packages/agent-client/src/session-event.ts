/**
 * The append-only record of one session.
 *
 * One `session_event` row is one fact. A turn row is a read model over these
 * facts, and a step exists only inside them. The types here are the protocol
 * between the writer (the agent run and the routes) and every reader (the store,
 * the recovery path, and a future timeline).
 *
 * Two rules keep the record readable years later:
 *
 * - The type is a string, not an enum: a writer that this build does not know
 *   writes its fact, and this build skips it instead of failing the read.
 * - A key (`turnId`, `stepId`, `runId`, `stepSeq`) is a projection of something
 *   already in the payload. It exists so a reader can page; it is never a
 *   second copy of a body.
 *
 * @module
 */

import type { ModelEffort } from "@workspace/shared/constants";
import type { ToolSet } from "ai";

import type { ApprovalPolicy } from "./approval-policy";
import type { AgentStep, AgentTurn } from "./types";

/** The version of one event's payload. A reader skips a version it cannot read. */
export const SESSION_EVENT_VERSION = 1;

/**
 * The largest number of `step.settle` events one step may hold before the write
 * path has grown a second writer.
 *
 * A step legitimately holds a settlement, a metadata update per approval answer,
 * and one denial per held call. The bound sits far above that legal surface: a
 * writer that records per delta would pass it at once, and a busy step with
 * dozens of denials still lands.
 */
export const STEP_EVENT_LIMIT = 64;

/** The largest text one summary field keeps. */
export const TURN_SUMMARY_TEXT_LIMIT = 400;

/** The largest number of answer parts one summary keeps. */
export const TURN_SUMMARY_PART_LIMIT = 8;

/**
 * The input facts of one model call.
 *
 * It holds what the call was given, not what it answered: the model, the effort,
 * the Approval Policy in force, and the digests of the prompt and the tool list.
 * The prompt and tool bodies are stored once, by digest, beside the session.
 */
export type StepRequest = {
  model: string;
  providerId?: string;
  effort?: ModelEffort;
  approvalPolicy: ApprovalPolicy;
  prompt: { sha256: string; bytes: number };
  sections: { id: string; priority: number; sha256: string }[];
  tools: { sha256: string; bytes: number };
};

/**
 * A request that names its model but carries no recorded body.
 *
 * A caller that rebuilds a step from a summary — a compaction marker, or a test
 * fixture — has no prompt to digest. An empty digest says "not recorded", and a
 * reader can tell it apart from a real one.
 * @param model - the model id the call used.
 * @param options - the provider and policy, when the caller knows them.
 * @returns the request facts with empty body digests.
 */
export function unrecordedRequestOf(
  model: string,
  options: { providerId?: string; approvalPolicy?: ApprovalPolicy } = {}
): StepRequest {
  return {
    model,
    ...(options.providerId ? { providerId: options.providerId } : {}),
    approvalPolicy: options.approvalPolicy ?? "edit",
    prompt: { sha256: "", bytes: 0 },
    sections: [],
    tools: { sha256: "", bytes: 0 },
  };
}

/** What starts a run. */
export type RunTrigger =
  /** An inbox item claimed a turn. */
  | "inbox"
  /** A person answered held tool calls. */
  | "approval"
  /** A `/compact` request. */
  | "compaction"
  /** A parent session started this child. */
  | "subagent"
  /** Whatever else a host starts, such as a notice. */
  | "host";

/** The approval answers a resumed run continues from. */
export type RunResume = {
  turnId: string;
  stepId: string;
  callIds: string[];
};

/** How a run ended. */
export type RunOutcome = "done" | "failed" | "canceled" | "superseded";

/** One person's decision on one held tool call. */
export type ApprovalDecision = {
  callId: string;
  decision: "approved" | "denied";
};

/**
 * What a person did, as one fact.
 *
 * `kind` is a discriminator, not a type: a new kind of action adds a payload, not
 * a new event type, and an older reader skips the kind it does not know.
 */
export type ActionPayload =
  | { kind: "setting"; key: string; previous: unknown; next: unknown }
  | { kind: "approve"; decisions: ApprovalDecision[] }
  | { kind: "steer"; turnId: string; text: string }
  | { kind: "stop"; runId: string };

/** The turn header facts that `turn.begin` records. */
export type TurnBeginPayload = {
  type: AgentTurn["type"];
  parentId: string | null;
  createdAt: number;
  metadata?: unknown;
};

/** The turn header facts that `turn.settle` records. */
export type TurnSettlePayload = {
  status: AgentTurn["status"];
  completedAt?: number;
  usage?: unknown;
  performance?: unknown;
  finishReason?: unknown;
  rawFinishReason?: string;
  providerMetadata?: unknown;
  error?: unknown;
  abortReason?: string;
};

export type RunStartPayload = {
  trigger: RunTrigger;
  resume?: RunResume;
};

export type RunEndPayload = {
  outcome: RunOutcome;
  failure?: string;
};

export type RecoveryPayload = {
  runId: string;
  reason: string;
  settledTurnIds: string[];
};

/** The payload each known type carries. */
export type SessionEventPayloads<TOOLS extends ToolSet = ToolSet> = {
  "turn.begin": TurnBeginPayload;
  "turn.settle": TurnSettlePayload;
  "step.settle": { step: AgentStep<TOOLS> };
  "run.start": RunStartPayload;
  "run.end": RunEndPayload;
  recovery: RecoveryPayload;
  action: ActionPayload;
};

/** A known event type. */
export type SessionEventType = keyof SessionEventPayloads;

/** The three types a reducer may use to rebuild a turn; every other type is a fact. */
export const TURN_REBUILDING_EVENT_TYPES: readonly SessionEventType[] = [
  "turn.begin",
  "turn.settle",
  "step.settle",
];

/**
 * One stored event.
 *
 * `seq` orders the record of one session and is allocated inside the write
 * transaction. `at` orders the timeline; the two are not the same clock and are
 * never mixed. `type` stays a string so a reader can meet a fact it does not know.
 */
export type SessionEventRecord = {
  id: number;
  sessionId: string;
  seq: number;
  type: string;
  v: number;
  at: number;
  turnId?: string;
  stepId?: string;
  runId?: string;
  stepSeq?: number;
  payload: unknown;
};

/** What a writer supplies; the store assigns `id` and `seq`. */
export type SessionEventInput = {
  type: string;
  at: number;
  turnId?: string | null;
  stepId?: string | null;
  runId?: string | null;
  stepSeq?: number | null;
  payload: unknown;
  v?: number;
};

/**
 * The short form of one turn, for the session view that lists turns.
 *
 * It holds only what the first screen of a turn needs: the user text, and the
 * answer's text parts. Anything else about the turn is a reference to read when
 * the turn is opened.
 */
export type TurnSummary = {
  userText: string;
  answerParts: string[];
};

/** The text of one user step, without the system markers a notice can carry. */
function textOfUserStep(step: AgentStep<ToolSet>): string {
  if (step.type !== "user" && step.type !== "steering") {
    return "";
  }

  return step.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

/** The text of one assistant step. */
function textOfAssistantStep(step: AgentStep<ToolSet>): string {
  if (step.type !== "assistant") {
    return "";
  }

  return step.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}

/** Cut a text field to the limit the first screen can use. */
function truncateText(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > TURN_SUMMARY_TEXT_LIMIT
    ? trimmed.slice(0, TURN_SUMMARY_TEXT_LIMIT)
    : trimmed;
}

/**
 * The summary of one turn, reduced only from that turn's own steps.
 *
 * The invariant is `turn.summary = summarize(turn)`: it never reads a neighbor,
 * and it keeps only what the turn list draws.
 * @param steps - the turn's steps, in transcript order.
 * @returns the user text and the answer's text parts, each cut to size.
 */
export function summarizeSteps(
  steps: readonly AgentStep<ToolSet>[]
): TurnSummary {
  const userText = steps
    .filter((step) => step.type === "user")
    .map(textOfUserStep)
    .join("\n");
  const answerParts = steps
    .map(textOfAssistantStep)
    .filter((text) => text.trim().length > 0)
    .slice(0, TURN_SUMMARY_PART_LIMIT)
    .map(truncateText);

  return { userText: truncateText(userText), answerParts };
}

/**
 * The summary of one turn.
 * @param turn - the turn to summarize.
 * @returns the user text and the answer's text parts, each cut to size.
 */
export function summarizeTurn(turn: AgentTurn): TurnSummary {
  return summarizeSteps(turn.content as AgentStep<ToolSet>[]);
}

/** One step read from the record, with the run that wrote its last snapshot. */
export type RecordedStep<TOOLS extends ToolSet = ToolSet> = {
  step: AgentStep<TOOLS>;
  runId: string | null;
};

/**
 * Reduce a step chain to the last snapshot of each step, in transcript order.
 *
 * A step can be settled once and updated by a named few facts. The record keeps
 * every snapshot; a reader wants the newest one of each step, ordered by
 * `stepSeq`. This is the one rule for that reduction: the turn rebuild, the
 * summary, the step page, and the turn record all call it.
 * @param events - the step facts of one turn, in any order.
 * @returns the newest snapshot of each step, ordered by position.
 */
export function reduceStepSnapshots<TOOLS extends ToolSet = ToolSet>(
  events: readonly SessionEventRecord[]
): RecordedStep<TOOLS>[] {
  const byStep = new Map<
    string,
    { step: AgentStep<TOOLS>; stepSeq: number; runId: string | null }
  >();

  for (const event of [...events].toSorted((a, b) => a.seq - b.seq)) {
    if (event.type !== "step.settle") {
      continue;
    }
    const step = objectOf(event.payload).step as AgentStep<TOOLS> | undefined;
    if (!step || typeof step.id !== "string") {
      continue;
    }
    byStep.set(step.id, {
      step,
      stepSeq: event.stepSeq ?? byStep.size,
      runId: event.runId ?? null,
    });
  }

  return [...byStep.values()]
    .toSorted((left, right) => left.stepSeq - right.stepSeq)
    .map((entry) => ({ step: entry.step, runId: entry.runId }));
}

/** A turn rebuilt from its events, before the store maps it to a row. */
export type RebuiltTurn<TOOLS extends ToolSet = ToolSet> = {
  id: string;
  type: AgentTurn<TOOLS>["type"];
  parentId: string | null;
  metadata: unknown;
  createdAt: number;
  /** The run that opened this turn, when a run did. */
  runId: string | null;
  content: AgentTurn<TOOLS>;
};

type MutableTurn<TOOLS extends ToolSet> = {
  id: string;
  type: AgentTurn<TOOLS>["type"];
  parentId: string | null;
  metadata: unknown;
  createdAt: number;
  runId: string | null;
  content: AgentTurn<TOOLS>;
  headerSettled: boolean;
};

/** Read a payload as an object without trusting its shape. */
function objectOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

/** Build the header of a new turn from `turn.begin`, skipping an unreadable one. */
function beginTurn(
  event: SessionEventRecord,
  turnId: string
): MutableTurn<ToolSet> | undefined {
  const payload = objectOf(event.payload);
  const { type } = payload;
  if (type !== "user" && type !== "assistant" && type !== "compaction") {
    return undefined;
  }

  return {
    id: turnId,
    type,
    parentId: typeof payload.parentId === "string" ? payload.parentId : null,
    metadata: payload.metadata ?? {},
    createdAt:
      typeof payload.createdAt === "number" ? payload.createdAt : event.at,
    runId: event.runId ?? null,
    content: {
      id: turnId,
      type,
      createdAt:
        typeof payload.createdAt === "number" ? payload.createdAt : event.at,
      status: "streaming",
      content: [],
    } as AgentTurn,
    headerSettled: false,
  };
}

/**
 * Rebuild the turns of one session from its events.
 *
 * The reduce reads three types: `turn.begin` creates a header, `step.settle`
 * keeps the last snapshot of one step, and `turn.settle` lands the header's
 * ending. Every other type is a fact for the timeline: it is skipped here.
 *
 * Events are applied in `seq` order. A step's position is `stepSeq`; its last
 * snapshot wins, which is how a rewritten step keeps its older versions in the
 * record while the read model shows the newest one.
 * @param events - the session's events, in any order; they are sorted here.
 * @returns the rebuilt turns, in branch order by `createdAt`.
 */
export function reduceSessionEvents<TOOLS extends ToolSet = ToolSet>(
  events: readonly SessionEventRecord[]
): RebuiltTurn<TOOLS>[] {
  const turns = new Map<string, MutableTurn<TOOLS>>();
  const stepEvents = new Map<string, SessionEventRecord[]>();

  for (const event of [...events].toSorted((a, b) => a.seq - b.seq)) {
    const turnId = event.turnId ?? undefined;
    if (turnId === undefined) {
      continue;
    }

    if (event.type === "turn.begin") {
      const existing = turns.get(turnId);
      if (existing) {
        // The same turn began again: an approval answer continued it. The row
        // is `streaming` now, and the record must agree, or the two disagree.
        existing.content = {
          ...existing.content,
          status: "streaming",
          completedAt: undefined,
        } as AgentTurn<TOOLS>;
        // The turn is continued by the new run; the row names it, so the
        // rebuilt turn must name it too.
        existing.runId = event.runId ?? existing.runId;
        continue;
      }
      const created = beginTurn(event, turnId) as
        | MutableTurn<TOOLS>
        | undefined;
      if (created) {
        turns.set(turnId, created);
      }
      continue;
    }

    const turn = turns.get(turnId);

    if (event.type === "step.settle") {
      if (!turn) {
        continue;
      }
      const chain = stepEvents.get(turnId) ?? [];
      stepEvents.set(turnId, chain);
      chain.push(event);
      continue;
    }

    if (event.type === "turn.settle" && turn) {
      applyTurnSettle(turn, event);
    }
  }

  return [...turns.values()].map((turn) => {
    const recorded = reduceStepSnapshots<TOOLS>(stepEvents.get(turn.id) ?? []);
    turn.content = {
      ...turn.content,
      content: recorded.map((entry) => entry.step),
    } as AgentTurn<TOOLS>;

    return {
      id: turn.id,
      type: turn.type,
      parentId: turn.parentId,
      metadata: turn.metadata,
      createdAt: turn.createdAt,
      runId: turn.runId,
      content: turn.content,
    };
  });
}

/** Land the header facts of `turn.settle` on one rebuilt turn. */
function applyTurnSettle<TOOLS extends ToolSet>(
  turn: MutableTurn<TOOLS>,
  event: SessionEventRecord
): void {
  const payload = objectOf(event.payload);
  const { status } = payload;
  if (
    status !== "streaming" &&
    status !== "done" &&
    status !== "wait_review" &&
    status !== "aborted" &&
    status !== "error"
  ) {
    return;
  }

  turn.content = {
    ...turn.content,
    status,
    ...(typeof payload.completedAt === "number"
      ? { completedAt: payload.completedAt }
      : {}),
    ...(payload.usage === undefined ? {} : { usage: payload.usage }),
    ...(payload.performance === undefined
      ? {}
      : { performance: payload.performance }),
    ...(payload.finishReason === undefined
      ? {}
      : { finishReason: payload.finishReason }),
    ...(payload.rawFinishReason === undefined
      ? {}
      : { rawFinishReason: payload.rawFinishReason }),
    ...(payload.providerMetadata === undefined
      ? {}
      : { providerMetadata: payload.providerMetadata }),
    ...(status === "error" ? { error: payload.error } : {}),
    ...(status === "aborted" && typeof payload.abortReason === "string"
      ? { abortReason: payload.abortReason }
      : {}),
  } as AgentTurn<TOOLS>;
  turn.headerSettled = true;
}
