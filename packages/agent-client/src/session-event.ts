/**
 * The append-only record of one session.
 *
 * One entry is one fact. A turn row is a read model over these facts, and a
 * step exists only inside them. The types here are the protocol between the
 * writer (the agent run and the routes) and every reader (the store, the
 * recovery path, and a future timeline).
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
import type { ModelRef } from "@workspace/shared/model";
import type { ToolSet } from "ai";

import type { AllowRuleScope } from "./allow-rule";
import type { ApprovalPolicy } from "./approval-policy";
import type { TurnDeliverableSummary } from "./deliverable";
import { isInterruptReason } from "./run-guard";
import type { InterruptReason } from "./run-guard";
import {
  isAgentExtensionPart,
  isAgentStaticToolPart,
  isAgentTextPart,
  isAgentToolPart,
  mergeExtensionBags,
} from "./types";
import type { AgentPart, AgentStep, AgentTurn, ExtensionBag } from "./types";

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
  /** The Operator continued an interrupted run. */
  | "continue"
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
  allowRuleScope?: AllowRuleScope;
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
  extensions?: ExtensionBag;
};

/** The turn header facts that `turn.settle` records. */
export type TurnSettlePayload = {
  status: AgentTurn["status"];
  completedAt?: number;
  usage?: unknown;
  performance?: unknown;
  contextTokens?: unknown;
  finishReason?: unknown;
  rawFinishReason?: string;
  providerMetadata?: unknown;
  error?: unknown;
  abortReason?: string;
  interruptReason?: InterruptReason;
  interruptDetail?: string;
  extensions?: ExtensionBag;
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

/** Audit record written when the Approval Judge evaluates a call under `auto`. */
export type ApprovalJudgeEventPayload = {
  callId: string;
  toolName: string;
  decision: "allow" | "deny" | "ask";
  reason?: string;
  escalation?: "circuit-breaker" | "error";
  model?: ModelRef;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
};

/** Frozen `SessionStart` Plugin Hook context stored in the Session Event Log for replay. */
export type HookSessionStartPayload = {
  /** Combined attributed `additional_context`, or empty string when none was returned. */
  context: string;
  /** Compaction epoch key (`""` before any compaction, or checkpoint timestamp). */
  epochKey?: string;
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
  "approval.judge": ApprovalJudgeEventPayload;
  "hook.session-start": HookSessionStartPayload;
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
 * The lightweight index of one turn for the first screen of a transcript.
 *
 * It updates incrementally as each step settles, keeps metadata and `stepSeq`
 * pointers into the Session Event Log, and never copies a step body.
 */
export type TurnSummary = {
  stepCount: number;
  hasChain: boolean;
  toolCount: number;
  failedToolCount: number;
  awaitingApprovalCount: number;
  changedFiles: string[];
  textPartCount: number;
  chainPartCount: number;
  answerStepSeq?: number;
  subagentStepSeqs: number[];
  pendingStepSeqs: number[];
  startedSubagentIds: string[];
  startedJobIds: string[];
  deliverables?: TurnDeliverableSummary[];
  /** Legacy read-only field kept for historical turn summaries. */
  artifacts?: {
    readonly artifactId?: string;
    readonly deliverableId?: string;
    readonly key: string;
    readonly revisionNumber: number;
    readonly title: string;
    readonly kind: string;
    readonly thumbPath?: string;
  }[];
};

const EMPTY_TURN_SUMMARY: TurnSummary = {
  stepCount: 0,
  hasChain: false,
  toolCount: 0,
  failedToolCount: 0,
  awaitingApprovalCount: 0,
  changedFiles: [],
  textPartCount: 0,
  chainPartCount: 0,
  subagentStepSeqs: [],
  pendingStepSeqs: [],
  startedSubagentIds: [],
  startedJobIds: [],
};

/** Create an empty `TurnSummary` index for a newly opened turn. */
export function emptyTurnSummary(): TurnSummary {
  return {
    ...EMPTY_TURN_SUMMARY,
    changedFiles: [],
    subagentStepSeqs: [],
    pendingStepSeqs: [],
    startedSubagentIds: [],
    startedJobIds: [],
  };
}

type StepSummaryContribution = {
  toolCount: number;
  failedToolCount: number;
  awaitingApprovalCount: number;
  textPartCount: number;
  chainPartCount: number;
  editedFiles: string[];
  hasSubagent: boolean;
  hasPending: boolean;
  startedSubagentIds: string[];
  startedJobIds: string[];
  deliverables: TurnDeliverableSummary[];
};

const FILE_EDITING_TOOL_TYPES = new Set([
  "tool-edit-file",
  "tool-write-file",
  "tool-delete-file",
]);

/** Reports whether a tool call part represents a failed invocation. */
export function isFailedToolPart<TOOLS extends ToolSet = ToolSet>(
  part: Extract<AgentPart<TOOLS>, { toolCallId: string }>
): boolean {
  if (part.state === "output-denied" || part.state === "output-error") {
    return true;
  }
  if (part.state !== "output-available") {
    return false;
  }
  const output = part.output as
    | { code?: unknown; metadata?: { status?: unknown } }
    | undefined;
  if (part.type === "tool-task" && output?.metadata?.status === "aborted") {
    return false;
  }
  return output?.code === "error";
}

function stepContributionOf(
  step: AgentStep<ToolSet> | undefined
): StepSummaryContribution {
  if (!step) {
    return {
      toolCount: 0,
      failedToolCount: 0,
      awaitingApprovalCount: 0,
      textPartCount: 0,
      chainPartCount: 0,
      editedFiles: [],
      hasSubagent: false,
      hasPending: false,
      startedSubagentIds: [],
      startedJobIds: [],
      deliverables: [],
    };
  }

  let toolCount = 0;
  let failedToolCount = 0;
  let awaitingApprovalCount = 0;
  let textPartCount = 0;
  let chainPartCount = 0;
  const editedFiles = new Set<string>();
  let hasSubagent = false;
  const startedSubagentIds = new Set<string>();
  const startedJobIds = new Set<string>();
  const deliverables: TurnDeliverableSummary[] = [];

  for (const part of step.content as AgentPart<ToolSet>[]) {
    if (step.type === "assistant" && isAgentTextPart(part)) {
      if (part.text.trim().length > 0) {
        textPartCount += 1;
      }
      continue;
    }

    if (isAgentExtensionPart(part)) {
      if (part.visibility === "visible") {
        chainPartCount += 1;
      }
      continue;
    }

    if (
      part.type === "reasoning" ||
      part.type === "retry" ||
      part.type === "compaction"
    ) {
      chainPartCount += 1;
      continue;
    }

    if (!isAgentToolPart(part)) {
      continue;
    }

    toolCount += 1;
    chainPartCount += 1;

    if (isFailedToolPart(part)) {
      failedToolCount += 1;
    }

    // Both tool approvals and questionnaires enter `approval-requested`, so this covers both.
    if (part.state === "approval-requested" && !part.approval?.isAutomatic) {
      awaitingApprovalCount += 1;
    }

    if (isAgentStaticToolPart(part) && FILE_EDITING_TOOL_TYPES.has(part.type)) {
      const path = (part.input as { path?: unknown } | undefined)?.path;
      if (typeof path === "string" && path.length > 0) {
        editedFiles.add(path);
      }
    }

    if (part.state === "output-available") {
      const output = part.output as
        | {
            code?: unknown;
            metadata?: {
              sessionId?: unknown;
              jobId?: unknown;
              deliverable?: TurnDeliverableSummary;
            };
          }
        | undefined;
      const metadata = output?.metadata;
      if (
        typeof metadata?.sessionId === "string" &&
        metadata.sessionId.length > 0
      ) {
        startedSubagentIds.add(metadata.sessionId);
        if (part.type === "tool-create-subagent") {
          hasSubagent = true;
        }
      }
      if (typeof metadata?.jobId === "string" && metadata.jobId.length > 0) {
        startedJobIds.add(metadata.jobId);
      }
      if (
        part.type === "tool-present-deliverable" &&
        output?.code !== "error" &&
        metadata?.deliverable !== undefined
      ) {
        deliverables.push(metadata.deliverable);
      }
    }
  }

  return {
    toolCount,
    failedToolCount,
    awaitingApprovalCount,
    textPartCount,
    chainPartCount,
    editedFiles: [...editedFiles],
    hasSubagent,
    hasPending: awaitingApprovalCount > 0,
    startedSubagentIds: [...startedSubagentIds],
    startedJobIds: [...startedJobIds],
    deliverables,
  };
}

function mergeTurnDeliverables(
  base: readonly TurnDeliverableSummary[] | undefined,
  removals: readonly TurnDeliverableSummary[],
  additions: readonly TurnDeliverableSummary[]
): TurnDeliverableSummary[] {
  const merged = new Map<string, TurnDeliverableSummary>();
  for (const item of base ?? []) {
    merged.set(`${item.deliverableId}:${item.revisionNumber}`, item);
  }
  for (const item of removals) {
    merged.delete(`${item.deliverableId}:${item.revisionNumber}`);
  }
  for (const item of additions) {
    merged.set(`${item.deliverableId}:${item.revisionNumber}`, item);
  }
  return [...merged.values()];
}

function mergeStrings(
  base: readonly string[],
  additions: readonly string[]
): string[] {
  if (additions.length === 0) {
    return [...base];
  }
  return [...new Set([...base, ...additions])].toSorted();
}

function toggleSeq(
  seqs: readonly number[],
  seq: number,
  present: boolean
): number[] {
  const next = new Set(seqs);
  if (present) {
    next.add(seq);
  } else {
    next.delete(seq);
  }
  return [...next].toSorted((a, b) => a - b);
}

const isSilentExtensionStep = (step: AgentStep<ToolSet> | undefined): boolean =>
  step !== undefined &&
  step.type === "extension" &&
  step.content.every((part) => part.visibility === "silent");

/**
 * Update a `TurnSummary` incrementally when one step settles or is rewritten.
 *
 * Reads only the previous snapshot of the same step (if any) and the new step,
 * so per-step maintenance stays $O(1)$ regardless of how many steps a turn holds.
 */
export function applyStepSummaryDelta(
  current: TurnSummary | null,
  stepSeq: number,
  prevStep: AgentStep<ToolSet> | undefined,
  nextStep: AgentStep<ToolSet>
): TurnSummary {
  const base = current ?? emptyTurnSummary();
  const prev = stepContributionOf(prevStep);
  const next = stepContributionOf(nextStep);

  const prevCounted =
    prevStep !== undefined && !isSilentExtensionStep(prevStep);
  const nextCounted = !isSilentExtensionStep(nextStep);
  const stepCount = Math.max(
    0,
    base.stepCount - (prevCounted ? 1 : 0) + (nextCounted ? 1 : 0)
  );
  const toolCount = Math.max(
    0,
    base.toolCount - prev.toolCount + next.toolCount
  );
  const failedToolCount = Math.max(
    0,
    base.failedToolCount - prev.failedToolCount + next.failedToolCount
  );
  const awaitingApprovalCount = Math.max(
    0,
    base.awaitingApprovalCount -
      prev.awaitingApprovalCount +
      next.awaitingApprovalCount
  );
  const textPartCount = Math.max(
    0,
    base.textPartCount - prev.textPartCount + next.textPartCount
  );
  const chainPartCount = Math.max(
    0,
    base.chainPartCount - prev.chainPartCount + next.chainPartCount
  );
  const hasChain = chainPartCount > 0 || textPartCount > 1;
  const answerStepSeq =
    nextStep.type === "assistant" && next.textPartCount > 0
      ? Math.max(base.answerStepSeq ?? -1, stepSeq)
      : base.answerStepSeq;

  const deliverables = mergeTurnDeliverables(
    base.deliverables,
    prev.deliverables,
    next.deliverables
  );

  return {
    stepCount,
    hasChain,
    toolCount,
    failedToolCount,
    awaitingApprovalCount,
    changedFiles: mergeStrings(base.changedFiles, next.editedFiles),
    textPartCount,
    chainPartCount,
    ...(answerStepSeq === undefined ? {} : { answerStepSeq }),
    subagentStepSeqs: toggleSeq(
      base.subagentStepSeqs,
      stepSeq,
      next.hasSubagent
    ),
    pendingStepSeqs: toggleSeq(base.pendingStepSeqs, stepSeq, next.hasPending),
    startedSubagentIds: mergeStrings(
      base.startedSubagentIds,
      next.startedSubagentIds
    ),
    startedJobIds: mergeStrings(base.startedJobIds, next.startedJobIds),
    ...(deliverables.length > 0 ? { deliverables } : {}),
  };
}

/**
 * Reduce a turn's summary from steps and the positions they hold.
 *
 * Use this form when the positions are known: a reader that rebuilds an index
 * from stored steps keeps the pointers it finds there. Uses the same delta rule
 * as incremental writes, so a rebuilt summary and a live one stay identical.
 */
export function summarizeNumberedSteps(
  steps: readonly { stepSeq: number; step: AgentStep<ToolSet> }[]
): TurnSummary {
  let summary = emptyTurnSummary();
  for (const entry of steps) {
    summary = applyStepSummaryDelta(
      summary,
      entry.stepSeq,
      undefined,
      entry.step
    );
  }
  return summary;
}

/**
 * Reduce a turn's summary from its full step list, in list order.
 *
 * A list position is the step's position.
 */
export function summarizeSteps(
  steps: readonly AgentStep<ToolSet>[]
): TurnSummary {
  return summarizeNumberedSteps(
    steps.map((step, stepSeq) => ({ step, stepSeq }))
  );
}

/**
 * The summary of one turn.
 * @param turn - the turn to summarize.
 * @returns the turn summary index.
 */
export function summarizeTurn(turn: AgentTurn): TurnSummary {
  return summarizeSteps(turn.content as AgentStep<ToolSet>[]);
}

/** One step read from the record, with its position and the run that wrote its last snapshot. */
export type RecordedStep<TOOLS extends ToolSet = ToolSet> = {
  step: AgentStep<TOOLS>;
  runId: string | null;
  stepSeq?: number;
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
    .map((entry) => ({
      step: entry.step,
      runId: entry.runId,
      stepSeq: entry.stepSeq,
    }));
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

function extensionBagOf(value: unknown): ExtensionBag | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ExtensionBag)
    : undefined;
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
  const extensions = extensionBagOf(payload.extensions);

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
      ...(extensions === undefined ? {} : { extensions }),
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
    status !== "interrupted" &&
    status !== "aborted" &&
    status !== "error"
  ) {
    return;
  }

  const extensions = mergeExtensionBags(
    turn.content.extensions,
    extensionBagOf(payload.extensions)
  );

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
    ...(typeof payload.contextTokens === "number"
      ? { contextTokens: payload.contextTokens }
      : {}),
    ...(payload.finishReason === undefined
      ? {}
      : { finishReason: payload.finishReason }),
    ...(payload.rawFinishReason === undefined
      ? {}
      : { rawFinishReason: payload.rawFinishReason }),
    ...(payload.providerMetadata === undefined
      ? {}
      : { providerMetadata: payload.providerMetadata }),
    ...(extensions === undefined ? {} : { extensions }),
    ...(status === "error" ? { error: payload.error } : {}),
    ...(status === "aborted" && typeof payload.abortReason === "string"
      ? { abortReason: payload.abortReason }
      : {}),
    ...(status === "interrupted" && isInterruptReason(payload.interruptReason)
      ? {
          interruptReason: payload.interruptReason,
          ...(typeof payload.interruptDetail === "string"
            ? { interruptDetail: payload.interruptDetail }
            : {}),
        }
      : {}),
  } as AgentTurn<TOOLS>;
  turn.headerSettled = true;
}
