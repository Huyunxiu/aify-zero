/**
 * Side Sessions through the real app, a real database, and a real Runner.
 *
 * The seam is the oRPC session routes: every case creates, lists, stops,
 * deletes, or promotes through the same client a window uses. Runs are real:
 * the fake provider answers them, so the transcript and the outbox are the ones
 * the product writes.
 */
import path from "node:path";

import type { AgentToolSet } from "@workspace/agent";
import type { AgentTurn, AgentUserTurn } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider, Scenario } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";
import {
  assistantStep,
  assistantTurn,
  userTurn,
} from "./helpers/compaction-fixtures";

// A first run on this machine takes about five seconds: the default budget is
// the slowest first call, not the behaviour under test.
vi.setConfig({ hookTimeout: 30_000, testTimeout: 20_000 });

let server: TestServer;
let fakeProvider: FakeProvider;
let client: AppRouterClient;
let store: SQLiteStore;

const MODEL = { providerId: "test-provider", modelId: "test-model" } as const;

/**
 * A provider that answers every streamed call.
 *
 * A rule is consumed once, and a case here runs several sessions over one
 * provider, so the scene holds one answer per expected call. The title
 * generator asks without a stream, and its rule sits last so it is never spent
 * on a conversation.
 */
const SCENARIO: Scenario = {
  models: ["fake-fast"],
  name: "side-session",
  rules: [
    ...Array.from({ length: 40 }, () => ({
      answer: "A side answer.",
      when: { stream: true },
    })),
    ...Array.from({ length: 40 }, () => ({
      answer: "Side",
      when: { stream: false },
    })),
  ],
};

/** One user turn, in the shape a Composer sends. */
function userTurnOf(id: string, text: string): AgentUserTurn {
  const now = Date.now();

  return {
    id,
    type: "user",
    createdAt: now,
    status: "done",
    content: [
      {
        id: `${id}-step`,
        type: "user",
        createdAt: now,
        status: "done",
        content: [{ type: "text", text, createdAt: now }],
      },
    ],
  };
}

/** Wait until the row reports the state a case expects. */
async function waitForStatus(sessionId: string, status: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const session = await store.getSessionById(sessionId);
      if (session?.status !== status) {
        throw new Error(
          `${sessionId} is ${session?.status ?? "absent"}, not ${status}`
        );
      }
    },
    { interval: 50, timeout: 15_000 }
  );
}

/** A host session with one settled answer, so a Side Session can inherit it. */
async function createSettledHost(
  sessionId: string,
  text = "hello"
): Promise<void> {
  await client.session.createSession({
    model: MODEL,
    sessionId,
    turns: [userTurnOf(`${sessionId}-u1`, text)],
  });
  await waitForStatus(sessionId, "done");
}

/** Seed a branch of turns under one session; the last turn becomes the head. */
async function seedBranch(
  sessionId: string,
  turns: readonly AgentTurn<AgentToolSet>[]
): Promise<void> {
  await store.saveSession({ id: sessionId, metadata: {}, title: "seeded" });
  for (const [index, turn] of turns.entries()) {
    await store.saveTurn(
      {
        content: turn,
        createdAt: new Date(index + 1),
        id: turn.id,
        metadata: {},
        parentId: index === 0 ? null : turns[index - 1]!.id,
        sessionId,
        type: turn.type,
      },
      index === turns.length - 1 ? { head: true } : undefined
    );
  }
}

/** Mark a row as running without a real stream: the scene setup of a busy row. */
async function markRunning(sessionId: string, runId: string): Promise<void> {
  await store.startRun({
    at: Date.now(),
    runId,
    sessionId,
    trigger: "host",
  });
  await store.setActiveStream(sessionId, runId, { recordActivity: false });
}

