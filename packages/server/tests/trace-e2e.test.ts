/**
 * End-to-end integration tests for AI Trace capture, Trace Query APIs,
 * AI self-analysis tools, background jobs, subagents, and index rebuild parity.
 */

import { projectHistory } from "@workspace/agent";
import { findPendingApprovals } from "@workspace/agent-client";
import type { AgentAssistantTurn, AgentToolSet } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import {
  step_index_table,
  step_tag_table,
  trace_span_table,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const TEST_MODEL = { providerId: "trace-provider", modelId: "trace-model" };

function userTurn(id: string, text: string, now = Date.now()) {
  return {
    id,
    type: "user" as const,
    createdAt: now,
    status: "done" as const,
    content: [
      {
        id: `${id}-step`,
        type: "user" as const,
        createdAt: now,
        status: "done" as const,
        content: [{ type: "text" as const, text, createdAt: now }],
      },
    ],
  };
}

async function waitForStatus(
  store: SQLiteStore,
  sessionId: string,
  expected: string,
  timeout = 20_000
): Promise<void> {
  await vi.waitFor(
    async () => {
      const session = await store.getSessionById(sessionId);
      if (session?.status !== expected) {
        throw new Error(
          `session ${sessionId} status is ${session?.status}, expected ${expected}`
        );
      }
    },
    { interval: 40, timeout }
  );
}

describe("AI Trace end-to-end", () => {
  let server: TestServer;
  let fakeProvider: FakeProvider;
  let client: AppRouterClient;
  let store: SQLiteStore;
  let bashSpanId = "";

  const SESSION_MAIN = "trace-e2e-main";
  const SESSION_SUB = "trace-e2e-sub";
  const SESSION_ANALYZER = "trace-e2e-analyzer";
  const SESSION_DENIED = "trace-e2e-denied";
  const SESSION_DELETED = "trace-e2e-deleted";

  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: {
        name: "trace-e2e",
        models: [TEST_MODEL.modelId],
        rules: [
          // Title sidecar calls are non-streaming.
          {
            when: { stream: false },
            answer: "Trace Session Title",
            usage: { inputTokens: 20, outputTokens: 5 },
          },
          {
            when: { stream: false },
            answer: "Subagent Session Title",
            usage: { inputTokens: 20, outputTokens: 5 },
          },
          {
            when: { stream: false },
            answer: "Analyzer Session Title",
            usage: { inputTokens: 20, outputTokens: 5 },
          },
          {
            when: { stream: false },
            answer: "Deleted Session Title",
            usage: { inputTokens: 20, outputTokens: 5 },
          },

          // Subagent child response (matched by subagent system prompt preamble).
          {
            when: {
              stream: true,
              bodyContains: "You are a subagent launched by a parent agent",
            },
            answer: "Subagent finished inspecting workspace.",
            usage: { inputTokens: 210, outputTokens: 45 },
          },

          // Session 1 (SESSION_MAIN): retry -> bash (approval wait) -> final answer.
          {
            when: { stream: true, bodyContains: "TRIGGER_MAIN_TRACE" },
            fail: 503,
            retryAfterMs: 10,
          },
          {
            when: { stream: true, bodyContains: "TRIGGER_MAIN_TRACE" },
            toolCall: {
              id: "call_bash_trace_1",
              name: "bash",
              args: {
                command: "echo trace-marker-ok",
                description: "Emit a marker for trace test",
              },
            },
            usage: { inputTokens: 120, outputTokens: 30 },
          },
          {
            when: { stream: true, bodyContains: "TRIGGER_MAIN_TRACE" },
            answer: "The command finished cleanly.",
            usage: { inputTokens: 180, outputTokens: 25 },
          },

          // Session 2 (SESSION_SUB): delegate a built-in explore subagent -> answer.
          {
            when: { stream: true, bodyContains: "TRIGGER_SUBAGENT_TRACE" },
            toolCall: {
              id: "call_subagent_1",
              name: "create-subagent",
              args: {
                subagent_type: "explore",
                description: "Explore workspace files",
                prompt: "Report back concisely.",
              },
            },
            usage: { inputTokens: 100, outputTokens: 20 },
          },
          {
            when: { stream: true, bodyContains: "TRIGGER_SUBAGENT_TRACE" },
            answer: "Delegated the exploration task.",
            usage: { inputTokens: 130, outputTokens: 18 },
          },
          // Parent wake after subagent completion notice.
          {
            when: { stream: true, bodyContains: "TRIGGER_SUBAGENT_TRACE" },
            answer: "Received subagent completion report.",
            usage: { inputTokens: 150, outputTokens: 20 },
          },
          // Parent wake after background job completion notice.
          {
            when: { stream: true, bodyContains: "TRIGGER_SUBAGENT_TRACE" },
            answer: "Background job finished.",
            usage: { inputTokens: 160, outputTokens: 15 },
          },

          // Session 2b (SESSION_DENIED): tool asks for approval, Operator denies it.
          {
            when: { stream: true, bodyContains: "TRIGGER_DENY_TRACE" },
            toolCall: {
              id: "call_bash_denied",
              name: "bash",
              args: {
                command: "echo should-not-run",
                description: "A command the Operator denies",
              },
            },
            usage: { inputTokens: 100, outputTokens: 20 },
          },
          {
            when: { stream: true, bodyContains: "TRIGGER_DENY_TRACE" },
            answer: "The command was refused.",
            usage: { inputTokens: 120, outputTokens: 15 },
          },

          // Session 3 (SESSION_ANALYZER): readonly self-analysis calling trace-overview, trace-query, and trace-inspect.
          {
            when: { stream: true, bodyContains: "TRIGGER_SELF_ANALYSIS" },
            toolCall: {
              id: "call_trace_recent",
              name: "trace-overview",
              args: { sessionId: "list-recent" },
            },
            usage: { inputTokens: 90, outputTokens: 15 },
          },
          {
            when: { stream: true, bodyContains: "TRIGGER_SELF_ANALYSIS" },
            toolCall: {
              id: "call_trace_overview_main",
              name: "trace-overview",
              args: { sessionId: SESSION_MAIN },
            },
            usage: { inputTokens: 110, outputTokens: 15 },
          },
          {
            when: { stream: true, bodyContains: "TRIGGER_SELF_ANALYSIS" },
            toolCall: {
              id: "call_trace_query_main",
              name: "trace-query",
              args: {
                sessionId: SESSION_MAIN,
                kinds: ["tool"],
                toolNames: ["bash"],
              },
            },
            usage: { inputTokens: 120, outputTokens: 15 },
          },
          {
            when: { stream: true, bodyContains: "TRIGGER_SELF_ANALYSIS" },
            toolCall: {
              id: "call_trace_inspect_bash",
              name: "trace-inspect",
              args: {
                sessionId: SESSION_MAIN,
                spanId: "005fa67b8bd17b73",
              },
            },
            usage: { inputTokens: 130, outputTokens: 15 },
          },
          {
            when: { stream: true, bodyContains: "TRIGGER_SELF_ANALYSIS" },
            answer: "Analysis complete: found retry and approval wait on bash.",
            usage: { inputTokens: 140, outputTokens: 22 },
          },

          // Session 4 (SESSION_DELETED): quick run then soft-deleted.
          {
            when: { stream: true, bodyContains: "TRIGGER_DELETE_ME" },
            answer: "Temporary reply.",
            usage: { inputTokens: 50, outputTokens: 10 },
          },
        ],
      },
    });

    server = await createTestServer("aify-trace-e2e-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    await client.setting.update({
      providers: [
        {
          id: TEST_MODEL.providerId,
          name: "Trace Test",
          protocol: "chat-completions",
          baseURL: fakeProvider.baseURL,
          apiKey: "test-key",
          active: true,
          models: [
            { id: TEST_MODEL.modelId, name: "Trace Model", active: true },
          ],
        },
      ],
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      await server.close();
    } finally {
      await fakeProvider.close();
    }
  });

  test("captures retries, approval waits, tools, sidecars, detail payloads, and rebuild parity", async () => {
    await client.session.createSession({
      sessionId: SESSION_MAIN,
      model: TEST_MODEL,
      approvalPolicy: "edit",
      turns: [userTurn("u-main-1", "TRIGGER_MAIN_TRACE")],
    });

    // Wait for bash tool to park awaiting Operator approval.
    await waitForStatus(store, SESSION_MAIN, "wait_review");

    // Let human approval wait accrue more time than both Runs together, so the
    // ledger must include the gap instead of clipping the wait to the Run spans.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 400);
    });

    const parkedRecords = await store.getBranchTurns(SESSION_MAIN);
    const parkedTurns = parkedRecords.map((record) => record.content);
    const pending = findPendingApprovals(parkedTurns);
    expect(pending).toHaveLength(1);
    const approval = pending[0]!;

    // Approve and resume the run.
    await client.session.createSession({
      sessionId: SESSION_MAIN,
      model: TEST_MODEL,
      turns: parkedTurns,
      approvals: [
        {
          type: "tool.approval-response",
          approvalId: approval.approvalId,
          approved: true,
          id: approval.toolCallId,
          stepId: approval.stepId,
          turnId: approval.turnId,
          createdAt: Date.now(),
        },
      ],
    });

    await waitForStatus(store, SESSION_MAIN, "done");

    // Allow fire-and-forget title sidecar to settle.
    await vi.waitFor(
      async () => {
        const page = await client.session.queryTraceSpans({
          sessionId: SESSION_MAIN,
          kinds: ["sidecar"],
        });
        expect(page.spans.length).toBeGreaterThanOrEqual(1);
      },
      { interval: 40, timeout: 5000 }
    );

    const overview = await client.session.getTraceOverview({
      sessionId: SESSION_MAIN,
    });
    const retryPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      kinds: ["llm.retry"],
    });
    const failedLlmPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      kinds: ["llm"],
      statuses: ["error"],
    });
    const waitPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      kinds: ["approval.wait"],
    });
    const finalRecords = await store.getBranchTurns(SESSION_MAIN);
    const finalTurns = finalRecords.map((r) => r.content);
    const projected = await projectHistory(finalTurns);

    expect({
      sessionId: overview.sessionId,
      hasRetry: overview.self.retryCount >= 1,
      hasWait: overview.self.waitTimeMs >= 350,
      hasActiveTime: overview.self.activeDurationMs > 0,
      wallCoversWait: overview.self.wallDurationMs > overview.self.waitTimeMs,
      hasTokens:
        overview.self.tokens.input >= 300 && overview.self.tokens.output >= 55,
      hasBash: overview.slowestTools.some((t) => t.name === "bash"),
      hasTitleSidecar: overview.sidecars.some(
        (s) => s.kind === "sidecar.title"
      ),
      hasContextBreakdown: (overview.contextBreakdown?.totalTokens ?? 0) > 0,
      retryCount: retryPage.spans.length,
      retryStatus: retryPage.spans[0]?.status,
      retryAttrs: {
        retryIndex: retryPage.spans[0]?.attrs?.retryIndex,
        retryDelayMs: retryPage.spans[0]?.attrs?.retryDelayMs,
        retryReason: retryPage.spans[0]?.attrs?.retryReason,
      },
      failedLlmCount: failedLlmPage.spans.length,
      projectedAssistantMessages: projected.messages.filter(
        (m) => m.role === "assistant"
      ).length,
      waitSpanCount: waitPage.spans.length,
      waitSpanLongEnough: (waitPage.spans[0]?.durationMs ?? 0) >= 350,
      activeSpanCount: overview.activeSpans.length,
    }).toStrictEqual({
      sessionId: SESSION_MAIN,
      hasRetry: true,
      hasWait: true,
      hasActiveTime: true,
      wallCoversWait: true,
      hasTokens: true,
      hasBash: true,
      hasTitleSidecar: true,
      hasContextBreakdown: true,
      retryCount: 1,
      retryStatus: "done",
      retryAttrs: {
        retryIndex: 1,
        retryDelayMs: 10,
        retryReason: "Service Unavailable",
      },
      failedLlmCount: 1,
      projectedAssistantMessages: 2,
      waitSpanCount: 1,
      waitSpanLongEnough: true,
      activeSpanCount: 0,
    });

    // Tool span detail lazily extracts bounded tool input and output.
    const toolPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      kinds: ["tool"],
      toolNames: ["bash"],
    });
    const bashSpan = toolPage.spans.find((s) => s.kind === "tool")!;
    bashSpanId = bashSpan.spanId;
    expect(bashSpanId).toBe("005fa67b8bd17b73");

    const toolDetail = await client.session.getTraceSpanDetail({
      sessionId: SESSION_MAIN,
      spanId: bashSpan.spanId,
    });
    const llmPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      kinds: ["llm"],
    });
    const llmSpan = llmPage.spans.find((s) => s.kind === "llm")!;
    const llmDetail = await client.session.getTraceSpanDetail({
      sessionId: SESSION_MAIN,
      spanId: llmSpan.spanId,
      includeRequestBodies: true,
    });

    const promptContentChars = (llmDetail.request?.promptSections ?? []).reduce(
      (sum, section) => sum + (section.content?.length ?? 0),
      0
    );
    const searchPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      search: "TRACE-MARKER",
    });
    const firstPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      limit: 2,
    });
    const secondPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      cursor: firstPage.nextCursor,
      limit: 2,
    });
    const topTokenPage = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
      minTokens: 100,
      sortBy: "total_tokens",
      limit: 1,
    });

    expect({
      bashCommand: (toolDetail.toolInput as { command?: string } | undefined)
        ?.command,
      outputHasMarker: JSON.stringify(toolDetail.toolOutput).includes(
        "trace-marker-ok"
      ),
      outputBytesPositive: (toolDetail.toolOutputBytes ?? 0) > 0,
      llmModel: llmDetail.request?.model,
      hasPromptSections: (llmDetail.request?.promptSections.length ?? 0) > 0,
      hasPromptBodies: promptContentChars > 0 && promptContentChars <= 8000,
      hasTraceTools:
        (llmDetail.request?.toolNames?.includes("trace-overview") ?? false) &&
        (llmDetail.request?.toolNames?.includes("trace-query") ?? false) &&
        (llmDetail.request?.toolNames?.includes("trace-inspect") ?? false),
      searchMatchedKinds: searchPage.spans.map((span) => span.kind).toSorted(),
      firstPageSize: firstPage.spans.length,
      firstPageHasMore: firstPage.hasMore,
      firstPageCursor: firstPage.nextCursor,
      secondPageSize: secondPage.spans.length,
      secondPageSharesIds: secondPage.spans.some((span) =>
        firstPage.spans.some((other) => other.spanId === span.spanId)
      ),
      topTokenNotBash: topTokenPage.spans[0]?.kind !== "tool",
    }).toStrictEqual({
      bashCommand: "echo trace-marker-ok",
      outputHasMarker: true,
      outputBytesPositive: true,
      llmModel: TEST_MODEL.modelId,
      hasPromptSections: true,
      hasPromptBodies: true,
      hasTraceTools: true,
      searchMatchedKinds: ["tool", "tool.exec"],
      firstPageSize: 2,
      firstPageHasMore: true,
      firstPageCursor: 2,
      secondPageSize: 2,
      secondPageSharesIds: false,
      topTokenNotBash: true,
    });

    // Derived SQLite tables rebuild identically from the Session Event Log.
    const beforeRebuild = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
    });
    await server.db
      .delete(trace_span_table)
      .where(eq(trace_span_table.sessionId, SESSION_MAIN));
    await server.db
      .delete(step_index_table)
      .where(eq(step_index_table.sessionId, SESSION_MAIN));
    await server.db
      .delete(step_tag_table)
      .where(eq(step_tag_table.sessionId, SESSION_MAIN));

    await store.rebuildSessionIndexes(SESSION_MAIN);
    const afterRebuild = await client.session.queryTraceSpans({
      sessionId: SESSION_MAIN,
    });
    expect(afterRebuild.totalCount).toBe(beforeRebuild.totalCount);
  }, 30_000);

  test("links subagent trees into Total ledger and records background job spans", async () => {
    await client.session.createSession({
      sessionId: SESSION_SUB,
      model: TEST_MODEL,
      approvalPolicy: "edit",
      turns: [userTurn("u-sub-1", "TRIGGER_SUBAGENT_TRACE")],
    });

    await waitForStatus(store, SESSION_SUB, "done");

    // Wait for child subagent to settle and record its spans.
    await vi.waitFor(
      async () => {
        const overview = await client.session.getTraceOverview({
          sessionId: SESSION_SUB,
          includeSubagents: true,
        });
        expect(overview.subagents.length).toBeGreaterThanOrEqual(1);
        expect(overview.subagents[0]?.totalTokens).toBeGreaterThan(0);
      },
      { interval: 50, timeout: 15_000 }
    );

    // Also run a background job owned by SESSION_SUB to prove activity.job spans.
    let resolveJob!: () => void;
    const jobPromise = new Promise<{ status: "completed"; detail?: string }>(
      (resolve) => {
        resolveJob = () => resolve({ status: "completed" });
      }
    );
    const jobId = server.runtime.jobs.start({
      kind: "shell",
      label: "trace-bg-job",
      command: "echo bg-work",
      owner: SESSION_SUB,
      run: (handle) => {
        handle.append("background-output-bytes");
        return {
          done: jobPromise,
          cancel: () => undefined,
        };
      },
    });

    // While running, live span appears in activeSpans.
    const liveOverview = await client.session.getTraceOverview({
      sessionId: SESSION_SUB,
    });
    expect(
      liveOverview.activeSpans.some(
        (s) => s.kind === "activity.job" && s.entityId === jobId
      )
    ).toBeTruthy();

    resolveJob();
    await jobPromise;

    await vi.waitFor(
      async () => {
        const jobsPage = await client.session.queryTraceSpans({
          sessionId: SESSION_SUB,
          kinds: ["activity.job"],
        });
        expect(jobsPage.spans.some((s) => s.entityId === jobId)).toBeTruthy();
      },
      { interval: 40, timeout: 5000 }
    );
    await waitForStatus(store, SESSION_SUB, "done");

    const overview = await client.session.getTraceOverview({
      sessionId: SESSION_SUB,
      includeSubagents: true,
    });

    // Direct Trace query on the child subagent session also resolves its own spans.
    const childSessionId = overview.subagents[0]!.sessionId;
    const childOverview = await client.session.getTraceOverview({
      sessionId: childSessionId,
      includeSubagents: true,
    });
    // Total ledger includes child subagent tokens; Self ledger stays scoped to parent.
    expect({
      totalAboveSelf: overview.total.tokens.total > overview.self.tokens.total,
      subagentTokens: overview.subagents[0]?.totalTokens,
      childSpansPositive: childOverview.self.spanCount > 0,
      childTokens: childOverview.self.tokens.total,
    }).toStrictEqual({
      totalAboveSelf: true,
      subagentTokens: 255,
      childSpansPositive: true,
      childTokens: 255,
    });

    // A background job owned by the child links back to the parent root session.
    let resolveChildJob!: () => void;
    const childJobPromise = new Promise<{ status: "completed" }>((resolve) => {
      resolveChildJob = () => resolve({ status: "completed" });
    });
    const childJobId = server.runtime.jobs.start({
      kind: "shell",
      label: "trace-child-job",
      command: "echo child-bg-work",
      owner: childSessionId,
      run: (handle) => {
        handle.append("child-background-output");
        return {
          done: childJobPromise,
          cancel: () => undefined,
        };
      },
    });
    resolveChildJob();
    await childJobPromise;

    await vi.waitFor(
      async () => {
        const parentJobs = await client.session.queryTraceSpans({
          sessionId: SESSION_SUB,
          kinds: ["activity.job"],
        });
        expect(
          parentJobs.spans.some(
            (s) =>
              s.entityId === childJobId &&
              s.sessionId === childSessionId &&
              s.rootSessionId === SESSION_SUB
          )
        ).toBeTruthy();
      },
      { interval: 40, timeout: 5000 }
    );
    const selfOnlyJobs = await client.session.queryTraceSpans({
      sessionId: SESSION_SUB,
      includeSubagents: false,
      kinds: ["activity.job"],
    });
    expect({
      selfOnlyHasChildJob: selfOnlyJobs.spans.some(
        (s) => s.entityId === childJobId
      ),
    }).toStrictEqual({ selfOnlyHasChildJob: false });
  }, 30_000);

  test("executes AI self-analysis tools on Fast Path under readonly Approval Policy", async () => {
    expect(bashSpanId).not.toBe("");

    await client.session.createSession({
      sessionId: SESSION_ANALYZER,
      model: TEST_MODEL,
      approvalPolicy: "readonly",
      turns: [userTurn("u-analyze-1", "TRIGGER_SELF_ANALYSIS")],
    });

    // Must complete directly without parking in wait_review under readonly policy.
    await waitForStatus(store, SESSION_ANALYZER, "done");

    const turnRecords = await store.getBranchTurns(SESSION_ANALYZER);
    const turns = turnRecords.map((r) => r.content);
    const assistantTurn = turns.find(
      (t): t is AgentAssistantTurn<AgentToolSet> => t.type === "assistant"
    );
    expect(assistantTurn).toBeDefined();

    const parts = assistantTurn!.content
      .filter((s) => s.type === "assistant")
      .flatMap((s) => s.content);
    const overviewPart = parts.find(
      (p) =>
        p.type === "tool-trace-overview" &&
        p.toolCallId === "call_trace_overview_main"
    );
    const queryPart = parts.find(
      (p) =>
        p.type === "tool-trace-query" &&
        p.toolCallId === "call_trace_query_main"
    );
    const inspectPart = parts.find(
      (p) =>
        p.type === "tool-trace-inspect" &&
        p.toolCallId === "call_trace_inspect_bash"
    );

    expect({
      overviewCode:
        overviewPart?.type === "tool-trace-overview" &&
        overviewPart.state === "output-available"
          ? overviewPart.output.code
          : undefined,
      overviewSessionId:
        overviewPart?.type === "tool-trace-overview" &&
        overviewPart.state === "output-available" &&
        "sessionId" in overviewPart.output.output
          ? overviewPart.output.output.sessionId
          : undefined,
      overviewRetryCount:
        overviewPart?.type === "tool-trace-overview" &&
        overviewPart.state === "output-available" &&
        "self" in overviewPart.output.output
          ? overviewPart.output.output.self.retryCount
          : undefined,
      queryCode:
        queryPart?.type === "tool-trace-query" &&
        queryPart.state === "output-available"
          ? queryPart.output.code
          : undefined,
      queryHasBashSpan:
        queryPart?.type === "tool-trace-query" &&
        queryPart.state === "output-available"
          ? queryPart.output.output.spans.some((s) => s.spanId === bashSpanId)
          : false,
      inspectCode:
        inspectPart?.type === "tool-trace-inspect" &&
        inspectPart.state === "output-available"
          ? inspectPart.output.code
          : undefined,
      inspectCommand:
        inspectPart?.type === "tool-trace-inspect" &&
        inspectPart.state === "output-available" &&
        inspectPart.output.code === "ok" &&
        typeof inspectPart.output.output.toolInput === "object" &&
        inspectPart.output.output.toolInput !== null &&
        "command" in inspectPart.output.output.toolInput
          ? inspectPart.output.output.toolInput.command
          : undefined,
      inspectHasOutputMarker:
        inspectPart?.type === "tool-trace-inspect" &&
        inspectPart.state === "output-available" &&
        inspectPart.output.code === "ok"
          ? JSON.stringify(inspectPart.output.output.toolOutput ?? "").includes(
              "trace-marker-ok"
            )
          : false,
    }).toStrictEqual({
      overviewCode: "ok",
      overviewSessionId: SESSION_MAIN,
      overviewRetryCount: 1,
      queryCode: "ok",
      queryHasBashSpan: true,
      inspectCode: "ok",
      inspectCommand: "echo trace-marker-ok",
      inspectHasOutputMarker: true,
    });
  }, 30_000);

  test("records a denied tool call without tool execution and keeps approval wait time", async () => {
    await client.session.createSession({
      sessionId: SESSION_DENIED,
      model: TEST_MODEL,
      approvalPolicy: "edit",
      turns: [userTurn("u-denied-1", "TRIGGER_DENY_TRACE")],
    });
    await waitForStatus(store, SESSION_DENIED, "wait_review");
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 60);
    });

    const parkedRecords = await store.getBranchTurns(SESSION_DENIED);
    const parkedTurns = parkedRecords.map((record) => record.content);
    const pending = findPendingApprovals(parkedTurns);
    expect(pending).toHaveLength(1);
    const approval = pending[0]!;

    await client.session.createSession({
      sessionId: SESSION_DENIED,
      model: TEST_MODEL,
      turns: parkedTurns,
      approvals: [
        {
          type: "tool.approval-response",
          approvalId: approval.approvalId,
          approved: false,
          id: approval.toolCallId,
          stepId: approval.stepId,
          turnId: approval.turnId,
          createdAt: Date.now(),
        },
      ],
    });
    await waitForStatus(store, SESSION_DENIED, "done");

    const toolPage = await client.session.queryTraceSpans({
      sessionId: SESSION_DENIED,
      kinds: ["tool"],
      toolNames: ["bash"],
    });
    const [deniedSpan] = toolPage.spans;
    const execPage = await client.session.queryTraceSpans({
      sessionId: SESSION_DENIED,
      kinds: ["tool.exec"],
    });
    const waitPage = await client.session.queryTraceSpans({
      sessionId: SESSION_DENIED,
      kinds: ["approval.wait"],
    });
    const overview = await client.session.getTraceOverview({
      sessionId: SESSION_DENIED,
    });
    const turnRecords = await store.getBranchTurns(SESSION_DENIED);
    const turnStatuses = turnRecords.map((record) => record.content.status);

    expect({
      toolCount: toolPage.spans.length,
      toolStatus: deniedSpan?.status,
      hasErrorText: (deniedSpan?.errorText ?? "").length > 0,
      execCount: execPage.spans.length,
      waitCount: waitPage.spans.length,
      waitLongEnough: (waitPage.spans[0]?.durationMs ?? 0) >= 40,
      waitTimeLongEnough: overview.self.waitTimeMs >= 40,
      recentErrorStatus: overview.recentErrors.find(
        (span) => span.spanId === deniedSpan?.spanId
      )?.status,
      shellErrors: overview.byActionCategory.find(
        (entry) => entry.category === "shell"
      )?.errorCount,
      finalTurnStatus: turnStatuses.at(-1),
    }).toStrictEqual({
      toolCount: 1,
      toolStatus: "denied",
      hasErrorText: true,
      execCount: 0,
      waitCount: 1,
      waitLongEnough: true,
      waitTimeLongEnough: true,
      recentErrorStatus: "denied",
      shellErrors: 1,
      finalTurnStatus: "done",
    });
  }, 30_000);

  test("reads inherited Fork spans and span detail after the ancestor session is soft-deleted", async () => {
    const records = await store.getBranchTurns(SESSION_MAIN);
    const forkPoint = [...records]
      .toReversed()
      .find((record) => record.content.type === "assistant");
    expect(forkPoint).toBeDefined();

    const { sessionId: forkId } = await client.session.forkSession({
      sessionId: SESSION_MAIN,
      turnId: forkPoint!.id,
    });

    const beforeDelete = await client.session.getTraceSpanDetail({
      sessionId: forkId,
      spanId: bashSpanId,
    });
    expect(
      (beforeDelete.toolInput as { command?: string } | undefined)?.command
    ).toBe("echo trace-marker-ok");

    await client.session.deleteSession({ sessionId: SESSION_MAIN });

    const forkOverview = await client.session.getTraceOverview({
      sessionId: forkId,
    });
    const afterDelete = await client.session.getTraceSpanDetail({
      sessionId: forkId,
      spanId: bashSpanId,
    });

    expect(forkOverview.self.spanCount).toBeGreaterThan(0);
    expect({
      hasInheritedTool: forkOverview.slowestTools.some(
        (span) => span.spanId === bashSpanId
      ),
      command: (afterDelete.toolInput as { command?: string } | undefined)
        ?.command,
      hasOutputMarker: JSON.stringify(afterDelete.toolOutput ?? "").includes(
        "trace-marker-ok"
      ),
    }).toStrictEqual({
      hasInheritedTool: true,
      command: "echo trace-marker-ok",
      hasOutputMarker: true,
    });
  }, 20_000);

  test("excludes soft-deleted sessions from Trace overview and recent list", async () => {
    await client.session.createSession({
      sessionId: SESSION_DELETED,
      model: TEST_MODEL,
      approvalPolicy: "edit",
      turns: [userTurn("u-del-1", "TRIGGER_DELETE_ME")],
    });
    await waitForStatus(store, SESSION_DELETED, "done");

    const beforeDelete = await client.session.listRecentTraceSessions({});
    expect(
      beforeDelete.sessions.some((s) => s.sessionId === SESSION_DELETED)
    ).toBeTruthy();

    await client.session.deleteSession({ sessionId: SESSION_DELETED });

    await expect(
      client.session.getTraceOverview({ sessionId: SESSION_DELETED })
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });

    const afterDelete = await client.session.listRecentTraceSessions({});
    expect(
      afterDelete.sessions.some((s) => s.sessionId === SESSION_DELETED)
    ).toBeFalsy();
  }, 20_000);
});
