import { createAgentRunner, createSessionAgent } from "@workspace/agent";
import type {
  AgentRunner,
  AgentRunnerStore,
  SessionRecord,
  TurnWrite,
} from "@workspace/agent";
import type { DeliverAt } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing/fake-provider";
import { createHostSandbox } from "@workspace/sandbox";
import { describe, expect, test, vi } from "vitest";

const session = (id: string): SessionRecord => ({
  id,
  title: "Public API session",
  metadata: {},
  botId: "default",
  delegateBotId: null,
  projectId: "p1",
  kind: "main",
  activeHeadId: null,
  activeStreamId: null,
  status: "idle",
  forkedFromSessionId: null,
  parentSessionId: null,
  parentToolCallId: null,
  subagentName: null,
  lastPayload: null,
  approvalPolicy: "edit",
  deletedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

type Turn = Parameters<AgentRunner["enqueue"]>[0]["turn"];

const turn = (id: string): Turn =>
  ({
    id,
    type: "user",
    createdAt: 1,
    status: "done",
    content: [
      {
        id: `${id}-step`,
        type: "user",
        createdAt: 1,
        status: "done",
        content: [{ type: "text", text: id, createdAt: 1 }],
      },
    ],
  }) as Turn;

/** Minimal in-memory store backing one full `enqueue -> stream -> settle` run. */
class Store {
  readonly sessions = new Map<string, SessionRecord>();
  readonly cleared: string[] = [];
  readonly inbox: {
    seq: number;
    id: string;
    sessionId: string;
    kind: "user-message";
    dedupeKey: string;
    deliverAt: DeliverAt;
    content: Turn;
    payload: { model: { providerId: string; modelId: string } };
    createdAt: number;
  }[] = [];

  constructor(entry: SessionRecord) {
    this.sessions.set(entry.id, entry);
  }

  getSessionById(id: string) {
    return Promise.resolve(this.sessions.get(id) ?? null);
  }

  findSessionRow(id: string) {
    return Promise.resolve(this.sessions.get(id) ?? null);
  }

  setLastPayload() {
    return Promise.resolve(1);
  }

  saveSession(write: { id: string }) {
    this.sessions.set(write.id, session(write.id));
    return Promise.resolve(true);
  }

  insertInboxItem(input: {
    sessionId: string;
    dedupeKey: string;
    deliverAt: DeliverAt;
    content: Turn;
    payload: { model: { providerId: string; modelId: string } };
  }) {
    const item = {
      seq: this.inbox.length,
      id: `${input.sessionId}-${input.dedupeKey}`,
      sessionId: input.sessionId,
      kind: "user-message" as const,
      dedupeKey: input.dedupeKey,
      deliverAt: input.deliverAt,
      content: input.content,
      payload: input.payload,
      createdAt: 1,
    };
    this.inbox.push(item);
    return Promise.resolve(item);
  }

  listInboxItems(sessionId: string, options?: { deliverAt?: DeliverAt }) {
    return Promise.resolve(
      this.inbox.filter(
        (item) =>
          item.sessionId === sessionId &&
          (options?.deliverAt === undefined ||
            item.deliverAt === options.deliverAt)
      )
    );
  }

  saveClaimedTurns(input: {
    sessionId: string;
    claims: readonly { inboxId: string; turn: TurnWrite }[];
  }) {
    const claimedIds = new Set(input.claims.map((claim) => claim.inboxId));
    for (let i = this.inbox.length - 1; i >= 0; i -= 1) {
      const item = this.inbox[i];
      if (
        item &&
        item.sessionId === input.sessionId &&
        claimedIds.has(item.id)
      ) {
        this.inbox.splice(i, 1);
      }
    }
    return Promise.resolve(input.claims.map((claim) => claim.turn.id));
  }

  listPendingInboxSessionIds() {
    return Promise.resolve([]);
  }

  listInterruptedSessions() {
    return Promise.resolve([]);
  }

  listSessionsHoldingAnAnswer() {
    return Promise.resolve([]);
  }

  getBranchTurns() {
    return Promise.resolve([]);
  }

  modelHistoryStartTurnId() {
    return Promise.resolve();
  }

  startRun() {
    return Promise.resolve();
  }

  endRun() {
    return Promise.resolve();
  }

  appendAction() {
    return Promise.resolve(0);
  }

  appendSessionEvent() {
    return Promise.resolve(0);
  }

  listOpenRuns() {
    return Promise.resolve([]);
  }

  appendRecovery() {
    return Promise.resolve();
  }

  listSessionEvents() {
    return Promise.resolve([]);
  }

  listTurnSteps() {
    return Promise.resolve({ steps: [], hasMore: false });
  }

  listTurnSummaries() {
    return Promise.resolve([]);
  }

  rebuildTurns() {
    return Promise.resolve([]);
  }

  setActiveStream(sessionId: string, streamId: string) {
    const row = this.sessions.get(sessionId);
    if (row) {
      row.activeStreamId = streamId;
      row.status = "running";
    }
    return Promise.resolve(1);
  }

  clearActiveStream(sessionId: string, streamId: string) {
    this.cleared.push(streamId);
    const row = this.sessions.get(sessionId);
    if (row?.activeStreamId === streamId) {
      row.activeStreamId = null;
      row.status = "done";
    }
    return Promise.resolve(1);
  }

  listChildSessions() {
    return Promise.resolve([]);
  }

  beginTurn() {
    return Promise.resolve();
  }

  saveStep() {
    return Promise.resolve(1);
  }

  saveTurn() {
    return Promise.resolve(1);
  }

  updateTurn() {
    return Promise.resolve(1);
  }
}

describe("public API", () => {
  test("enqueue runs a full real assembly and model stream using only package root exports", async () => {
    const provider = await startFakeProvider({
      scenario: {
        name: "test-model",
        rules: [{ answer: "Hello from fake provider" }],
      },
    });
    const store = new Store(session("s1"));
    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: ({ sessionId }) => ({
        resolveModel: (ref) => ({
          ref,
          name: "test-provider",
          protocol: "chat-completions",
          baseURL: provider.baseURL,
          apiKey: "test-key",
        }),
        projectDirs: ["/tmp"],
        sessionDir: `/tmp/sessions/${sessionId}`,
        sandbox: createHostSandbox({
          id: sessionId,
          projectDirs: ["/tmp"],
          sessionDir: `/tmp/sessions/${sessionId}`,
        }),
      }),
    });

    try {
      await runner.createSession({ sessionId: "s1" });
      await runner.enqueue({
        sessionId: "s1",
        turn: turn("turn-1"),
        model: { providerId: "test-provider", modelId: "test-model" },
      });

      // A real assembly, a real stream, and a host sandbox: one second is the
      // `vi.waitFor` default, not this case's budget on a loaded machine.
      await vi.waitFor(
        () => {
          expect(store.cleared).toHaveLength(1);
          expect(runner.state().paused).toStrictEqual([]);
        },
        { interval: 20, timeout: 15_000 }
      );
      expect(provider.requests).toHaveLength(1);
    } finally {
      await runner.shutdown();
      await provider.close();
    }
  });

  test("keeps createSessionAgent exported and omits internal helpers", async () => {
    const pkg = await import("@workspace/agent");

    expect(pkg.createSessionAgent).toBe(createSessionAgent);
    expect(pkg.SessionEventRegistry).toBeTypeOf("function");
    expect(pkg.SubagentLimitReachedError).toBeTypeOf("function");
    for (const internal of [
      "readSubagentResult",
      "settledStatus",
      "subagentNoticeRequest",
      "subagentTypeOf",
      "SessionLifecycle",
      "StreamEventRegistry",
      "StreamEventEntry",
      "STREAM_REGISTRY",
      "SESSION_EVENTS",
    ]) {
      expect(Object.hasOwn(pkg, internal)).toBeFalsy();
    }
  });
});
