import { createAgentRunner } from "@workspace/agent";
import type {
  AgentRunner,
  AgentRunnerStore,
  SessionRecord,
  SessionWrite,
  TurnWrite,
} from "@workspace/agent";
import type { MemoryScopeRef } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing/fake-provider";
import { createHostSandbox } from "@workspace/sandbox";
import { describe, expect, test } from "vitest";

const session = (id: string, kind: SessionRecord["kind"]): SessionRecord => ({
  id,
  title: id,
  metadata: {},
  botId: "bot-1",
  delegateBotId: null,
  projectId: null,
  kind,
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

/**
 * The smallest store that a Dreaming pass touches.
 *
 * Every method answers as the real store does for this run: the pass writes one
 * hidden Session row, keeps its turns, and removes the row when it ends.
 */
class Store {
  readonly sessions = new Map<string, SessionRecord>();
  readonly saved: SessionWrite[] = [];
  readonly deleted: string[] = [];
  readonly turns: TurnWrite[] = [];

  saveSession(write: SessionWrite) {
    this.saved.push(write);
    this.sessions.set(write.id, {
      ...session(write.id, write.kind ?? "main"),
      botId: write.botId ?? "bot-1",
    });
    return Promise.resolve(true);
  }

  deleteSession(sessionId: string) {
    this.deleted.push(sessionId);
    const row = this.sessions.get(sessionId);
    if (row) {
      row.deletedAt = new Date();
    }
    return Promise.resolve({ removed: true, sessionIds: [sessionId] });
  }

  findSessionRow(sessionId: string) {
    return Promise.resolve(this.sessions.get(sessionId) ?? null);
  }

  getSessionById(sessionId: string) {
    const row = this.sessions.get(sessionId);
    return Promise.resolve(row && row.deletedAt === null ? row : null);
  }

  listSessions(input: { kind: SessionRecord["kind"] }) {
    return Promise.resolve(
      [...this.sessions.values()].filter(
        (row) => row.deletedAt === null && row.kind === input.kind
      )
    );
  }

  saveStep() {
    return Promise.resolve(1);
  }

  listInboxItems() {
    return Promise.resolve([]);
  }

  saveTurn(turn: TurnWrite) {
    this.turns.push(turn);
    return Promise.resolve(1);
  }

  getBranchTurns() {
    return Promise.resolve([]);
  }

  updateTurn() {
    return Promise.resolve(1);
  }

  beginTurn() {
    return Promise.resolve();
  }

  appendSessionEvent() {
    return Promise.resolve(0);
  }

  appendAction() {
    return Promise.resolve(0);
  }

  startRun() {
    return Promise.resolve();
  }

  endRun() {
    return Promise.resolve();
  }

  setActiveStream() {
    return Promise.resolve(1);
  }

  clearActiveStream() {
    return Promise.resolve(1);
  }

  setLastPayload() {
    return Promise.resolve(1);
  }
}

describe("a Dreaming run", () => {
  test("uses a hidden Session and removes it before it returns", async () => {
    const provider = await startFakeProvider({
      scenario: {
        name: "dreaming",
        rules: [{ when: { stream: true }, answer: "kept the notes short" }],
      },
    });
    const store = new Store();
    let receivedScopes: readonly MemoryScopeRef[] | undefined;
    const runner: AgentRunner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: ({ sessionId, memoryScopes }) => {
        receivedScopes = memoryScopes;
        return {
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
        };
      },
    });
    const scopeRefs: readonly MemoryScopeRef[] = [
      { scope: "operator", scopeId: "operator" },
      { scope: "project", scopeId: "project-a" },
    ];

    try {
      const outcome = await runner.runDreaming({
        botId: "bot-1",
        model: { providerId: "test-provider", modelId: "test-model" },
        prompt: "Dream over recent sessions.",
        memoryScopes: scopeRefs,
      });

      expect({
        status: outcome.status,
        saved: store.saved.map((row) => ({ kind: row.kind, botId: row.botId })),
        // The row is gone before the caller reads a session list, so a pass
        // never appears in the sidebar.
        deleted: store.deleted,
      }).toStrictEqual({
        status: "done",
        saved: [{ kind: "subagent", botId: "bot-1" }],
        deleted: [outcome.sessionId],
      });
      await expect(store.listSessions({ kind: "main" })).resolves.toStrictEqual(
        []
      );
      await expect(store.getSessionById(outcome.sessionId)).resolves.toBeNull();
      expect(receivedScopes).toStrictEqual(scopeRefs);
    } finally {
      await runner.shutdown();
      await provider.close();
    }
  });
});
