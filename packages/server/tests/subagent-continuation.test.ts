/**
 * A real subagent run against the fake provider, read back from the record.
 *
 * The seam is the runner and its supervisor: the parent run starts a child and
 * ends first, the child keeps working, and its queued continuation assembles
 * the parent session again from the latest configuration. The assertions are
 * the promises of the design: the child survives its parent's run, the
 * continuation keeps the child's frozen Approval Policy, and it runs with real
 * tools rather than the empty shell of a disposed assembly.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { USER_MESSAGE_INBOX_KIND } from "@workspace/agent-client";
import type { AgentUserTurn } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;
let fakeProvider: FakeProvider;
let client: AppRouterClient;
let store: SQLiteStore;

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };
// The parent's configuration changes between its run and the child's
// continuation; the next run must use this model, not the one the run held.
const SECOND_MODEL = { providerId: "test-provider", modelId: "test-model-2" };
const SESSION = "subagent-continuation-parent";

const PARENT_PROMPT = "You are the assistant in this session.";
const SUBAGENT_PROMPT = "You are a subagent launched by a parent agent";

const userTurn = (id: string, text: string): AgentUserTurn => ({
  id,
  type: "user",
  createdAt: Date.now(),
  status: "done",
  content: [
    {
      id: `${id}-step`,
      type: "user",
      createdAt: Date.now(),
      status: "done",
      content: [{ type: "text", text, createdAt: Date.now() }],
    },
  ],
});

/**
 * The four answers, in the order the two sessions ask for them.
 *
 * The parent and the child share one provider and one model, so a rule tells
 * them apart by the identity sentence of their system prompt. The child's first
 * answer is slow: the parent must finish its run while the child still streams.
 */
const RULES = [
  {
    when: { stream: true, bodyContains: PARENT_PROMPT },
    toolCall: {
      name: "create-subagent",
      args: {
        subagent_type: "general",
        description: "slow child",
        prompt: "Wait for the second sentence.",
      },
    },
  },
  {
    when: { stream: true, bodyContains: SUBAGENT_PROMPT },
    slow: { firstChunkMs: 3000 },
    answer: "child report one",
  },
  {
    when: { stream: true, bodyContains: PARENT_PROMPT },
    answer: "parent done",
  },
  {
    when: { stream: true, bodyContains: SUBAGENT_PROMPT },
    answer: "child report two",
  },
  // The session title goes to the same provider as a non-stream request.
  { when: { stream: false }, answer: "Continuation" },
  // Each settled child writes its parent a completion notice, and each notice
  // wakes one more parent run. These rules cover those runs, so the shutdown
  // has no run to wait on.
  ...Array.from({ length: 3 }, () => ({
    when: { stream: true },
    answer: "noted",
  })),
];

const childIdOf = async (): Promise<string | undefined> => {
  const children = await store.listChildSessions(SESSION);
  return children.find((child) => child.kind === "subagent")?.id;
};

const assistantTurnsOf = async (sessionId: string) => {
  const turns = await store.getBranchTurns(sessionId);
  return turns.filter((turn) => turn.content.type === "assistant");
};

