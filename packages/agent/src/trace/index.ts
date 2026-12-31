import { createHash } from "node:crypto";

import {
  formatTraceparent,
  generateSpanId,
  generateTraceId,
} from "@workspace/agent-client";
import type {
  ActionCategory,
  LiveTraceSpan,
  TraceSpanAttrs,
  TraceSpanEventPayload,
  TraceSpanRequestSummary,
  TraceSpanStatus,
  TraceSpanUsage,
} from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { LanguageModelUsage } from "ai";

export type { TraceQueryPort } from "./query-port";

function deterministicSpanId(scope: string): string {
  return createHash("sha256").update(scope).digest("hex").slice(0, 16);
}

/** Host persistence and live-registry sink for Trace Spans. */
export interface TraceSink {
  startLiveSpan(span: LiveTraceSpan): void;
  endLiveSpan(sessionId: string, spanId: string): void;
  recordSpan(input: {
    sessionId: string;
    payload: TraceSpanEventPayload;
    runId?: string | null;
    turnId?: string | null;
    stepId?: string | null;
    stepSeq?: number | null;
    at?: number;
  }): Promise<void>;
}

/** Optional parent linkage passed from a parent session to a Subagent. */
export type TraceLineage = {
  readonly traceId: string;
  readonly rootSessionId: string;
  readonly parentSpanId: string | null;
};

/** Input for starting one live timed span. */
export type StartSpanInput = {
  readonly spanId?: string;
  readonly parentSpanId?: string | null;
  readonly runId?: string | null;
  readonly turnId?: string | null;
  readonly stepId?: string | null;
  readonly stepSeq?: number | null;
  readonly kind: string;
  readonly name: string;
  readonly actionCategory?: ActionCategory;
  readonly entityKind?: string;
  readonly entityId?: string;
  readonly startedAt?: number;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly requestDigest?: string;
  readonly requestSummary?: TraceSpanRequestSummary;
  readonly attrs?: TraceSpanAttrs;
  readonly summary?: string;
  readonly inputBytes?: number;
};

/** Settlement fields supplied when closing an active span handle. */
export type EndSpanInput = {
  readonly status: Exclude<TraceSpanStatus, "running">;
  readonly endedAt?: number;
  readonly ttftMs?: number;
  readonly tpotMs?: number;
  readonly waitMs?: number;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly usage?: TraceSpanUsage;
  readonly contextTokens?: number;
  readonly requestDigest?: string;
  readonly requestSummary?: TraceSpanRequestSummary;
  readonly attrs?: TraceSpanAttrs;
  readonly summary?: string;
  readonly inputBytes?: number;
  readonly outputBytes?: number;
  readonly errorCode?: string;
  readonly errorText?: string;
  readonly refEventSeq?: number;
};

/** Active span handle returned by `TraceRecorder.startSpan`. */
export type ActiveSpanHandle = {
  readonly spanId: string;
  readonly traceId: string;
  readonly startedAt: number;
  readonly traceparent: string;
  end(input: EndSpanInput): Promise<void>;
};

/** Compute UTF-8 byte length of any tool input, output, or text payload safely. */
export function byteSizeOf(value: unknown): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "string") {
    return Buffer.byteLength(value, "utf-8");
  }
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf-8");
  } catch {
    return undefined;
  }
}

/** Extract a concise human-readable summary from a tool input object. */
export function summarizeToolInput(input: unknown): string | undefined {
  if (typeof input === "string") {
    const trimmed = input.trim();
    return trimmed.length === 0 ? undefined : trimmed.slice(0, 180);
  }
  if (typeof input !== "object" || input === null) {
    return undefined;
  }
  const record = input as Record<string, unknown>;
  for (const key of [
    "command",
    "path",
    "query",
    "pattern",
    "url",
    "description",
    "prompt",
    "skill",
    "sessionId",
    "name",
    "title",
  ]) {
    const val = record[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim().replace(/\s+/gu, " ").slice(0, 180);
    }
  }
  return undefined;
}

