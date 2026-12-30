import type {
  LiveTraceSpan,
  TraceSpanEventPayload,
} from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { byteSizeOf, summarizeToolInput, TraceRecorder } from "../../src/trace";
import type { TraceSink } from "../../src/trace";

type RecordedSpan = {
  sessionId: string;
  payload: TraceSpanEventPayload;
  runId?: string | null;
  turnId?: string | null;
  stepId?: string | null;
  stepSeq?: number | null;
  at?: number;
};

function createSink(): {
  sink: TraceSink;
  live: LiveTraceSpan[];
  ended: { sessionId: string; spanId: string }[];
  recorded: RecordedSpan[];
} {
  const live: LiveTraceSpan[] = [];
  const ended: { sessionId: string; spanId: string }[] = [];
  const recorded: RecordedSpan[] = [];
  const sink: TraceSink = {
    startLiveSpan(span) {
      live.push(span);
    },
    endLiveSpan(sessionId, spanId) {
      ended.push({ sessionId, spanId });
    },
    recordSpan(input) {
      recorded.push(input);
      return Promise.resolve();
    },
  };
  return { sink, live, ended, recorded };
}

describe(TraceRecorder, () => {
  test("rotates the trace id per root Run and settles one live span once", async () => {
    const { sink, live, ended, recorded } = createSink();
    const recorder = new TraceRecorder({ sessionId: "session-1", sink });
    const firstTraceId = recorder.traceId;

    recorder.beginRootRun("run-1");
    expect(recorder.traceId).not.toBe(firstTraceId);
    expect(recorder.runId).toBe("run-1");

    const { traceId } = recorder;
    const span = recorder.startSpan({
      kind: "llm",
      name: "test-model",
      startedAt: 1000,
    });
    await span.end({ status: "done", endedAt: 1250 });
    await span.end({ status: "error", endedAt: 9999 });

    expect({
      liveCount: live.length,
      liveKind: live[0]?.kind,
      liveStatus: live[0]?.status,
      traceparent: span.traceparent,
      ended,
      recorded: recorded.map((entry) => ({
        sessionId: entry.sessionId,
        runId: entry.runId,
        traceId: entry.payload.traceId,
        spanId: entry.payload.spanId,
        parentSpanId: entry.payload.parentSpanId,
        status: entry.payload.status,
        startedAt: entry.payload.startedAt,
        endedAt: entry.payload.endedAt,
        durationMs: entry.payload.durationMs,
        at: entry.at,
      })),
    }).toStrictEqual({
      liveCount: 1,
      liveKind: "llm",
      liveStatus: "running",
      traceparent: `00-${traceId}-${span.spanId}-01`,
      ended: [{ sessionId: "session-1", spanId: span.spanId }],
      recorded: [
        {
          sessionId: "session-1",
          runId: "run-1",
          traceId,
          spanId: span.spanId,
          parentSpanId: null,
          status: "done",
          startedAt: 1000,
          endedAt: 1250,
          durationMs: 250,
          at: 1250,
        },
      ],
    });
  });

  test("keeps one tool span id across approval resumes and links child sessions to it", () => {
    const { sink, live, ended } = createSink();
    const recorder = new TraceRecorder({ sessionId: "session-1", sink });
    const firstId = recorder.toolCallSpanId("call-1");

    // A resumed Run constructs a new recorder for the same session.
    const resumed = new TraceRecorder({ sessionId: "session-1", sink });
    const resumedId = resumed.toolCallSpanId("call-1");

    recorder.noteToolSpan("call-1", "tool-span-00001");
    const child = recorder.forChildSession("child-1", "call-1");
    const traceIdBeforeChildRun = child.traceId;
    child.beginRootRun("run-child");

    const approvalSpanId = recorder.startApprovalWait({
      toolCallId: "call-1",
      toolName: "bash",
      turnId: "turn-1",
      stepId: "step-1",
      startedAt: 5000,
    });
    const endedApprovalId = recorder.endLiveApprovalWait("call-1");
    const secondEnd = recorder.endLiveApprovalWait("call-1");
    const childSpan = child.startSpan({
      parentSpanId: child.rootParentSpanId,
      kind: "activity.subagent",
      name: "explore",
      startedAt: 6000,
    });

    expect({
      firstId,
      resumedId,
      idIsHex: /^[0-9a-f]{16}$/u.test(firstId),
      differentSessionId:
        new TraceRecorder({ sessionId: "session-2", sink }).toolCallSpanId(
          "call-1"
        ) !== firstId,
      knownToolSpan: recorder.toolSpanIdOf("call-1"),
      unknownToolSpan: recorder.toolSpanIdOf("call-2"),
      childSharesTrace: traceIdBeforeChildRun === recorder.traceId,
      childKeepsTraceAcrossRun: child.traceId === traceIdBeforeChildRun,
      childRootSessionId: child.rootSessionId,
      childParentSpanId: child.rootParentSpanId,
      approvalLive: live[0],
      approvalWaitIdDeterministic:
        resumed.approvalWaitSpanId("call-1") === approvalSpanId,
      approvalWaitIdIsHex: /^[0-9a-f]{16}$/u.test(approvalSpanId),
      endedApprovalId,
      secondEnd,
      ended,
      childSpanLive: live[1],
      childSpanTraceId: childSpan.traceId,
    }).toStrictEqual({
      firstId,
      resumedId: firstId,
      idIsHex: true,
      differentSessionId: true,
      knownToolSpan: "tool-span-00001",
      unknownToolSpan: null,
      childSharesTrace: true,
      childKeepsTraceAcrossRun: true,
      childRootSessionId: "session-1",
      childParentSpanId: "tool-span-00001",
      approvalLive: {
        traceId: recorder.traceId,
        spanId: approvalSpanId,
        parentSpanId: "tool-span-00001",
        sessionId: "session-1",
        rootSessionId: "session-1",
        runId: null,
        turnId: "turn-1",
        stepId: "step-1",
        kind: "approval.wait",
        name: "bash",
        entityKind: "tool_call",
        entityId: "call-1",
        status: "running",
        startedAt: 5000,
        summary: "Waiting for approval: bash",
      },
      approvalWaitIdDeterministic: true,
      approvalWaitIdIsHex: true,
      endedApprovalId: approvalSpanId,
      secondEnd: undefined,
      ended: [{ sessionId: "session-1", spanId: approvalSpanId }],
      childSpanLive: {
        traceId: traceIdBeforeChildRun,
        spanId: childSpan.spanId,
        parentSpanId: "tool-span-00001",
        sessionId: "child-1",
        rootSessionId: "session-1",
        runId: "run-child",
        turnId: null,
        stepId: null,
        stepSeq: null,
        kind: "activity.subagent",
        name: "explore",
        status: "running",
        startedAt: 6000,
      },
      childSpanTraceId: traceIdBeforeChildRun,
    });
  });

  test("records completed sidecar spans without a live entry and extracts compact summaries", async () => {
    const { sink, live, recorded } = createSink();
    const recorder = new TraceRecorder({ sessionId: "session-1", sink });
    recorder.beginRootRun("run-1");

    const spanId = await recorder.recordCompletedSpan({
      kind: "sidecar.title",
      name: "session-title",
      status: "done",
      startedAt: 1000,
      endedAt: 1400,
      usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 },
      attrs: { model: "fake" },
      summary: "Short title",
      outputBytes: 20,
    });

    expect({
      liveCount: live.length,
      spanIdIsHex: /^[0-9a-f]{16}$/u.test(spanId),
      recorded: recorded.map((entry) => ({
        sessionId: entry.sessionId,
        runId: entry.runId,
        at: entry.at,
        kind: entry.payload.kind,
        name: entry.payload.name,
        parentSpanId: entry.payload.parentSpanId,
        status: entry.payload.status,
        startedAt: entry.payload.startedAt,
        endedAt: entry.payload.endedAt,
        durationMs: entry.payload.durationMs,
        totalTokens: entry.payload.usage?.totalTokens,
        attrs: entry.payload.attrs,
        summary: entry.payload.summary,
        outputBytes: entry.payload.outputBytes,
      })),
      summaries: {
        command: summarizeToolInput({ command: "  echo\n  hi  " }),
        empty: summarizeToolInput({}),
        longText: summarizeToolInput("x".repeat(200))?.length,
        textBytes: byteSizeOf("héllo"),
        objectBytes: byteSizeOf({ a: 1 }),
        missingBytes: byteSizeOf(undefined),
      },
    }).toStrictEqual({
      liveCount: 0,
      spanIdIsHex: true,
      recorded: [
        {
          sessionId: "session-1",
          runId: "run-1",
          at: 1400,
          kind: "sidecar.title",
          name: "session-title",
          parentSpanId: null,
          status: "done",
          startedAt: 1000,
          endedAt: 1400,
          durationMs: 400,
          totalTokens: 15,
          attrs: { model: "fake" },
          summary: "Short title",
          outputBytes: 20,
        },
      ],
      summaries: {
        command: "echo hi",
        empty: undefined,
        longText: 180,
        textBytes: 6,
        objectBytes: 7,
        missingBytes: undefined,
      },
    });
  });
});
