/**
 * Shutting the runner down while a subagent is still working.
 *
 * The child outlives its parent's run, so `shutdown()` has to stop it and wait
 * for it before the caller closes the store. The test runs a real parent and a
 * real child against the fake provider, shuts the runner down while the child
 * streams, and reads the runner and the child row back.
 */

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
const SESSION = "subagent-shutdown-parent";

const PARENT_PROMPT = "You are the assistant in this session.";
const SUBAGENT_PROMPT = "You are a subagent launched by a parent agent";

const userTurn = (id: string, text: string) => ({
  id,
  type: "user" as const,
  createdAt: Date.now(),
  status: "done" as const,
  content: [
    {
      id: `${id}-step`,
      type: "user" as const,
      createdAt: Date.now(),
      status: "done" as const,
      content: [{ type: "text" as const, text, createdAt: Date.now() }],
    },
  ],
});

const RULES = [
  {
    when: { stream: true, bodyContains: PARENT_PROMPT },
    toolCall: {
      name: "create-subagent",
      args: {
        subagent_type: "general",
        description: "slow child",
        prompt: "Keep working until someone deletes you.",
      },
    },
  },
  {
    when: { stream: true, bodyContains: SUBAGENT_PROMPT },
    // Long enough that the delete lands while this run is still open.
    slow: { firstChunkMs: 5000 },
    answer: "child too late",
  },
  {
    when: { stream: true, bodyContains: PARENT_PROMPT },
    answer: "parent done",
  },
  { when: { stream: false }, answer: "Delete" },
  ...Array.from({ length: 3 }, () => ({
    when: { stream: true },
    answer: "noted",
  })),
];

const childIdOf = async (): Promise<string | undefined> => {
  const children = await store.listChildSessions(SESSION);
  return children.find((child) => child.kind === "subagent")?.id;
};

describe("shutting the runner down with a live subagent", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: { name: "subagent-shutdown", rules: RULES },
    });
    server = await createTestServer("aify-subagent-shutdown-");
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
          models: [{ id: TEST_MODEL.modelId, name: "Test", active: true }],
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

  test("stops and settles the child before the caller closes the store", async () => {
    await client.session.createSession({
      sessionId: SESSION,
      model: TEST_MODEL,
      turns: [userTurn("u1", "Delegate the slow task, then answer.")],
    });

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

    // The parent's run is already done; only the child is live.
    await vi.waitFor(
      async () => {
        const parent = await store.getSessionById(SESSION);
        if (parent?.status !== "done") {
          throw new Error(`the parent run is not settled: ${parent?.status}`);
        }
      },
      { interval: 20, timeout: 10_000 }
    );

    await server.runtime.agentRunner.shutdown();

    // The child run is over and its row records the stop; nothing is live.
    const child = await store.getSessionById(childId!);
    expect(child?.activeStreamId).toBeNull();
    expect(child?.status).toBe("canceled");
    expect(server.runtime.agentRunner.state().running).toStrictEqual([]);
  }, 20_000);
});
