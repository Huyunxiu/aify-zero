import path from "node:path";

import {
  generateSpanId,
  generateTraceId,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import type {
  AgentAssistantStep,
  AgentStep,
  AgentToolSet,
  AgentTurn,
} from "@workspace/agent-client";
import {
  step_index_table,
  step_tag_table,
  trace_span_table,
} from "@workspace/db";
import type { Database } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";

import { JsonlEventLog } from "../../src/storage/event-log/jsonl.js";
import { createSessionLocks } from "../../src/storage/session-lock.js";
import { SQLiteStore } from "../../src/storage/sqlite-store.js";
import {
  queryProjectedStepSeqs,
  turnSegmentKey,
} from "../../src/storage/step-index-store.js";
import {
  rebuildTraceSpansFromEvents,
  toTraceSpanInsertRow,
} from "../../src/storage/trace-span-store.js";
import { openTestStore } from "../helpers.js";

const cleanups: (() => Promise<void> | void)[] = [];

async function openStore(backend: "jsonl" | "sqlite"): Promise<{
  db: Database;
  store: SQLiteStore;
}> {
  const testStore = await openTestStore(`aify-trace-${backend}-`);
  cleanups.push(() => testStore.close());

  if (backend === "sqlite") {
    return { db: testStore.db, store: testStore.store };
  }

  const locks = createSessionLocks();
  const eventLog = new JsonlEventLog({
    locks,
    sessionDirOf: (sessionId) =>
      path.join(testStore.dir, "sessions", sessionId),
  });
  const store = new SQLiteStore(testStore.db, { eventLog, locks });
  return { db: testStore.db, store };
}

function makeStep(
  id: string,
  content: AgentAssistantStep<AgentToolSet>["content"],
  createdAt = 1000
): AgentAssistantStep<AgentToolSet> {
  return {
    id,
    type: "assistant",
    createdAt,
    completedAt: createdAt + 200,
    status: "done",
    request: unrecordedRequestOf("claude-sonnet"),
    content,
  };
}

describe.each(["jsonl", "sqlite"] as const)(
  "TraceSpanStore & StepIndexStore (%s backend)",
  (backend) => {
    afterEach(async () => {
      while (cleanups.length > 0) {
        const fn = cleanups.pop();
        await fn?.();
      }
    });

    test("persists spans and step indexes, rebuilds cleanly from event log, and evaluates projections with zero LIKE", async () => {
      const { db, store } = await openStore(backend);
      const sessionId = "sess-main";
      await store.saveSession({
        id: sessionId,
        title: "Trace test",
        botId: "default",
        status: "idle",
      });

      const turn: AgentTurn<AgentToolSet> = {
        id: "turn-1",
        type: "assistant",
        createdAt: 1000,
        completedAt: 5000,
        status: "done",
        content: [
          makeStep(
            "s0",
            [
              {
                type: "tool-read-file",
                toolCallId: "c-read",
                rawInput: "{}",
                state: "output-available",
                input: { path: "src/a.ts" },
                output: { code: "ok", output: "file-content" },
              },
            ],
            1000
          ),
          makeStep(
            "s1",
            [
              {
                type: "tool-edit-file",
                toolCallId: "c-edit",
                rawInput: "{}",
                state: "output-available",
                input: { path: "src/a.ts", edits: [] },
                output: { code: "ok", output: "edited" },
              },
            ],
            2000
          ),
          makeStep(
            "s2",
            [
              {
                type: "dynamic-tool",
                toolName: "web-search",
                toolCallId: "c-web",
                rawInput: "{}",
                state: "output-available",
                input: { query: "sqlite covering index" },
                output: { code: "ok" },
              },
            ],
            3000
          ),
          makeStep(
            "s3",
            [
              {
                type: "text",
                text: "Done editing.",
                state: "done",
                createdAt: 4000,
              },
            ],
            4000
          ),
        ],
      };

      await store.saveTurn(
        {
          id: turn.id,
          sessionId,
          type: "assistant",
          parentId: null,
          createdAt: new Date(1000),
          content: turn,
          runId: "run-1",
        },
        { head: true }
      );

      const traceId = generateTraceId();
      const rootSpanId = generateSpanId();
      const toolSpanId = generateSpanId();

      await store.recordTraceSpan({
        sessionId,
        runId: "run-1",
        turnId: "turn-1",
        payload: {
          traceId,
          spanId: rootSpanId,
          parentSpanId: null,
          rootSessionId: sessionId,
          kind: "run",
          name: "main-run",
          status: "done",
          startedAt: 1000,
          endedAt: 5000,
          durationMs: 4000,
        },
      });

      await store.recordTraceSpan({
        sessionId,
        runId: "run-1",
        turnId: "turn-1",
        stepId: "s2",
        stepSeq: 2,
        payload: {
          traceId,
          spanId: toolSpanId,
          parentSpanId: rootSpanId,
          rootSessionId: sessionId,
          kind: "tool",
          name: "web-search",
          actionCategory: "web",
          status: "done",
          entityKind: "tool_call",
          entityId: "c-web",
          startedAt: 3000,
          endedAt: 3800,
          durationMs: 800,
          outputBytes: 12_400,
          summary: "sqlite covering index",
          attrs: { resultCount: 5 },
        },
      });

      const key = turnSegmentKey(sessionId, "turn-1");

      const concise = await queryProjectedStepSeqs(db, {
        segments: [{ sessionId, turnIds: ["turn-1"] }],
        projection: { preset: "concise" },
      });
      const withEditsAndWeb = await queryProjectedStepSeqs(db, {
        segments: [{ sessionId, turnIds: ["turn-1"] }],
        projection: {
          preset: "concise",
          includeActionCategories: ["file_edit"],
          includeTags: ["tool:web-search"],
        },
      });
      const detailedCapped = await queryProjectedStepSeqs(db, {
        segments: [{ sessionId, turnIds: ["turn-1"] }],
        projection: { preset: "detailed", stepLimitPerTurn: 2 },
      });

      expect({
        concise: concise.stepSeqsByKey.get(key),
        withEditsAndWeb: withEditsAndWeb.stepSeqsByKey.get(key),
        detailedCapped: detailedCapped.stepSeqsByKey.get(key),
        detailedHasEarlier: detailedCapped.hasEarlierByKey.has(key),
      }).toStrictEqual({
        concise: [3],
        withEditsAndWeb: [1, 2, 3],
        detailedCapped: [2, 3],
        detailedHasEarlier: true,
      });

      // Wipe all derived SQLite index tables and rebuild solely from Session Event Log.
      await db
        .delete(trace_span_table)
        .where(eq(trace_span_table.sessionId, sessionId));
      await db
        .delete(step_tag_table)
        .where(eq(step_tag_table.sessionId, sessionId));
      await db
        .delete(step_index_table)
        .where(eq(step_index_table.sessionId, sessionId));

      await store.rebuildSessionIndexes(sessionId);

      const rebuiltSpans = await store.traceSpans.listSpansForSession({
        sessionId,
        includeSubagents: true,
      });
      const rebuiltCustom = await queryProjectedStepSeqs(db, {
        segments: [{ sessionId, turnIds: ["turn-1"] }],
        projection: {
          preset: "concise",
          includeTags: ["tool:web-search"],
        },
      });
      expect({
        spanCount: rebuiltSpans.length,
        toolName: rebuiltSpans[1]?.name,
        outputBytes: rebuiltSpans[1]?.outputBytes,
        attrs: rebuiltSpans[1]?.attrs,
        projectedSeqs: rebuiltCustom.stepSeqsByKey.get(key),
      }).toStrictEqual({
        spanCount: 2,
        toolName: "web-search",
        outputBytes: 12_400,
        attrs: { resultCount: 5 },
        projectedSeqs: [2, 3],
      });
    });

    test("merges subagent root lineage and Fork pre-fork ancestor spans without filtering soft-deleted ancestors", async () => {
      const { store } = await openStore(backend);
      const traceId = generateTraceId();

      await store.saveSession({
        id: "parent",
        title: "Parent",
        botId: "default",
        status: "idle",
      });
      await store.saveSession({
        id: "child-sub",
        title: "Explore",
        botId: "default",
        kind: "subagent",
        parentSessionId: "parent",
        subagentName: "explore",
        status: "idle",
      });
      await store.saveSession({
        id: "forked",
        title: "Forked",
        botId: "default",
        forkedFromSessionId: "parent",
        status: "idle",
      });

      await store.recordTraceSpan({
        sessionId: "parent",
        turnId: "t1",
        payload: {
          traceId,
          spanId: "sp-parent-t1",
          parentSpanId: null,
          rootSessionId: "parent",
          kind: "llm",
          name: "claude",
          status: "done",
          startedAt: 1000,
          endedAt: 2000,
          durationMs: 1000,
        },
      });
      await store.recordTraceSpan({
        sessionId: "parent",
        turnId: "t2-post-fork",
        payload: {
          traceId,
          spanId: "sp-parent-t2",
          parentSpanId: null,
          rootSessionId: "parent",
          kind: "llm",
          name: "claude",
          status: "done",
          startedAt: 3000,
          endedAt: 4000,
          durationMs: 1000,
        },
      });
      await store.recordTraceSpan({
        sessionId: "child-sub",
        turnId: "sub-t1",
        payload: {
          traceId,
          spanId: "sp-sub-1",
          parentSpanId: "sp-parent-t1",
          rootSessionId: "parent",
          kind: "activity.subagent",
          name: "explore",
          entityKind: "subagent",
          entityId: "child-sub",
          status: "done",
          startedAt: 1500,
          endedAt: 2500,
          durationMs: 1000,
        },
      });

      // Parent with includeSubagents sees parent + child-sub in one flat root_session_id scan.
      const parentTree = await store.traceSpans.listSpansForSession({
        sessionId: "parent",
        includeSubagents: true,
      });
      expect(parentTree.map((s) => s.spanId)).toStrictEqual([
        "sp-parent-t1",
        "sp-sub-1",
        "sp-parent-t2",
      ]);

      // Soft-delete parent; Fork still reads pre-fork t1 and excludes post-fork t2.
      await store.deleteSession("parent", new Date(5000));
      const forkSpans = await store.traceSpans.listSpansForSession({
        sessionId: "forked",
        includeSubagents: true,
        ancestorSegments: [{ sessionId: "parent", turnIds: ["t1"] }],
      });
      expect(forkSpans.map((s) => s.spanId)).toStrictEqual(["sp-parent-t1"]);
    });

    test("excludes silent extension steps and keeps the latest answer when a projection caps a turn", async () => {
      const { db, store } = await openStore(backend);
      const sessionId = "sess-projection-cap";
      await store.saveSession({
        id: sessionId,
        title: "Projection cap",
        botId: "default",
        status: "idle",
      });

      const editStep = (id: string, seq: number) =>
        makeStep(
          id,
          [
            {
              type: "tool-edit-file",
              toolCallId: `call-${id}`,
              rawInput: "{}",
              state: "output-available",
              input: { path: "src/a.ts", edits: [] },
              output: { code: "ok", output: "ok" },
            },
          ],
          1000 + seq * 100
        );
      const extensionStep: AgentStep<AgentToolSet> = {
        id: "extension-step",
        type: "extension",
        pluginId: "acme.canvas",
        kind: "chart",
        createdAt: 6000,
        completedAt: 6100,
        status: "done",
        content: [],
      };
      const turn: AgentTurn<AgentToolSet> = {
        id: "turn-cap",
        type: "assistant",
        createdAt: 1000,
        completedAt: 2000,
        status: "done",
        content: [
          editStep("s0", 0),
          editStep("s1", 1),
          makeStep(
            "s2",
            [
              {
                type: "text",
                text: "Final answer.",
                state: "done",
                createdAt: 1250,
              },
            ],
            1250
          ),
          editStep("s3", 3),
          editStep("s4", 4),
          extensionStep,
        ],
      };

      await store.saveTurn(
        {
          id: turn.id,
          sessionId,
          type: "assistant",
          parentId: null,
          createdAt: new Date(1000),
          content: turn,
        },
        { head: true }
      );

      const key = turnSegmentKey(sessionId, "turn-cap");
      const selected = await queryProjectedStepSeqs(db, {
        segments: [{ sessionId, turnIds: ["turn-cap"] }],
        projection: {
          preset: "concise",
          includeActionCategories: ["file_edit"],
          stepLimitPerTurn: 2,
        },
      });
      const detailed = await queryProjectedStepSeqs(db, {
        segments: [{ sessionId, turnIds: ["turn-cap"] }],
        projection: { preset: "detailed", stepLimitPerTurn: 10 },
      });

      expect({
        capped: selected.stepSeqsByKey.get(key),
        hasEarlier: selected.hasEarlierByKey.has(key),
        detailed: detailed.stepSeqsByKey.get(key),
        detailedHasEarlier: detailed.hasEarlierByKey.has(key),
      }).toStrictEqual({
        capped: [2, 4],
        hasEarlier: true,
        detailed: [0, 1, 2, 3, 4],
        detailedHasEarlier: false,
      });
    });

    test("rebuilds legacy approval.judge events as spans and bounds summary fields", async () => {
      const { db, store } = await openStore(backend);
      const sessionId = "legacy-judge";
      await store.saveSession({
        id: sessionId,
        title: "Legacy judge",
        botId: "default",
        status: "idle",
      });

      const rebuiltCount = await rebuildTraceSpansFromEvents(db, sessionId, [
        {
          id: 1,
          sessionId,
          seq: 1,
          type: "approval.judge",
          v: 1,
          at: 5000,
          turnId: "t1",
          stepId: "step-1",
          payload: {
            callId: "call-1",
            toolName: "bash",
            decision: "deny",
            reason: "blocked by policy",
            model: { providerId: "provider-1", modelId: "model-1" },
            usage: { inputTokens: 7, outputTokens: 3 },
          },
        },
      ]);
      const spans = await store.traceSpans.listSpansForSession({
        sessionId,
        includeSubagents: false,
      });
      const traceId = generateTraceId();
      const row = toTraceSpanInsertRow({
        sessionId,
        eventSeq: 2,
        payload: {
          traceId,
          spanId: "span-rounded",
          parentSpanId: null,
          rootSessionId: sessionId,
          kind: "tool",
          name: "bash",
          status: "error",
          startedAt: 1000.4,
          endedAt: 1500.6,
          durationMs: 500.2,
          summary: "s".repeat(250),
          errorText: "e".repeat(600),
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      });

      expect({
        rebuiltCount,
        spans: spans.map((span) => ({
          kind: span.kind,
          name: span.name,
          status: span.status,
          entityKind: span.entityKind,
          entityId: span.entityId,
          providerId: span.providerId,
          modelId: span.modelId,
          totalTokens: span.totalTokens,
          summary: span.summary,
          attrs: span.attrs,
          eventSeq: span.eventSeq,
        })),
        bounded: {
          summaryLength: row.summary?.length,
          summaryEllipsis: row.summary?.endsWith("…"),
          errorLength: row.errorText?.length,
          errorEllipsis: row.errorText?.endsWith("…"),
          totalTokens: row.totalTokens,
          startedAt: row.startedAt,
          endedAt: row.endedAt,
          durationMs: row.durationMs,
        },
      }).toStrictEqual({
        rebuiltCount: 1,
        spans: [
          {
            kind: "approval.judge",
            name: "bash",
            status: "denied",
            entityKind: "tool_call",
            entityId: "call-1",
            providerId: "provider-1",
            modelId: "model-1",
            totalTokens: 10,
            summary: "blocked by policy",
            attrs: { decision: "deny" },
            eventSeq: 1,
          },
        ],
        bounded: {
          summaryLength: 200,
          summaryEllipsis: true,
          errorLength: 500,
          errorEllipsis: true,
          totalTokens: 15,
          startedAt: 1000,
          endedAt: 1501,
          durationMs: 500,
        },
      });
    });

    test("LiveSpanRegistry tracks running spans for parent and subagent trees", async () => {
      const { store } = await openStore(backend);
      const traceId = generateTraceId();

      store.liveSpans.startSpan({
        traceId,
        spanId: "live-1",
        parentSpanId: null,
        sessionId: "sess-a",
        rootSessionId: "sess-a",
        kind: "approval.wait",
        name: "bash",
        status: "running",
        startedAt: 10_000,
      });
      store.liveSpans.startSpan({
        traceId,
        spanId: "live-sub",
        parentSpanId: "live-1",
        sessionId: "sess-sub",
        rootSessionId: "sess-a",
        kind: "llm",
        name: "claude",
        status: "running",
        startedAt: 12_000,
      });

      const selfOnly = store.liveSpans.listLiveSpans({
        sessionId: "sess-a",
        includeSubagents: false,
        now: 15_000,
      });
      expect(selfOnly).toHaveLength(1);
      expect(selfOnly[0]?.durationMs).toBe(5000);
      expect(selfOnly[0]?.isLive).toBeTruthy();

      const withSub = store.liveSpans.listLiveSpans({
        sessionId: "sess-a",
        includeSubagents: true,
        now: 15_000,
      });
      expect(withSub.map((s) => s.spanId)).toStrictEqual([
        "live-1",
        "live-sub",
      ]);

      store.liveSpans.endSpan("sess-a", "live-1");
      expect(
        store.liveSpans.listLiveSpans({
          sessionId: "sess-a",
          includeSubagents: false,
          now: 16_000,
        })
      ).toHaveLength(0);
    });
  }
);