/** Normalize AI SDK `LanguageModelUsage` into `TraceSpanUsage`. */
export function usageFromLanguageModel(
  usage: LanguageModelUsage | undefined
): TraceSpanUsage | undefined {
  if (usage === undefined) {
    return undefined;
  }
  const { inputTokens } = usage;
  const { outputTokens } = usage;
  const cacheReadTokens = usage.inputTokenDetails?.cacheReadTokens;
  const cacheWriteTokens = usage.inputTokenDetails?.cacheWriteTokens;
  const reasoningTokens = usage.outputTokenDetails?.reasoningTokens;
  const { totalTokens } = usage;

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined
  ) {
    return undefined;
  }

  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  };
}

/**
 * Per-session trace coordinator attached to `AgentContext`.
 *
 * Tracks the active run/turn/step/tool span hierarchy and delegates live
 * visibility and durable persistence to a host-supplied `TraceSink`.
 */
export class TraceRecorder {
  readonly sessionId: string;
  readonly rootSessionId: string;
  readonly #sink: TraceSink;
  #traceId: string;
  readonly #rootParentSpanId: string | null;
  runId: string | null = null;
  runSpanId: string | null = null;
  turnId: string | null = null;
  turnSpanId: string | null = null;
  stepId: string | null = null;
  stepSpanId: string | null = null;
  readonly #toolSpanByCallId = new Map<string, string>();
  readonly #approvalWaitByCallId = new Map<string, string>();

  constructor(options: {
    sessionId: string;
    sink: TraceSink;
    lineage?: TraceLineage;
  }) {
    this.sessionId = options.sessionId;
    this.#sink = options.sink;
    this.#traceId = options.lineage?.traceId ?? generateTraceId();
    this.rootSessionId = options.lineage?.rootSessionId ?? options.sessionId;
    this.#rootParentSpanId = options.lineage?.parentSpanId ?? null;
  }

  get traceId(): string {
    return this.#traceId;
  }

  get rootParentSpanId(): string | null {
    return this.#rootParentSpanId;
  }

  /** Rotate trace id at the start of a fresh root Run (never for inherited Subagent runs). */
  beginRootRun(runId: string): void {
    this.runId = runId;
    this.#toolSpanByCallId.clear();
    if (this.#rootParentSpanId === null) {
      this.#traceId = generateTraceId();
    }
  }

  /** Return the stable 16-hex span id for one tool call across approval resumes. */
  toolCallSpanId(toolCallId: string): string {
    const existing = this.#toolSpanByCallId.get(toolCallId);
    if (existing !== undefined) {
      return existing;
    }
    const spanId = deterministicSpanId(`${this.sessionId}:tool:${toolCallId}`);
    this.#toolSpanByCallId.set(toolCallId, spanId);
    return spanId;
  }

  /** Register a tool call's parent span id for child spans and Subagent handoff. */
  noteToolSpan(toolCallId: string, spanId: string): void {
    this.#toolSpanByCallId.set(toolCallId, spanId);
  }

  toolSpanIdOf(toolCallId: string | undefined): string | null {
    if (toolCallId === undefined) {
      return null;
    }
    return this.#toolSpanByCallId.get(toolCallId) ?? null;
  }

  /** Return the stable 16-hex span id for one approval wait across run resumes. */
  approvalWaitSpanId(toolCallId: string): string {
    return deterministicSpanId(`${this.sessionId}:approval-wait:${toolCallId}`);
  }