describe("a Side Session", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({ scenario: SCENARIO });
    server = await createTestServer("aify-side-session-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    await client.setting.update({
      providers: [
        {
          active: true,
          apiKey: "test",
          baseURL: fakeProvider.baseURL,
          id: MODEL.providerId,
          models: [{ active: true, id: MODEL.modelId, name: "Test" }],
          name: "Test",
          protocol: "chat-completions",
        },
      ],
    });
  });

  afterAll(async () => {
    try {
      await server.close();
    } finally {
      await fakeProvider.close();
      vi.unstubAllEnvs();
    }
  });

  test("inherits the latest settled answer and stays out of the session list", async () => {
    const hostId = "host-inherit";
    await createSettledHost(hostId);

    const { sessionId } = await client.session.createSideSession({
      sessionId: hostId,
    });

    const row = await store.getSessionById(sessionId);
    const host = await store.getSessionById(hostId);
    const hostBranch = await store.listTurnSummaries(hostId);
    const lastAnswer = hostBranch.findLast((turn) => turn.type === "assistant");

    expect(row).toMatchObject({
      kind: "side",
      parentSessionId: hostId,
      forkedFromSessionId: hostId,
      activeHeadId: lastAnswer?.id,
      title: "",
      botId: host?.botId,
      projectId: host?.projectId,
      approvalPolicy: host?.approvalPolicy,
    });
    // Zero copy: the inherited branch is the host's branch, read through the
    // pointer, and the side row owns no turn of its own.
    const sideBranch = await store.getBranchTurns(sessionId);
    expect(sideBranch.map((turn) => turn.id)).toStrictEqual(
      hostBranch.map((turn) => turn.id)
    );

    const list = await client.session.listSessions({ direction: "desc" });
    expect(list.sessions.map((session) => session.id)).not.toContain(sessionId);

    const sides = await client.session.listSideSessions({ sessionId: hostId });
    expect(sides.sessions.map((session) => session.id)).toStrictEqual([
      sessionId,
    ]);
  });

  test("anchors on the latest settled answer, not the head turn", async () => {
    const hostId = "host-anchor";
    await seedBranch(hostId, [
      userTurn("anchor-u1", "first question"),
      assistantTurn("anchor-a1", [
        assistantStep("anchor-s1", { text: "the answer" }),
      ]),
      userTurn("anchor-u2", "a question still open"),
    ]);

    const { sessionId } = await client.session.createSideSession({
      sessionId: hostId,
    });

    await expect(store.getSessionById(sessionId)).resolves.toMatchObject({
      activeHeadId: "anchor-a1",
      forkedFromSessionId: hostId,
      kind: "side",
    });
  });

  test("skips an assistant turn that has not settled", async () => {
    const hostId = "host-anchor-running";
    const running = {
      ...assistantTurn("anchor-a2", [
        assistantStep("anchor-s2", { text: "still moving" }),
      ]),
      status: "running" as const,
    } as unknown as AgentTurn<AgentToolSet>;
    await seedBranch(hostId, [
      userTurn("running-u1", "first question"),
      assistantTurn("anchor-a1", [
        assistantStep("anchor-s1", { text: "the answer" }),
      ]),
      running,
    ]);

    const { sessionId } = await client.session.createSideSession({
      sessionId: hostId,
    });

    await expect(store.getSessionById(sessionId)).resolves.toMatchObject({
      activeHeadId: "anchor-a1",
    });
  });

  test("starts clean when the host has no settled answer yet", async () => {
    const hostId = "host-empty";
    await store.saveSession({ id: hostId, metadata: {}, title: "empty" });

    const { sessionId } = await client.session.createSideSession({
      sessionId: hostId,
    });

    await expect(store.getSessionById(sessionId)).resolves.toMatchObject({
      activeHeadId: null,
      forkedFromSessionId: null,
      kind: "side",
      parentSessionId: hostId,
    });
    await expect(store.getBranchTurns(sessionId)).resolves.toStrictEqual([]);
  });

  test("starts while the host is running", async () => {
    const hostId = "host-busy";
    await createSettledHost(hostId);
    await markRunning(hostId, "host-run-1");

    const { sessionId } = await client.session.createSideSession({
      sessionId: hostId,
    });

    await expect(store.getSessionById(sessionId)).resolves.toMatchObject({
      kind: "side",
      parentSessionId: hostId,
    });

    await store.clearActiveStream(hostId, "host-run-1", "idle", {
      recordActivity: false,
    });
  });

  test("queues its first prompt in the same request and answers it", async () => {
    const hostId = "host-prompt";
    await createSettledHost(hostId);

    const { sessionId } = await client.session.createSideSession({
      model: MODEL,
      sessionId: hostId,
      text: "what is the side question",
    });

    await waitForStatus(sessionId, "done");

    const branch = await store.getBranchTurns(sessionId);
    const asks: string[] = [];
    for (const turn of branch) {
      if (turn.content.type !== "user") {
        continue;
      }
      for (const step of turn.content.content) {
        for (const part of step.content) {
          if (part.type === "text") {
            asks.push(part.text);
          }
        }
      }
    }

    expect(asks).toContain("what is the side question");
    const hostTurns = await store.listTurnSummaries(hostId);
    expect(branch.length).toBeGreaterThan(hostTurns.length);

    // The Title Extension names the Side Session after its first user turn, so
    // tabs, the switcher, and a promoted session all show a real name.
    await vi.waitFor(
      async () => {
        const { session } = await client.session.getSession({ sessionId });
        if (session?.title === undefined || session.title === "") {
          throw new Error("the side session has no title yet");
        }
      },
      { interval: 50, timeout: 15_000 }
    );
  });

  test("keeps several side sessions and orders them by last activity", async () => {
    const hostId = "host-many";
    await createSettledHost(hostId);

    const first = await client.session.createSideSession({ sessionId: hostId });
    const second = await client.session.createSideSession({
      sessionId: hostId,
    });

    const before = await client.session.listSideSessions({ sessionId: hostId });
    expect(before.sessions.map((session) => session.id)).toStrictEqual([
      second.sessionId,
      first.sessionId,
    ]);

    // A turn in the older one moves it to the front: the list is by activity.
    await client.session.createSession({
      model: MODEL,
      sessionId: first.sessionId,
      turns: [userTurnOf("first-u2", "again")],
    });
    await waitForStatus(first.sessionId, "done");

    const after = await client.session.listSideSessions({ sessionId: hostId });
    expect(after.sessions.map((session) => session.id)[0]).toBe(
      first.sessionId
    );
  });

  test("is not stopped with its host", async () => {
    const hostId = "host-stop";
    const sideId = "side-stop";
    await store.saveSession({ id: hostId, metadata: {}, title: "host" });
    await store.saveSession({
      id: sideId,
      kind: "side",
      metadata: {},
      parentSessionId: hostId,
      title: "side",
    });
    await markRunning(sideId, "side-run-1");
    await store.insertInboxItem({
      content: userTurnOf("side-u2", "queued"),
      dedupeKey: "queued",
      deliverAt: "run-boundary",
      kind: "user-message",
      payload: { model: MODEL },
      sessionId: sideId,
    });

    await client.session.stopSession({ sessionId: hostId });

    // The side session keeps its run marker and its queued work.
    const { session: side } = await client.session.getSession({
      sessionId: sideId,
    });
    expect(side?.activeStreamId).toBe("side-run-1");
    const { items } = await client.session.listInboxItems({
      sessionId: sideId,
    });
    expect(items).toHaveLength(1);
  });

  test("blocks a host delete while it runs", async () => {
    const hostId = "host-delete-busy";
    const sideId = "side-delete-busy";
    await store.saveSession({ id: hostId, metadata: {}, title: "host" });
    await store.saveSession({
      id: sideId,
      kind: "side",
      metadata: {},
      parentSessionId: hostId,
      title: "side",
    });
    await markRunning(sideId, "side-run-2");

    await expect(
      client.session.deleteSession({ sessionId: hostId })
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });

    const { sessions } = await client.session.listSessions({
      direction: "desc",
    });
    expect(sessions.map((session) => session.id)).toContain(hostId);
  });

  test("goes with its host when both are idle, and releases both Sandboxes", async () => {
    const hostId = "host-cascade";
    await createSettledHost(hostId);
    const { sessionId: sideId } = await client.session.createSideSession({
      sessionId: hostId,
    });

    const acquire = async (sessionId: string) =>
      await server.runtime.sandboxes.acquire({
        projectDirs: [server.dataDir],
        sessionDir: path.join(server.dataDir, "sessions", sessionId),
        sessionId,
      });

    const hostBox = await acquire(hostId);
    const sideBox = await acquire(sideId);

    await client.session.deleteSession({ sessionId: hostId });

    await expect(store.findSessionRow(sideId)).resolves.toMatchObject({
      deletedAt: expect.any(Date) as unknown as Date,
    });
    await expect(
      client.session.listSideSessions({ sessionId: hostId })
    ).resolves.toStrictEqual({ sessions: [] });
    await expect(acquire(hostId)).resolves.not.toBe(hostBox);
    await expect(acquire(sideId)).resolves.not.toBe(sideBox);
  });

  test("becomes a top-level session when promoted, and keeps its history", async () => {
    const hostId = "host-promote";
    await createSettledHost(hostId);
    const { sessionId: sideId } = await client.session.createSideSession({
      model: MODEL,
      sessionId: hostId,
      text: "keep this answer",
    });
    await waitForStatus(sideId, "done");
    const branchBefore = await store.getBranchTurns(sideId);
    const before = branchBefore.map((turn) => turn.id);

    const promoted = await client.session.promoteSideSession({
      sessionId: sideId,
    });

    expect(promoted.session).toMatchObject({
      deletedAt: null,
      forkedFromSessionId: hostId,
      id: sideId,
      kind: "main",
      parentSessionId: null,
    });

    const list = await client.session.listSessions({ direction: "desc" });
    expect(list.sessions.map((session) => session.id)).toContain(sideId);
    await expect(
      client.session.listSideSessions({ sessionId: hostId })
    ).resolves.toStrictEqual({ sessions: [] });

    // The inherited and own turns stay readable after the former host is gone.
    await client.session.deleteSession({ sessionId: hostId });
    const branchAfter = await store.getBranchTurns(sideId);
    expect(branchAfter.map((turn) => turn.id)).toStrictEqual(before);
  });

  test("refuses to promote a session that is not one", async () => {
    const hostId = "host-not-side";
    await createSettledHost(hostId);

    await expect(
      client.session.promoteSideSession({ sessionId: hostId })
    ).rejects.toMatchObject({ code: "SESSION_NOT_SIDE" });
  });

  test("refuses to start under a session that is not a host", async () => {
    const hostId = "host-nested";
    await store.saveSession({ id: hostId, metadata: {}, title: "host" });
    const { sessionId: sideId } = await client.session.createSideSession({
      sessionId: hostId,
    });
    await store.saveSession({
      id: "subagent-host",
      kind: "subagent",
      metadata: {},
      parentSessionId: hostId,
      parentToolCallId: "call-host",
      title: "child",
    });

    await expect(
      client.session.createSideSession({ sessionId: sideId })
    ).rejects.toMatchObject({ code: "SESSION_NOT_RUNNABLE" });
    await expect(
      client.session.createSideSession({ sessionId: "subagent-host" })
    ).rejects.toMatchObject({ code: "SESSION_NOT_RUNNABLE" });
  });

  test("refuses to start under a host that is gone", async () => {
    const hostId = "host-gone";
    await store.saveSession({ id: hostId, metadata: {}, title: "host" });
    await client.session.deleteSession({ sessionId: hostId });

    await expect(
      client.session.createSideSession({ sessionId: hostId })
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    await expect(
      client.session.createSideSession({ sessionId: "never-existed" })
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  });

  test("can be promoted while it is running", async () => {
    const hostId = "host-promote-running";
    const sideId = "side-promote-running";
    await store.saveSession({ id: hostId, metadata: {}, title: "host" });
    await store.saveSession({
      id: sideId,
      kind: "side",
      metadata: {},
      parentSessionId: hostId,
      title: "side",
    });
    await markRunning(sideId, "side-run-3");

    const promoted = await client.session.promoteSideSession({
      sessionId: sideId,
    });

    expect(promoted.session).toMatchObject({
      id: sideId,
      kind: "main",
      parentSessionId: null,
    });
  });

  test("notifies when it settles off screen, and a read mark stops it", async () => {
    const hostId = "host-outbox";
    await createSettledHost(hostId);
    const { sessionId: sideId } = await client.session.createSideSession({
      model: MODEL,
      sessionId: hostId,
      text: "notify me",
    });
    await waitForStatus(sideId, "done");

    const candidates = async () =>
      await store.listOutboxCandidates({
        before: Date.now() + 60_000,
        limit: 100,
        since: 0,
      });

    const before = await candidates();
    expect(before.some((item) => item.sessionId === sideId)).toBeTruthy();

    await client.session.markSessionRead({ sessionId: sideId });

    const after = await candidates();
    expect(after.some((item) => item.sessionId === sideId)).toBeFalsy();
  });
});
