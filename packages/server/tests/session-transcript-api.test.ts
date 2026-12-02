import type { AgentToolSet } from "@workspace/agent";
import type { AgentAssistantStep, AgentTurn } from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";
import {
  assistantStep,
  assistantTurn,
  userTurn,
} from "./helpers/compaction-fixtures";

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
});