  /** Track a live `approval.wait` span opened while waiting on the Operator. */
  startApprovalWait(input: {
    toolCallId: string;
    toolName: string;
    turnId: string;
    stepId: string;
    startedAt: number;
  }): string {
    const spanId = this.approvalWaitSpanId(input.toolCallId);
    const parentSpanId = this.toolCallSpanId(input.toolCallId);
    this.#approvalWaitByCallId.set(input.toolCallId, spanId);
    this.#sink.startLiveSpan({
      traceId: this.#traceId,
      spanId,
      parentSpanId,
      sessionId: this.sessionId,
      rootSessionId: this.rootSessionId,
      runId: this.runId,
      turnId: input.turnId,
      stepId: input.stepId,
      kind: "approval.wait",
      name: input.toolName,
      entityKind: "tool_call",
      entityId: input.toolCallId,
      status: "running",
      startedAt: input.startedAt,
      summary: `Waiting for approval: ${input.toolName}`,
    });
    return spanId;
  }

  /** Close any live `approval.wait` span for a tool call when approval resolves. */
  endLiveApprovalWait(toolCallId: string): string | undefined {
    const spanId = this.#approvalWaitByCallId.get(toolCallId);
    if (spanId !== undefined) {
      this.#approvalWaitByCallId.delete(toolCallId);
      this.#sink.endLiveSpan(this.sessionId, spanId);
    }
    return spanId;
  }

  /** Create a child recorder inheriting this session's trace and root lineage. */
  forChildSession(
    childSessionId: string,
    parentToolCallId?: string
  ): TraceRecorder {
    const parentSpanId =
      this.toolSpanIdOf(parentToolCallId) ??
      this.stepSpanId ??
      this.turnSpanId ??
      this.runSpanId;
    return new TraceRecorder({
      sessionId: childSessionId,
      sink: this.#sink,
      lineage: {
        traceId: this.#traceId,
        rootSessionId: this.rootSessionId,
        parentSpanId,
      },
    });
  }

  /** Start a live span and return a handle that settles and persists it once. */
  startSpan(input: StartSpanInput): ActiveSpanHandle {
    const spanId = input.spanId ?? generateSpanId();
    const traceId = this.#traceId;
    const startedAt = input.startedAt ?? Date.now();
    const parentSpanId =
      input.parentSpanId !== undefined
        ? input.parentSpanId
        : (this.stepSpanId ?? this.turnSpanId ?? this.runSpanId);
    const runId = input.runId !== undefined ? input.runId : this.runId;
    const turnId = input.turnId !== undefined ? input.turnId : this.turnId;
    const stepId = input.stepId !== undefined ? input.stepId : this.stepId;

    this.#sink.startLiveSpan({
      traceId,
      spanId,
      parentSpanId,
      sessionId: this.sessionId,
      rootSessionId: this.rootSessionId,
      runId,
      turnId,
      stepId,
      stepSeq: input.stepSeq ?? null,
      kind: input.kind,
      name: input.name,
      ...(input.actionCategory ? { actionCategory: input.actionCategory } : {}),
      status: "running",
      ...(input.entityKind ? { entityKind: input.entityKind } : {}),
      ...(input.entityId ? { entityId: input.entityId } : {}),
      startedAt,
      ...(input.providerId ? { providerId: input.providerId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.requestDigest ? { requestDigest: input.requestDigest } : {}),
      ...(input.requestSummary ? { requestSummary: input.requestSummary } : {}),
      ...(input.attrs ? { attrs: input.attrs } : {}),
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.inputBytes === undefined
        ? {}
        : { inputBytes: input.inputBytes }),
    });

    let settled = false;
    return {
      spanId,
      traceId,
      startedAt,
      traceparent: formatTraceparent(traceId, spanId),
      end: async (finish: EndSpanInput): Promise<void> => {
        if (settled) {
          return;
        }
        settled = true;
        this.#sink.endLiveSpan(this.sessionId, spanId);
        const endedAt = Math.max(startedAt, finish.endedAt ?? Date.now());
        const mergedAttrs =
          input.attrs !== undefined || finish.attrs !== undefined
            ? { ...input.attrs, ...finish.attrs }
            : undefined;
        const payload: TraceSpanEventPayload = {
          traceId,
          spanId,
          parentSpanId,
          rootSessionId: this.rootSessionId,
          kind: input.kind,
          name: input.name,
          ...(input.actionCategory
            ? { actionCategory: input.actionCategory }
            : {}),
          status: finish.status,
          ...(input.entityKind ? { entityKind: input.entityKind } : {}),
          ...(input.entityId ? { entityId: input.entityId } : {}),
          startedAt,
          endedAt,
          durationMs: Math.max(0, endedAt - startedAt),
          ...(finish.ttftMs === undefined ? {} : { ttftMs: finish.ttftMs }),
          ...(finish.tpotMs === undefined ? {} : { tpotMs: finish.tpotMs }),
          ...(finish.waitMs === undefined ? {} : { waitMs: finish.waitMs }),
          ...((finish.providerId ?? input.providerId)
            ? { providerId: finish.providerId ?? input.providerId }
            : {}),
          ...((finish.modelId ?? input.modelId)
            ? { modelId: finish.modelId ?? input.modelId }
            : {}),
          ...(finish.usage ? { usage: finish.usage } : {}),
          ...(finish.contextTokens === undefined
            ? {}
            : { contextTokens: finish.contextTokens }),
          ...((finish.requestDigest ?? input.requestDigest)
            ? { requestDigest: finish.requestDigest ?? input.requestDigest }
            : {}),
          ...((finish.requestSummary ?? input.requestSummary)
            ? { requestSummary: finish.requestSummary ?? input.requestSummary }
            : {}),
          ...(mergedAttrs ? { attrs: mergedAttrs } : {}),
          ...((finish.summary ?? input.summary)
            ? { summary: finish.summary ?? input.summary }
            : {}),
          ...((finish.inputBytes ?? input.inputBytes) === undefined
            ? {}
            : { inputBytes: finish.inputBytes ?? input.inputBytes }),
          ...(finish.outputBytes === undefined
            ? {}
            : { outputBytes: finish.outputBytes }),
          ...(finish.errorCode ? { errorCode: finish.errorCode } : {}),
          ...(finish.errorText ? { errorText: finish.errorText } : {}),
          ...(finish.refEventSeq === undefined
            ? {}
            : { refEventSeq: finish.refEventSeq }),
        };

        await this.#sink
          .recordSpan({
            sessionId: this.sessionId,
            payload,
            runId,
            turnId,
            stepId,
            stepSeq: input.stepSeq ?? null,
            at: endedAt,
          })
          .catch((error: unknown) => {
            logger.warn("[trace] failed to persist span", error);
          });
      },
    };
  }

  /** Record an already-completed span directly without opening a live entry. */
  async recordCompletedSpan(
    input: StartSpanInput & EndSpanInput & { readonly startedAt: number }
  ): Promise<string> {
    const spanId = input.spanId ?? generateSpanId();
    const endedAt = Math.max(input.startedAt, input.endedAt ?? Date.now());
    const parentSpanId =
      input.parentSpanId !== undefined
        ? input.parentSpanId
        : (this.stepSpanId ?? this.turnSpanId ?? this.runSpanId);

    const payload: TraceSpanEventPayload = {
      traceId: this.#traceId,
      spanId,
      parentSpanId,
      rootSessionId: this.rootSessionId,
      kind: input.kind,
      name: input.name,
      ...(input.actionCategory ? { actionCategory: input.actionCategory } : {}),
      status: input.status,
      ...(input.entityKind ? { entityKind: input.entityKind } : {}),
      ...(input.entityId ? { entityId: input.entityId } : {}),
      startedAt: input.startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - input.startedAt),
      ...(input.ttftMs === undefined ? {} : { ttftMs: input.ttftMs }),
      ...(input.tpotMs === undefined ? {} : { tpotMs: input.tpotMs }),
      ...(input.waitMs === undefined ? {} : { waitMs: input.waitMs }),
      ...(input.providerId ? { providerId: input.providerId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.usage ? { usage: input.usage } : {}),
      ...(input.contextTokens === undefined
        ? {}
        : { contextTokens: input.contextTokens }),
      ...(input.requestDigest ? { requestDigest: input.requestDigest } : {}),
      ...(input.requestSummary ? { requestSummary: input.requestSummary } : {}),
      ...(input.attrs ? { attrs: input.attrs } : {}),
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.inputBytes === undefined
        ? {}
        : { inputBytes: input.inputBytes }),
      ...(input.outputBytes === undefined
        ? {}
        : { outputBytes: input.outputBytes }),
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.errorText ? { errorText: input.errorText } : {}),
      ...(input.refEventSeq === undefined
        ? {}
        : { refEventSeq: input.refEventSeq }),
    };

    await this.#sink
      .recordSpan({
        sessionId: this.sessionId,
        payload,
        runId: input.runId !== undefined ? input.runId : this.runId,
        turnId: input.turnId !== undefined ? input.turnId : this.turnId,
        stepId: input.stepId !== undefined ? input.stepId : this.stepId,
        stepSeq: input.stepSeq ?? null,
        at: endedAt,
      })
      .catch((error: unknown) => {
        logger.warn("[trace] failed to persist completed span", error);
      });

    return spanId;
  }
}