describe("a subagent continuation after the parent run ended", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: { name: "subagent-continuation", rules: RULES },
    });
    server = await createTestServer("aify-subagent-continuation-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    await client.setting.update({
      providers: [
        {
          id: TEST_MODEL.providerId,
          name: "Test",
          protocol: "chat-completions",
          baseURL: fakeProvider.baseURL,
          apiKey: "test",
          active: true,
          models: [
            { id: TEST_MODEL.modelId, name: "Test", active: true },
            { id: SECOND_MODEL.modelId, name: "Test 2", active: true },
          ],
        },
      ],
    });
  });

  afterAll(async () => {
    try {
      await server.close();
    } finally {
      await fakeProvider.close();
    }
  });

  test("keeps its frozen policy and the parent's latest tools", async () => {
    await client.session.createSession({
      sessionId: SESSION,
      model: TEST_MODEL,
      approvalPolicy: "edit",
      turns: [userTurn("u1", "Delegate the slow task, then answer.")],
    });

    // The child starts its first run while the parent is still working.
    let childId: string | undefined;
    await vi.waitFor(
      async () => {
        childId = await childIdOf();
        if (childId === undefined) {
          throw new Error("the parent started no child yet");
        }
        const child = await store.getSessionById(childId);
        if (child === null || child.activeStreamId === null) {
          throw new Error("the child has not opened its run yet");
        }
      },
      { interval: 20, timeout: 10_000 }
    );

    const childSessionId = childId!;
    const childBefore = await store.getSessionById(childSessionId);

    // The parent run ends first; its row keeps its own policy at the new value.
    await vi.waitFor(
      async () => {
        const parent = await store.getSessionById(SESSION);
        if (parent?.status !== "done") {
          throw new Error(`the parent run is not settled: ${parent?.status}`);
        }
      },
      { interval: 20, timeout: 10_000 }
    );
    await client.session.setApprovalPolicy({
      sessionId: SESSION,
      approvalPolicy: "readonly",
    });
    // The payload a continuation resolves is the parent's latest one.
    await store.setLastPayload(SESSION, { model: SECOND_MODEL });

    // One sentence waits for the child's next run. It is a run-boundary item,
    // so the stream that is open does not claim it.
    await store.insertInboxItem({
      sessionId: childSessionId,
      kind: USER_MESSAGE_INBOX_KIND,
      dedupeKey: "continuation-probe",
      deliverAt: "run-boundary",
      content: userTurn("u2", "Now report the second thing."),
      payload: { model: TEST_MODEL },
    });

    await vi.waitFor(
      async () => {
        const turns = await assistantTurnsOf(childSessionId);
        // The turn row appears before its step settles; read only finished
        // turns, or the answer below is not there yet.
        const settled = turns.filter(
          (turn) =>
            turn.content.status === "done" &&
            turn.content.content.some((entry) => entry.type === "assistant")
        );
        if (settled.length < 2) {
          throw new Error(
            `the continuation has not settled: ${settled.length} of 2`
          );
        }
      },
      { interval: 50, timeout: 20_000 }
    );

    const turns = await assistantTurnsOf(childSessionId);
    const answers = turns.map((turn) => {
      const step = turn.content.content.find(
        (entry) => entry.type === "assistant"
      );
      if (step?.type !== "assistant") {
        throw new Error("an assistant turn holds no assistant step");
      }
      const text = step.content.find((part) => part.type === "text");
      return {
        text: text?.type === "text" ? text.text : "",
        approvalPolicy: step.request.approvalPolicy,
        model: step.request.model,
        tools: step.request.tools,
      };
    });

    // The child answered its first brief, then the queued sentence in a new run.
    expect(answers.map((answer) => answer.text)).toStrictEqual([
      "child report one",
      "child report two",
    ]);

    // The continuation used the child's frozen policy, not the parent's new row.
    expect(answers[1]?.approvalPolicy).toBe("edit");
    // It also used the parent's latest model, not the one its first run held.
    expect(answers[1]?.model).toBe(SECOND_MODEL.modelId);

    // It assembled a real tool set, not the empty shell of a disposed parent.
    const toolsBody = readFileSync(
      path.join(
        server.dataDir,
        "sessions",
        // The child shares the parent's session directory.
        SESSION,
        "requests",
        answers[1]!.tools.sha256
      ),
      "utf-8"
    );
    expect(toolsBody).toContain("read-file");

    // The child's row never took the parent's later policy.
    // The child copied the parent's policy at its creation, and its row never
    // took the later one.
    const childAfter = await store.getSessionById(childSessionId);
    expect({
      before: childBefore?.approvalPolicy,
      after: childAfter?.approvalPolicy,
    }).toStrictEqual({ before: "edit", after: "edit" });
    // The case waits on two real runs of one process; five seconds is the
    // default, not this test's budget.
  }, 60_000);
});
