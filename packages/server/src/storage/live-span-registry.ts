import type { LiveTraceSpan, TraceSpanRecord } from "@workspace/agent-client";

export type LiveSpanListener = (
  event:
    | { type: "start"; span: LiveTraceSpan }
    | { type: "end"; sessionId: string; spanId: string }
) => void;

/**
 * In-memory registry of active (`status: "running"`) Trace Spans.
 *
 * Keeps settled `events.jsonl` logs compact (one write per span at settlement)
 * while letting Trace View and AI self-analysis inspect slow or waiting spans
 * in real time before they finish.
 */
export class LiveSpanRegistry {
  readonly #bySession = new Map<string, Map<string, LiveTraceSpan>>();
  readonly #listeners = new Set<LiveSpanListener>();

  subscribe(listener: LiveSpanListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  startSpan(span: LiveTraceSpan): void {
    let spans = this.#bySession.get(span.sessionId);
    if (spans === undefined) {
      spans = new Map();
      this.#bySession.set(span.sessionId, spans);
    }
    spans.set(span.spanId, span);
    for (const listener of this.#listeners) {
      listener({ type: "start", span });
    }
  }

  endSpan(sessionId: string, spanId: string): void {
    const spans = this.#bySession.get(sessionId);
    if (spans === undefined || !spans.delete(spanId)) {
      return;
    }
    if (spans.size === 0) {
      this.#bySession.delete(sessionId);
    }
    for (const listener of this.#listeners) {
      listener({ type: "end", sessionId, spanId });
    }
  }

  /** End any live spans matching `(sessionId, kind, entityId)` across run restarts. */
  endMatching(input: {
    readonly sessionId: string;
    readonly kind: string;
    readonly entityId: string;
  }): void {
    const spans = this.#bySession.get(input.sessionId);
    if (spans === undefined) {
      return;
    }
    const matchedIds: string[] = [];
    for (const [spanId, span] of spans) {
      if (span.kind === input.kind && span.entityId === input.entityId) {
        matchedIds.push(spanId);
      }
    }
    for (const spanId of matchedIds) {
      this.endSpan(input.sessionId, spanId);
    }
  }

  clearSession(sessionId: string): void {
    const spans = this.#bySession.get(sessionId);
    if (spans === undefined) {
      return;
    }
    const ids = [...spans.keys()];
    this.#bySession.delete(sessionId);
    for (const spanId of ids) {
      for (const listener of this.#listeners) {
        listener({ type: "end", sessionId, spanId });
      }
    }
  }

  /** Return live spans for a session (and optionally its subagent subtree). */
  listLiveSpans(input: {
    readonly sessionId: string;
    readonly includeSubagents: boolean;
    readonly now?: number;
  }): TraceSpanRecord[] {
    const now = input.now ?? Date.now();
    const out: TraceSpanRecord[] = [];

    for (const spans of this.#bySession.values()) {
      for (const span of spans.values()) {
        const matches = input.includeSubagents
          ? span.sessionId === input.sessionId ||
            span.rootSessionId === input.sessionId
          : span.sessionId === input.sessionId;
        if (!matches) {
          continue;
        }
        out.push(liveSpanToRecord(span, now));
      }
    }

    out.sort((a, b) => a.startedAt - b.startedAt);
    return out;
  }

  findLiveSpan(input: {
    readonly spanId: string;
    readonly allowedSessionIds: readonly string[];
    readonly now?: number;
  }): TraceSpanRecord | null {
    const now = input.now ?? Date.now();
    for (const sessionId of input.allowedSessionIds) {
      const span = this.#bySession.get(sessionId)?.get(input.spanId);
      if (span !== undefined) {
        return liveSpanToRecord(span, now);
      }
    }
    return null;
  }
}

function liveSpanToRecord(span: LiveTraceSpan, now: number): TraceSpanRecord {
  const { usage } = span;
  const inputTokens = usage?.inputTokens ?? 0;
  const outputTokens = usage?.outputTokens ?? 0;
  const totalTokens =
    usage?.totalTokens ??
    (inputTokens > 0 || outputTokens > 0 ? inputTokens + outputTokens : 0);

  return {
    spanId: span.spanId,
    traceId: span.traceId,
    parentSpanId: span.parentSpanId,
    sessionId: span.sessionId,
    rootSessionId: span.rootSessionId,
    ...(span.runId ? { runId: span.runId } : {}),
    ...(span.turnId ? { turnId: span.turnId } : {}),
    ...(span.stepId ? { stepId: span.stepId } : {}),
    ...(span.stepSeq !== undefined && span.stepSeq !== null
      ? { stepSeq: span.stepSeq }
      : {}),
    kind: span.kind,
    name: span.name,
    ...(span.actionCategory ? { actionCategory: span.actionCategory } : {}),
    status: "running",
    ...(span.entityKind ? { entityKind: span.entityKind } : {}),
    ...(span.entityId ? { entityId: span.entityId } : {}),
    startedAt: span.startedAt,
    endedAt: Math.max(span.startedAt, now),
    durationMs: Math.max(0, Math.round(now - span.startedAt)),
    ...(span.ttftMs === undefined ? {} : { ttftMs: span.ttftMs }),
    ...(span.tpotMs === undefined ? {} : { tpotMs: span.tpotMs }),
    waitMs: span.waitMs ?? 0,
    ...(span.providerId ? { providerId: span.providerId } : {}),
    ...(span.modelId ? { modelId: span.modelId } : {}),
    inputTokens,
    outputTokens,
    cacheReadTokens: usage?.cacheReadTokens ?? 0,
    cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
    reasoningTokens: usage?.reasoningTokens ?? 0,
    totalTokens,
    ...(span.contextTokens === undefined
      ? {}
      : { contextTokens: span.contextTokens }),
    ...(span.requestDigest ? { requestDigest: span.requestDigest } : {}),
    ...(span.requestSummary ? { requestSummary: span.requestSummary } : {}),
    ...(span.attrs ? { attrs: span.attrs } : {}),
    ...(span.inputBytes === undefined ? {} : { inputBytes: span.inputBytes }),
    ...(span.outputBytes === undefined
      ? {}
      : { outputBytes: span.outputBytes }),
    ...(span.summary ? { summary: span.summary } : {}),
    ...(span.errorCode ? { errorCode: span.errorCode } : {}),
    ...(span.errorText ? { errorText: span.errorText } : {}),
    eventSeq: -1,
    ...(span.refEventSeq === undefined
      ? {}
      : { refEventSeq: span.refEventSeq }),
    isLive: true,
  };
}
