import type { AgentToolSet } from "@workspace/agent";
import type { AgentAssistantStep, AgentTurn } from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { turn_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";
import {
  assistantStep,
  assistantTurn,
  userTurn,
} from "./helpers/compaction-fixtures";

let authHeaders: { readonly authorization: string };

let server: TestServer;
const SESSION_ID = "s-long";
const SUBAGENT_ID = "sub-live-1";

async function seedLongSession(): Promise<void> {
  const { store } = server.runtime;

  await store.saveSession({
    id: SESSION_ID,
    title: "long session",
    metadata: {},
    projectId: null,
  });
  await store.saveSession({
    id: SUBAGENT_ID,
    title: "research child",
    metadata: {},
    kind: "subagent",
    parentSessionId: SESSION_ID,
    parentToolCallId: "tc-sub-1",
    subagentName: "AGENT-1",
    projectId: null,
  });
  await store.setActiveStream(SUBAGENT_ID, "sub-stream-1", {
    recordActivity: false,
  });

  await store.saveTurn(
    {
      id: "u1",
      sessionId: SESSION_ID,
      type: "user",
      metadata: {},
      parentId: null,
      createdAt: new Date(1),
      content: userTurn("u1", "first question"),
    },
    { head: true }
  );

  // Build an assistant turn with 120 steps:
  // - step 0..117: tool steps (step 10 starts a subagent)
  // - step 118: approval-requested tool (surfaced)
  // - step 119: final answer text (surfaced)
  const steps: AgentAssistantStep<AgentToolSet>[] = Array.from(
    { length: 118 },
    (_, index) => {
      if (index === 10) {
        return {
          id: "step-10",
          type: "assistant",
          createdAt: 10,
          completedAt: 11,
          status: "done",
          request: unrecordedRequestOf("test-model"),
          content: [
            {
              type: "tool-create-subagent",
              toolCallId: "tc-sub-1",
              rawInput: "{}",
              state: "output-available",
              input: {
                subagent_type: "research",
                description: "Inspect module",
                prompt: "inspect",
              },
              output: {
                output: "started",
                code: "ok",
                metadata: {
                  status: "started",
                  name: "AGENT-1",
                  sessionId: SUBAGENT_ID,
                },
              },
            },
          ],
        } as AgentAssistantStep<AgentToolSet>;
      }
      return {
        id: `step-${index}`,
        type: "assistant",
        createdAt: index,
        completedAt: index + 1,
        status: "done",
        request: unrecordedRequestOf("test-model"),
        content: [
          {
            type: "tool-read-file",
            toolCallId: `tc-${index}`,
            rawInput: "{}",
            state: "output-available",
            input: { path: `file-${index}.ts` },
            output: { output: "ok", code: "ok" },
          },
        ],
      } as AgentAssistantStep<AgentToolSet>;
    }
  );
  steps.push({
    id: "step-118",
    type: "assistant",
    createdAt: 118,
    completedAt: 119,
    status: "wait_review",
    request: unrecordedRequestOf("test-model"),
    content: [
      {
        type: "tool-edit-file",
        toolCallId: "tc-pending",
        rawInput: "{}",
        state: "approval-requested",
        input: {
          path: "app.ts",
          edits: [{ oldText: "a", newText: "b" }],
        },
        approval: { id: "apr-1", createdAt: 118 },
      },
    ],
  } as AgentAssistantStep<AgentToolSet>);
  steps.push(assistantStep("step-119", { text: "Final answer text." }));

  await store.saveTurn(
    {
      id: "a1",
      sessionId: SESSION_ID,
      type: "assistant",
      metadata: {},
      parentId: "u1",
      createdAt: new Date(200),
      content: {
        ...assistantTurn("a1", steps),
        status: "wait_review",
      } as AgentTurn<AgentToolSet>,
    },
    { head: true }
  );
  await store.saveTurn(
    {
      id: "u2",
      sessionId: SESSION_ID,
      type: "user",
      metadata: { steering: true },
      parentId: "a1",
      createdAt: new Date(300),
      content: userTurn("u2", "follow-up"),
    },
    { head: true }
  );
}

describe("session transcript and step pagination endpoints", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-transcript-api-");
    ({ authHeaders } = server);
    await seedLongSession();
  });

  afterAll(async () => {
    await server.close();
  });

  test("pages latest turns upward and surfaces only summary-pointed steps with live subagent statuses", async () => {
    const latestPage = await server.client.session.listSessionTranscript({
      sessionId: SESSION_ID,
      limit: 2,
    });
    const olderPage = await server.client.session.listSessionTranscript({
      sessionId: SESSION_ID,
      beforeTurnId: latestPage.nextBeforeTurnId,
      limit: 2,
    });

    expect({
      latestIds: latestPage.items.map((item) => item.id),
      latestHasMore: latestPage.hasMore,
      nextBeforeTurnId: latestPage.nextBeforeTurnId,
      subagentStatuses: latestPage.subagentStatuses,
      a1StepCount: latestPage.items[0]?.summary.stepCount,
      a1SurfacedSeqs: latestPage.items[0]?.surfacedSteps.map(
        (entry) => entry.stepSeq
      ),
    }).toStrictEqual({
      latestIds: ["a1", "u2"],
      latestHasMore: true,
      nextBeforeTurnId: "a1",
      subagentStatuses: { [SUBAGENT_ID]: "running" },
      a1StepCount: 120,
      a1SurfacedSeqs: [10, 118, 119],
    });

    expect({
      olderIds: olderPage.items.map((item) => item.id),
      olderHasMore: olderPage.hasMore,
      olderNextBefore: olderPage.nextBeforeTurnId,
    }).toStrictEqual({
      olderIds: ["u1"],
      olderHasMore: false,
      olderNextBefore: undefined,
    });
  });

  test("surfaces the whole chain of a turn written before the summary index existed", async () => {
    const { store } = server.runtime;
    const legacyId = "s-legacy";
    await store.saveSession({
      id: legacyId,
      title: "legacy",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "a-legacy",
        sessionId: legacyId,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: assistantTurn("a-legacy", [
          assistantStep("s-legacy-0", { text: "first note" }),
          assistantStep("s-legacy-1", { text: "final answer" }),
        ]),
      },
      { head: true }
    );
    // The summary column arrived in migration 0023; the writer that fills it
    // arrived later. A turn written between the two has step rows and a NULL
    // summary. The reader must still find the answer.
    await server.db
      .update(turn_table)
      .set({ summary: null })
      .where(eq(turn_table.sessionId, legacyId));

    const page = await server.client.session.listSessionTranscript({
      sessionId: legacyId,
    });

    expect({
      stepCount: page.items[0]?.summary.stepCount,
      surfacedSeqs: page.items[0]?.surfacedSteps.map((entry) => entry.stepSeq),
    }).toStrictEqual({
      stepCount: 2,
      surfacedSeqs: [0, 1],
    });
  });

  test("projects the same transcript under concise, detailed, and custom tag rules", async () => {
    const { store } = server.runtime;
    const projSession = "session-projection-api";
    await store.saveSession({
      id: projSession,
      title: "projection",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "a-proj",
        sessionId: projSession,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(10),
        content: assistantTurn("a-proj", [
          assistantStep("sp-0", { text: "intermediate note" }),
          {
            id: "sp-1",
            type: "assistant",
            createdAt: 11,
            completedAt: 12,
            status: "done",
            request: unrecordedRequestOf("m"),
            content: [
              {
                type: "tool-edit-file",
                toolCallId: "tc-proj-edit",
                rawInput: "{}",
                state: "output-available",
                input: { path: "src/x.ts", edits: [] },
                output: { code: "ok", output: "ok" },
              },
            ],
          } as AgentAssistantStep<AgentToolSet>,
          assistantStep("sp-2", { text: "final projected answer" }),
        ]),
      },
      { head: true }
    );

    const concise = await server.client.session.listSessionTranscript({
      sessionId: projSession,
      projection: { preset: "concise" },
    });
    expect(
      concise.items[0]?.surfacedSteps.map((entry) => entry.stepSeq)
    ).toStrictEqual([2]);

    const withEdits = await server.client.session.listSessionTranscript({
      sessionId: projSession,
      projection: {
        preset: "concise",
        includeTags: ["tool:edit-file"],
      },
    });
    expect(
      withEdits.items[0]?.surfacedSteps.map((entry) => entry.stepSeq)
    ).toStrictEqual([1, 2]);

    const detailedCapped = await server.client.session.listSessionTranscript({
      sessionId: projSession,
      projection: { preset: "detailed", stepLimitPerTurn: 2 },
    });
    expect(
      detailedCapped.items[0]?.surfacedSteps.map((entry) => entry.stepSeq)
    ).toStrictEqual([1, 2]);
    expect(detailedCapped.items[0]?.hasEarlierSteps).toBeTruthy();
  });

  test("pages a long turn step chain backward from the newest steps", async () => {
    const newestSteps = await server.client.session.listTurnSteps({
      sessionId: SESSION_ID,
      turnId: "a1",
      limit: 50,
    });
    const middleSteps = await server.client.session.listTurnSteps({
      sessionId: SESSION_ID,
      turnId: "a1",
      beforeStepSeq: newestSteps.nextBeforeStepSeq,
      limit: 50,
    });

    expect({
      newestCount: newestSteps.steps.length,
      newestFirst: newestSteps.steps[0]?.stepSeq,
      newestLast: newestSteps.steps.at(-1)?.stepSeq,
      newestHasMore: newestSteps.hasMore,
      nextBeforeStepSeq: newestSteps.nextBeforeStepSeq,
    }).toStrictEqual({
      newestCount: 50,
      newestFirst: 70,
      newestLast: 119,
      newestHasMore: true,
      nextBeforeStepSeq: 70,
    });

    expect({
      middleCount: middleSteps.steps.length,
      middleFirst: middleSteps.steps[0]?.stepSeq,
      middleLast: middleSteps.steps.at(-1)?.stepSeq,
      middleHasMore: middleSteps.hasMore,
    }).toStrictEqual({
      middleCount: 50,
      middleFirst: 20,
      middleLast: 69,
      middleHasMore: true,
    });
  });

  test("reads ancestor turn steps on a forked session", async () => {
    const forkId = "s-forked";
    await server.runtime.store.saveSession({
      id: forkId,
      title: "forked",
      metadata: {},
      forkedFromSessionId: SESSION_ID,
      activeHeadId: "a1",
      projectId: null,
    });

    const forkedSteps = await server.client.session.listTurnSteps({
      sessionId: forkId,
      turnId: "a1",
      limit: 10,
    });

    expect({
      first: forkedSteps.steps[0]?.stepSeq,
      last: forkedSteps.steps.at(-1)?.stepSeq,
    }).toStrictEqual({
      first: 110,
      last: 119,
    });
  });

  test("coerces OpenAPI GET query parameters and rejects invalid cursor combinations", async () => {
    const transcriptRes = await server.app.request(
      `/api/openapi/sessions/${SESSION_ID}/transcript?limit=2`,
      { headers: authHeaders }
    );
    const stepsRes = await server.app.request(
      `/api/openapi/sessions/${SESSION_ID}/turns/a1/steps?limit=10&beforeStepSeq=70`,
      { headers: authHeaders }
    );
    const conflictRes = await server.app.request(
      `/api/openapi/sessions/${SESSION_ID}/turns/a1/steps?beforeStepSeq=70&afterStepSeq=10`,
      { headers: authHeaders }
    );
    const badLimitRes = await server.app.request(
      `/api/openapi/sessions/${SESSION_ID}/transcript?limit=101`,
      { headers: authHeaders }
    );

    const transcriptBody = (await transcriptRes.json()) as {
      items: { id: string }[];
    };
    const stepsBody = (await stepsRes.json()) as {
      steps: { stepSeq: number }[];
    };

    expect(transcriptRes.status).toBe(200);
    expect(transcriptBody.items.map((item) => item.id)).toStrictEqual([
      "a1",
      "u2",
    ]);
    expect(stepsRes.status).toBe(200);
    expect([
      stepsBody.steps[0]?.stepSeq,
      stepsBody.steps.at(-1)?.stepSeq,
    ]).toStrictEqual([60, 69]);
    expect([conflictRes.status, badLimitRes.status]).toStrictEqual([400, 400]);
  });

  test("blocks listTurnSteps on abandoned branch turns and soft-deleted sessions", async () => {
    const { store } = server.runtime;
    const isolatedId = "s-isolated";
    await store.saveSession({
      id: isolatedId,
      title: "isolated",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "u-iso",
        sessionId: isolatedId,
        type: "user",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: userTurn("u-iso", "start"),
      },
      { head: true }
    );
    await store.saveTurn(
      {
        id: "a-active",
        sessionId: isolatedId,
        type: "assistant",
        metadata: {},
        parentId: "u-iso",
        createdAt: new Date(2),
        content: assistantTurn("a-active", [
          assistantStep("s-act", { text: "active answer" }),
        ]),
      },
      { head: true }
    );
    await store.saveTurn(
      {
        id: "a-abandoned",
        sessionId: isolatedId,
        type: "assistant",
        metadata: {},
        parentId: "u-iso",
        createdAt: new Date(3),
        content: assistantTurn("a-abandoned", [
          assistantStep("s-ab", { text: "abandoned answer" }),
        ]),
      },
      { head: false }
    );

    const abandoned = await server.client.session.listTurnSteps({
      sessionId: isolatedId,
      turnId: "a-abandoned",
    });
    expect(abandoned).toStrictEqual({ steps: [], hasMore: false });

    await store.deleteSession(isolatedId, new Date(10));

    await expect(
      server.client.session.listTurnSteps({
        sessionId: isolatedId,
        turnId: "a-active",
      })
    ).resolves.toStrictEqual({ steps: [], hasMore: false });
    await expect(
      server.client.session.listSessionTranscript({ sessionId: isolatedId })
    ).resolves.toStrictEqual({
      items: [],
      subagentStatuses: {},
      hasMore: false,
    });
  });

  test("pages forked transcript across ancestor turns and handles unknown cursors", async () => {
    const { store } = server.runtime;
    const forkId = "s-forked-page";
    await store.saveSession({
      id: forkId,
      title: "forked page",
      metadata: {},
      forkedFromSessionId: SESSION_ID,
      activeHeadId: "a1",
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "u-child",
        sessionId: forkId,
        type: "user",
        metadata: {},
        parentId: "a1",
        createdAt: new Date(400),
        content: userTurn("u-child", "fork prompt"),
      },
      { head: true }
    );

    const first = await server.client.session.listSessionTranscript({
      sessionId: forkId,
      limit: 2,
    });
    const second = await server.client.session.listSessionTranscript({
      sessionId: forkId,
      beforeTurnId: first.nextBeforeTurnId,
      limit: 2,
    });
    const unknown = await server.client.session.listSessionTranscript({
      sessionId: forkId,
      beforeTurnId: "missing-turn",
    });

    expect(first.items.map((item) => item.id)).toStrictEqual(["a1", "u-child"]);
    expect(second.items.map((item) => item.id)).toStrictEqual(["u1"]);
    expect(second.hasMore).toBeFalsy();
    expect(unknown.items.map((item) => item.id)).toStrictEqual([
      "u1",
      "a1",
      "u-child",
    ]);
    expect(unknown.hasMore).toBeFalsy();
  });

  test("hides activeStreamId steps while preserving prior-run surfaced steps on streaming turns", async () => {
    const { store } = server.runtime;
    const streamSessionId = "s-streaming-page";
    await store.saveSession({
      id: streamSessionId,
      title: "streaming",
      metadata: {},
      projectId: null,
    });
    await store.setActiveStream(streamSessionId, "run-active", {
      recordActivity: false,
    });

    await store.beginTurn({
      turn: {
        id: "a-live",
        sessionId: streamSessionId,
        type: "assistant",
        metadata: {},
        parentId: null,
        runId: "run-prior",
        createdAt: new Date(1),
        content: {
          ...assistantTurn("a-live", []),
          status: "streaming",
        },
      },
    });
    await store.saveStep({
      stepId: "s-prior",
      turnId: "a-live",
      sessionId: streamSessionId,
      seq: 0,
      streamId: "run-prior",
      type: "assistant",
      status: "done",
      content: {
        id: "s-prior",
        type: "assistant",
        createdAt: 2,
        completedAt: 2,
        status: "done",
        request: unrecordedRequestOf("test-model"),
        content: [
          {
            type: "tool-create-subagent",
            toolCallId: "tc-live-sub",
            rawInput: "{}",
            state: "output-available",
            input: {
              subagent_type: "research",
              description: "Prior step",
              prompt: "inspect",
            },
            output: {
              output: "started",
              code: "ok",
              metadata: {
                status: "started",
                name: "AGENT-PRIOR",
                sessionId: SUBAGENT_ID,
              },
            },
          },
        ],
      } as AgentAssistantStep<AgentToolSet>,
      createdAt: new Date(2),
      updatedAt: new Date(2),
    });
    await store.saveStep({
      stepId: "s-active",
      turnId: "a-live",
      sessionId: streamSessionId,
      seq: 1,
      streamId: "run-active",
      type: "assistant",
      status: "done",
      content: assistantStep("s-active", { text: "from active run" }),
      createdAt: new Date(3),
      updatedAt: new Date(3),
    });

    const page = await server.client.session.listSessionTranscript({
      sessionId: streamSessionId,
    });

    expect(page.items).toHaveLength(1);
    expect(
      page.items[0]?.surfacedSteps.map((entry) => entry.step.id)
    ).toStrictEqual(["s-prior"]);
  });
});
