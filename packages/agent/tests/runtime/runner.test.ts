import { createServer } from "node:http";

import {
  JOB_NOTICE,
  SUBAGENT_NOTICE,
  summarizeTurn,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import type {
  ActionPayload,
  AgentStreamEvent,
  AgentTurn,
  AgentUserTurn,
  InboxItem,
  InboxPayload,
  SessionStreamEvent,
} from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import { afterEach, describe, expect, test, vi } from "vitest";

import { AgentContext } from "../../src/agent-context";
import type * as AgentFactoryModule from "../../src/agent-factory";
import type {
  SessionAgentOptions,
  SessionHostConfig,
} from "../../src/agent-factory";
import { AgentSession } from "../../src/agent-session";
import { Agent } from "../../src/agents";
import type { Subagents } from "../../src/extensions/capabilities";
import { JobRegistry } from "../../src/jobs/registry";
import type { OutboxRecordInput } from "../../src/outbox/types";
import type { AgentRunnerStore } from "../../src/runtime";
import { createAgentRunner } from "../../src/runtime";
import type {
  SessionEndStatus,
  SessionRecord,
  StreamActivityOption,
  TurnRecord,
} from "../../src/storage";
import { getSubagentDefinition } from "../../src/subagent/definitions";
import { SubagentLimitReachedError } from "../../src/subagent/supervisor";
import type { TimerStore } from "../../src/timers/types";
import type { AgentToolSet } from "../../src/types";
import { testModel, testResolveModel } from "../helpers/model-target";
import { testSandbox } from "../helpers/sandbox";
import {
  assistantStep,
  assistantTurn,
  userTurn as fixtureUserTurn,
} from "./helpers/compaction-fixtures";

const factoryHook = vi.hoisted(() => ({
  create: undefined as
    | ((options: SessionAgentOptions) => Promise<Agent>)
    | undefined,
}));

// `createSessionAgent` is the internal assembly seam owned by `AgentRunner`;
// unit tests intercept it to drive deterministic streams without a live model.
vi.mock(import("../../src/agent-factory.js"), async (importOriginal) => {
  const actual = await importOriginal<typeof AgentFactoryModule>();
  return {
    ...actual,
    createSessionAgent: (options: SessionAgentOptions) =>
      factoryHook.create
        ? factoryHook.create(options)
        : actual.createSessionAgent(options),
  };
});

const session = (
  id: string,
  overrides: Partial<SessionRecord> = {}
): SessionRecord => ({
  id,
  title: "",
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
  ...overrides,
});

const userTurn = (id: string): AgentUserTurn => ({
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
});

const hostConfig = (
  sessionId = "s1",
  overrides: Partial<SessionHostConfig> = {}
): SessionHostConfig => ({
  resolveModel: testResolveModel,
  projectDirs: ["/tmp"],
  sessionDir: `/tmp/sessions/${sessionId}`,
  sandbox: testSandbox("/tmp", `/tmp/sessions/${sessionId}`),
  ...overrides,
});

/**
 * Minimal in-memory store for runner and session-operation tests.
 *
 * When `claimOnRead` is true, `listInboxItems` deletes read rows to mimic the
 * real store's transactional claim during `saveClaimedTurns`.
 */
class FakeStore {
  readonly startedRuns: { runId: string; trigger: string }[] = [];
  readonly endedRuns: { runId: string; outcome: string }[] = [];
  readonly actions: ActionPayload[] = [];
  readonly sessions = new Map<string, SessionRecord>();
  readonly items: InboxItem[] = [];
  readonly cleared: {
    sessionId: string;
    streamId: string;
    status: string;
    recordActivity?: boolean;
  }[] = [];
  readonly interrupted: SessionRecord[] = [];
  readonly atWaitReview: SessionRecord[] = [];
  readonly lastPayloads: { sessionId: string; payload: InboxPayload }[] = [];
  readonly savedSessions: (Partial<SessionRecord> & { id: string })[] = [];
  readonly order: string[] | undefined;
  /** Every turn row a runner wrote, so a test can assert that none was. */
  readonly turnWrites: string[] = [];
  readonly updatedTurns: {
    sessionId: string;
    id: string;
    stepIds?: ReadonlySet<string>;
  }[] = [];
  branchTurns: TurnRecord[] = [];
  claimOnRead = true;

  constructor(sessions: SessionRecord[] = [], order?: string[]) {
    this.order = order;

    for (const entry of sessions) {
      this.sessions.set(entry.id, entry);
    }
  }

  getSessionById(id: string) {
    const row = this.sessions.get(id);
    if (!row || row.deletedAt !== null) {
      return Promise.resolve(null);
    }
    return Promise.resolve(row);
  }

  findSessionRow(id: string) {
    return Promise.resolve(this.sessions.get(id) ?? null);
  }

  saveSession(write: Partial<SessionRecord> & { id: string }) {
    this.savedSessions.push(write);
    if (!this.sessions.has(write.id)) {
      this.sessions.set(write.id, session(write.id, write));
    }
    return Promise.resolve(true);
  }

  insertInboxItem(input: {
    sessionId: string;
    kind: InboxItem["kind"];
    dedupeKey: string;
    deliverAt: InboxItem["deliverAt"];
    content: AgentUserTurn;
    payload: InboxItem["payload"];
  }) {
    const existing = this.items.find(
      (entry) =>
        entry.sessionId === input.sessionId &&
        entry.dedupeKey === input.dedupeKey
    );
    if (existing) {
      return Promise.resolve(existing);
    }

    const created: InboxItem = {
      seq: this.items.length,
      id: `${input.sessionId}-item-${String(this.items.length)}`,
      sessionId: input.sessionId,
      kind: input.kind,
      dedupeKey: input.dedupeKey,
      deliverAt: input.deliverAt,
      content: input.content,
      payload: input.payload,
      createdAt: 1,
    };
    this.items.push(created);
    return Promise.resolve(created);
  }

  listInboxItems(sessionId: string) {
    const list = this.items.filter((entry) => entry.sessionId === sessionId);
    if (this.claimOnRead) {
      this.items.splice(
        0,
        this.items.length,
        ...this.items.filter((entry) => entry.sessionId !== sessionId)
      );
    }
    return Promise.resolve(list);
  }

  deleteInboxItems(sessionId: string, ids?: readonly string[]) {
    const before = this.items.length;
    for (let index = this.items.length - 1; index >= 0; index -= 1) {
      const entry = this.items[index];
      if (entry === undefined || entry.sessionId !== sessionId) {
        continue;
      }
      if (ids === undefined || ids.includes(entry.id)) {
        this.items.splice(index, 1);
      }
    }
    return Promise.resolve(before - this.items.length);
  }

  listPendingInboxSessionIds() {
    return Promise.resolve([
      ...new Set(this.items.map((entry) => entry.sessionId)),
    ]);
  }

  listInterruptedSessions() {
    return Promise.resolve(this.interrupted);
  }

  listSessionsHoldingAnAnswer() {
    return Promise.resolve(this.atWaitReview);
  }

  getBranchTurns() {
    return Promise.resolve(this.branchTurns);
  }

  setActiveStream(sessionId: string, streamId: string) {
    this.order?.push("setActiveStream");

    const entry = this.sessions.get(sessionId);
    if (entry) {
      entry.activeStreamId = streamId;
    }
    return Promise.resolve(1);
  }

  clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    options?: StreamActivityOption
  ) {
    this.order?.push("clearActiveStream");

    this.cleared.push({
      sessionId,
      streamId,
      status,
      ...(options === undefined
        ? {}
        : { recordActivity: options.recordActivity }),
    });
    const entry = this.sessions.get(sessionId);
    if (entry?.activeStreamId === streamId) {
      entry.activeStreamId = null;
      entry.status = status;
    }
    return Promise.resolve(1);
  }

  listChildSessions(parentSessionId: string) {
    return Promise.resolve(
      [...this.sessions.values()].filter(
        (entry) => entry.parentSessionId === parentSessionId
      )
    );
  }

  listSideSessions(hostSessionId: string) {
    return Promise.resolve(
      [...this.sessions.values()].filter(
        (entry) =>
          entry.parentSessionId === hostSessionId &&
          entry.kind === "side" &&
          entry.deletedAt === null
      )
    );
  }

  promoteSession(sessionId: string) {
    const row = this.sessions.get(sessionId);
    if (row === undefined || row.kind !== "side" || row.deletedAt !== null) {
      return Promise.resolve(0);
    }
    row.kind = "main";
    row.parentSessionId = null;
    return Promise.resolve(1);
  }

  listSessionSubtreeIds(sessionId: string) {
    const children = [...this.sessions.values()]
      .filter((entry) => entry.parentSessionId === sessionId)
      .map((entry) => entry.id);
    return Promise.resolve([sessionId, ...children]);
  }

  deleteSession(sessionId: string, deletedAt: Date) {
    const ids: string[] = [];
    for (const row of this.sessions.values()) {
      if (row.id === sessionId || row.parentSessionId === sessionId) {
        row.deletedAt = deletedAt;
        ids.push(row.id);
      }
    }
    return Promise.resolve({ removed: ids.length > 0, sessionIds: ids });
  }

  setLastPayload(sessionId: string, payload: InboxPayload) {
    this.lastPayloads.push({ sessionId, payload });
    return Promise.resolve(1);
  }

  updateTurn(
    sessionId: string,
    id: string,
    _turn: AgentTurn,
    options?: { stepIds?: ReadonlySet<string> }
  ) {
    this.turnWrites.push(id);
    this.updatedTurns.push({ sessionId, id, stepIds: options?.stepIds });
    return Promise.resolve(1);
  }

  modelHistoryStartTurnId() {
    return Promise.resolve();
  }

  startRun(input: { runId: string; trigger: string }) {
    this.startedRuns.push({ runId: input.runId, trigger: input.trigger });
    return Promise.resolve();
  }

  endRun(input: { runId: string; outcome: string }) {
    this.endedRuns.push({ runId: input.runId, outcome: input.outcome });
    return Promise.resolve();
  }

  appendAction(input: { action: ActionPayload }) {
    this.actions.push(input.action);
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
    return Promise.resolve(
      this.branchTurns.map((turn) => ({
        id: turn.id,
        type: turn.type,
        parentId: turn.parentId,
        status: turn.status,
        createdAt: turn.createdAt,
        metadata: turn.metadata,
        summary: turn.summary ?? summarizeTurn(turn.content),
      }))
    );
  }

  rebuildTurns() {
    return Promise.resolve([]);
  }
}

const asRunnerStore = (store: FakeStore): AgentRunnerStore =>
  store as unknown as AgentRunnerStore;

const model: ModelRef = { providerId: "test", modelId: "test-model" };

type FakeStreamOptions = {
  claims?: readonly { inboxId: string; turn: AgentTurn<never> }[];
  model: ModelRef;
  turns: AgentTurn<never>[];
  signal: { type: string; trigger?: string };
  onClaimed?: (turnIds: readonly string[]) => void;
  onFinish: (status: SessionEndStatus) => Promise<void>;
};

const fakeAgent = (
  onStream: (options: FakeStreamOptions) => void = (options) => {
    queueMicrotask(() => {
      void options.onFinish("done");
    });
  },
  sessionId = "s1"
): Agent => {
  const stream = (options: FakeStreamOptions) => {
    onStream(options);
    return Promise.resolve(
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      })
    );
  };

  return {
    sessionId,
    stream,
    dispose: () => Promise.resolve(),
  } as unknown as Agent;
};

const captureAssembly = (
  agentFactory: (sessionId: string) => Agent = (sessionId) =>
    fakeAgent(undefined, sessionId)
) => {
  const calls: SessionAgentOptions[] = [];
  factoryHook.create = (options) => {
    calls.push(options);
    return Promise.resolve(agentFactory(options.sessionId));
  };
  return calls;
};

describe("AgentRunner", () => {
  afterEach(() => {
    factoryHook.create = undefined;
  });

  test("enqueue starts a run and drains the queue", async () => {
    const store = new FakeStore([session("s1")]);
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
    });

    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
      expect(runner.state().running).toHaveLength(0);
    });
    expect(store.cleared).toHaveLength(1);
    expect(store.cleared[0]?.status).toBe("done");

    await runner.shutdown();
  });

  test("records the run's start and its end", async () => {
    const store = new FakeStore([session("s1")]);
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
    });

    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
      expect(runner.state().running).toHaveLength(0);
    });

    // One start with its trigger, and one end that names the same run.
    expect(store.startedRuns).toHaveLength(1);
    expect(store.startedRuns[0]?.trigger).toBe("inbox");
    expect(store.endedRuns).toStrictEqual([
      { runId: store.startedRuns[0]?.runId, outcome: "done" },
    ]);

    await runner.shutdown();
  });

  test("clears the active stream marker when recording the run end fails", async () => {
    const store = new FakeStore([session("s1")]);
    store.endRun = () => Promise.reject(new Error("db busy"));
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
      logger: { warn: () => {} },
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({ sessionId: "s1", turn: userTurn("turn-1"), model });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
      expect(runner.state().running).toHaveLength(0);
    });

    expect(store.cleared).toHaveLength(1);
    expect(store.cleared[0]?.status).toBe("done");
    expect(store.sessions.get("s1")?.activeStreamId).toBeNull();

    await runner.shutdown();
  });

  test("records two approvals answered in one click as one action", async () => {
    const store = new FakeStore([
      session("s1", { status: "wait_review", approvalPolicy: "readonly" }),
    ]);
    store.branchTurns = [approvalTurn(["app-1", "app-2"])];

    const assembled = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    const started = await runner.resume({
      sessionId: "s1",
      approvals: [
        {
          type: "tool.approval-response",
          id: "call-event-0",
          turnId: "turn-a1",
          stepId: "step-1",
          approvalId: "app-1",
          approved: true,
          createdAt: 1,
        },
        {
          type: "tool.approval-response",
          id: "call-event-1",
          turnId: "turn-a1",
          stepId: "step-1",
          approvalId: "app-2",
          approved: false,
          createdAt: 1,
        },
      ],
      model,
    });

    expect(started.status).toBe("running");
    await vi.waitFor(() => expect(assembled).toHaveLength(1));

    // One click, one fact; the two decisions stay in the same row.
    expect(store.actions).toStrictEqual([
      {
        kind: "approve",
        decisions: [
          { callId: "call-0", decision: "approved" },
          { callId: "call-1", decision: "denied" },
        ],
      },
    ]);

    await runner.shutdown();
  });

  test("releases the run handle when onFinish settles before registration", async () => {
    const store = new FakeStore([session("s1")]);
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const calls = captureAssembly(
      (sessionId) =>
        ({
          sessionId,
          dispose,
          stream: (options: FakeStreamOptions) => {
            queueMicrotask(() => {
              void options.onFinish("done");
            });
            return Promise.resolve(new ReadableStream());
          },
        }) as unknown as Agent
    );
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({ sessionId: "s1", turn: userTurn("turn-1"), model });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
      expect(runner.state().running).toHaveLength(0);
    });
    expect(dispose).toHaveBeenCalledOnce();

    await runner.enqueue({ sessionId: "s1", turn: userTurn("turn-2"), model });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(dispose).toHaveBeenCalledTimes(2);

    await runner.shutdown();
  });

  test("does not hang when the stream rejects before registration", async () => {
    const store = new FakeStore([session("s1")]);
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    let finish: Promise<void> | undefined;
    captureAssembly(
      (sessionId) =>
        ({
          sessionId,
          dispose,
          stream: (options: FakeStreamOptions) => {
            finish = options.onFinish("done");
            return Promise.reject(new Error("no stream"));
          },
        }) as unknown as Agent
    );
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({ sessionId: "s1", turn: userTurn("turn-1"), model });

    await vi.waitFor(() => {
      expect(dispose).toHaveBeenCalledWith();
      expect(runner.state().paused).toStrictEqual([
        { sessionId: "s1", reason: "error" },
      ]);
    });

    // Without `registration.cancel()`, this promise waits for a handle that
    // will never exist.
    const pendingFinish = finish;
    if (pendingFinish === undefined) {
      throw new Error("the fake stream did not call onFinish");
    }
    await expect(pendingFinish).resolves.toBeUndefined();

    await runner.shutdown();
  });

  test("a notice starts a run on an idle session and files as job-notice", async () => {
    const store = new FakeStore([session("s1")]);
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({ sessionId: "s1", turn: userTurn("turn-1"), model });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
      expect(runner.state().running).toHaveLength(0);
    });

    const item = await runner.notices.write({
      sessionId: "s1",
      text: "background job bash-1 finished",
      dedupeKey: "job-notice:bash-1",
      form: JOB_NOTICE,
    });

    expect(item?.kind).toBe("job-notice");
    expect(item?.deliverAt).toBe("run-boundary");
    expect(item?.content.content[0]?.source).toBe("job-notice");

    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await runner.shutdown();
  });

  test("another notice files under the producer form rather than job-notice", async () => {
    const store = new FakeStore([session("s1")]);
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
      effort: "high",
    });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
      expect(runner.state().running).toHaveLength(0);
    });

    const item = await runner.notices.write({
      sessionId: "s1",
      text: "subagent AGENT-1 (explore) settled: done",
      dedupeKey: "subagent-settled:child-1",
      form: SUBAGENT_NOTICE,
    });

    expect(item?.kind).toBe("subagent-settled");
    expect(item?.content.content[0]?.source).toBe("subagent-settled");
    // Woken notice runs carry the stored effort key so they do not drop to default effort.
    expect(item?.payload.modelEffort).toBe("high");

    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await runner.shutdown();
  });

  test("writes the payload a run starts with, so the next process can wake it", async () => {
    const store = new FakeStore([session("s1")]);
    captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
      effort: "high",
    });

    // The next process has no such map: a deferred item wakes the session with
    // what this row kept.
    await vi.waitFor(() =>
      expect(store.lastPayloads).toStrictEqual([
        { sessionId: "s1", payload: { model, modelEffort: "high" } },
      ])
    );

    await runner.shutdown();
  });

  test("notices can deliver only when the session has a model payload", async () => {
    const store = new FakeStore([session("s1")]);
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    expect(runner.notices.canDeliver("s1")).toBeFalsy();

    await runner.enqueue({ sessionId: "s1", turn: userTurn("turn-1"), model });
    expect(runner.notices.canDeliver("s1")).toBeTruthy();

    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
      expect(runner.state().running).toHaveLength(0);
    });
    await runner.shutdown();
  });

  test("takes a notice that carries its own payload, and wakes on it", async () => {
    const store = new FakeStore([session("s1")]);
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });

    // Crash recovery supplies its own payload because the parent never ran here.
    const item = await runner.notices.write({
      sessionId: "s1",
      text: "subagent AGENT-1 (explore) settled: error",
      dedupeKey: "subagent-settled:child-1:recovered",
      form: SUBAGENT_NOTICE,
      payload: { model },
    });

    expect(item?.payload).toStrictEqual({ model });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await runner.shutdown();
  });

  test("a failed payload write does not stop the run", async () => {
    const store = new FakeStore([session("s1")]);
    store.setLastPayload = () => Promise.reject(new Error("db busy"));
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
      logger: { warn: () => {} },
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({ sessionId: "s1", turn: userTurn("turn-1"), model });

    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await runner.shutdown();
  });

  test("returns undefined without throwing when no model payload exists", async () => {
    const store = new FakeStore([session("s1")]);
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
      logger: { warn: () => {} },
    });

    await runner.createSession({ sessionId: "s1" });
    const item = await runner.notices.write({
      sessionId: "s1",
      text: "background job bash-1 finished",
      dedupeKey: "job-notice:bash-1",
      form: JOB_NOTICE,
    });

    expect(item).toBeUndefined();
    await runner.shutdown();
  });

  test("start drops stale completion notices from the prior process", async () => {
    const store = new FakeStore([session("s1")]);
    store.claimOnRead = false;
    store.items.push({
      seq: 0,
      id: "notice-1",
      sessionId: "s1",
      kind: "job-notice",
      dedupeKey: "job-notice:bash-1",
      deliverAt: "run-boundary",
      content: userTurn("turn-1"),
      payload: { model },
      createdAt: 1,
    });
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
      logger: { warn: () => {} },
    });

    const report = await runner.start();

    expect(store.items).toStrictEqual([]);
    expect(report.woken).toStrictEqual([]);
  });

  test("start keeps timer inbox items and wakes the session", async () => {
    const store = new FakeStore([session("s1")]);
    store.claimOnRead = false;
    store.items.push({
      seq: 0,
      id: "timer-item-1",
      sessionId: "s1",
      kind: "timer",
      dedupeKey: "timer:timer-1",
      deliverAt: "run-boundary",
      content: userTurn("turn-1"),
      payload: { model },
      createdAt: 1,
    });
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
      logger: { warn: () => {} },
    });

    const report = await runner.start();

    expect(store.items.map((item) => item.id)).toStrictEqual(["timer-item-1"]);
    expect(report.woken).toStrictEqual(["s1"]);

    await runner.shutdown();
  });

  test("start does not wake subagent sessions and keeps their inbox items", async () => {
    const store = new FakeStore([
      session("s1"),
      session("c1", {
        kind: "subagent",
        parentSessionId: "s1",
        subagentName: "AGENT-1",
      }),
    ]);
    store.claimOnRead = false;
    store.items.push({
      seq: 0,
      id: "message-1",
      sessionId: "c1",
      kind: "user-message",
      dedupeKey: "call-2",
      deliverAt: "run-boundary",
      content: userTurn("turn-1"),
      payload: { model },
      createdAt: 1,
    });
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
      logger: { warn: () => {} },
    });

    const report = await runner.start();

    expect(report.woken).toStrictEqual([]);
    expect(store.items.map((item) => item.id)).toStrictEqual(["message-1"]);

    await runner.shutdown();
  });

  test("one run claims every queued inbox item using the latest model and appends after branch", async () => {
    const store = new FakeStore([session("s1")]);
    store.branchTurns = [
      {
        id: "turn-old-1",
        sessionId: "s1",
        type: "user",
        metadata: {},
        parentId: null,
        status: "done",
        detail: {},
        completedAt: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        content: userTurn("turn-old-1"),
      },
      {
        id: "turn-old-2",
        sessionId: "s1",
        type: "assistant",
        metadata: {},
        parentId: "turn-old-1",
        status: "done",
        detail: {},
        completedAt: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        content: assistantTurn("turn-old-2", []),
      },
    ] as TurnRecord[];

    const seen: {
      turns: string[];
      claims: string[];
      model: ModelRef;
    }[] = [];

    captureAssembly(() =>
      fakeAgent((options) => {
        seen.push({
          turns: options.turns.map((turn) => turn.id),
          claims: (options.claims ?? []).map((claim) => claim.inboxId),
          model: options.model,
        });
        void options.onFinish("done");
      })
    );

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
      logger: { warn: () => {} },
    });

    await runner.createSession({ sessionId: "s1" });
    for (const [index, id] of ["t1", "t2", "t3"].entries()) {
      await store.insertInboxItem({
        sessionId: "s1",
        kind: "user-message",
        dedupeKey: id,
        deliverAt: "run-boundary",
        content: userTurn(id),
        payload: {
          model: {
            providerId: "test",
            modelId: index === 2 ? "latest-model" : "older-model",
          },
        },
      });
    }
    runner.wake("s1");

    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toStrictEqual({
      turns: ["turn-old-1", "turn-old-2"],
      claims: ["s1-item-0", "s1-item-1", "s1-item-2"],
      model: { providerId: "test", modelId: "latest-model" },
    });
    expect(store.items).toHaveLength(0);

    await runner.shutdown();
  });

  test("forwards claimed turnIds and turns onto the session event stream", async () => {
    const store = new FakeStore([session("s1")]);
    const incomingTurn = userTurn("turn-claimed");

    captureAssembly((sessionId) =>
      fakeAgent((options) => {
        options.onClaimed?.(["turn-claimed"]);
        queueMicrotask(() => {
          void options.onFinish("done");
        });
      }, sessionId)
    );

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    const reader = runner.subscribe("s1").getReader();
    const events: SessionStreamEvent<AgentToolSet>[] = [];
    const readUntilEnd = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        events.push(value);
        if (value.type === "run.end") {
          break;
        }
      }
    })();

    await runner.enqueue({
      sessionId: "s1",
      turn: incomingTurn,
      model,
    });

    await readUntilEnd;
    await reader.cancel();

    const startEvent = events.find((event) => event.type === "run.start");
    expect(startEvent).toMatchObject({
      type: "run.start",
      turnIds: ["turn-claimed"],
      turns: [incomingTurn],
    });

    await runner.shutdown();
  });

  test("gives assembled agents live subscriber awareness and retains signals for late readers", async () => {
    const store = new FakeStore([session("s1")]);
    let streamController!: ReadableStreamDefaultController<
      AgentStreamEvent<AgentToolSet>
    >;
    let finishRun!: FakeStreamOptions["onFinish"];
    const calls = captureAssembly(
      (sessionId) =>
        ({
          sessionId,
          stream: (options: FakeStreamOptions) => {
            const { onFinish } = options;
            finishRun = onFinish;
            return Promise.resolve(
              new ReadableStream<AgentStreamEvent<AgentToolSet>>({
                start(controller) {
                  streamController = controller;
                },
              })
            );
          },
          dispose: () => Promise.resolve(),
        }) as unknown as Agent
    );
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const signals = calls[0]?.signals;
    if (signals === undefined) {
      throw new Error("AgentRunner did not pass the signals capability");
    }
    expect(signals.hasSubscribers?.()).toBeFalsy();

    const first = runner.subscribe("s1").getReader();
    const opening: SessionStreamEvent<AgentToolSet>[] = [];
    for (;;) {
      const { value } = await first.read();
      opening.push(value!);
      if (value?.type === "run.start") {
        break;
      }
    }
    expect(opening.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
    ]);
    expect(signals.hasSubscribers?.()).toBeTruthy();

    signals.broadcast(
      "test.extension",
      "retained",
      { revision: 1 },
      { retainForRun: true }
    );
    await first.cancel();
    expect(signals.hasSubscribers?.()).toBeFalsy();

    const late = runner.subscribe("s1").getReader();
    const replayed: SessionStreamEvent<AgentToolSet>[] = [];
    for (let index = 0; index < 3; index += 1) {
      const { value } = await late.read();
      replayed.push(value!);
    }
    const retained = replayed.at(2);
    expect({
      types: replayed.map((event) => event.type),
      retained:
        retained?.type === "extension"
          ? {
              pluginId: retained.pluginId,
              kind: retained.kind,
              payload: retained.payload,
            }
          : undefined,
    }).toStrictEqual({
      types: ["ready", "run.start", "extension"],
      retained: {
        pluginId: "test.extension",
        kind: "retained",
        payload: { revision: 1 },
      },
    });
    await late.cancel();

    streamController.close();
    await finishRun("done");
    await runner.shutdown();
  });

  test("pauses and retains inbox items when resolveHost fails", async () => {
    const store = new FakeStore([session("s1")]);
    store.claimOnRead = false;
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("model is not configured")),
      logger: { warn: () => {} },
    });

    const reader = runner.subscribe("s1").getReader();
    const events: { type: string; failure?: string }[] = [];
    const readAll = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        events.push(value as { type: string; failure?: string });
        if (value.type === "run.end") {
          break;
        }
      }
    })();

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
    });

    await vi.waitFor(() => {
      expect(runner.state().paused).toStrictEqual([
        { sessionId: "s1", reason: "error" },
      ]);
    });
    await readAll;
    await reader.cancel();
    expect(events.find((event) => event.type === "run.end")?.failure).toContain(
      "model is not configured"
    );
    expect(store.items).toHaveLength(1);

    await runner.shutdown();
  });

  test("start settles interrupted runs from the prior process", async () => {
    const store = new FakeStore([session("s1")]);
    const interrupted = session("s1", { activeStreamId: "stream-1" });
    store.sessions.set("s1", interrupted);
    store.interrupted.push(interrupted);
    store.branchTurns = [
      {
        id: "turn-1",
        sessionId: "s1",
        type: "assistant",
        metadata: {},
        parentId: null,
        status: "streaming",
        detail: {},
        completedAt: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        content: {
          id: "turn-1",
          type: "assistant",
          createdAt: 1,
          status: "streaming",
          content: [],
        },
      },
    ] as never;

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    const report = await runner.start();

    expect(report.recovered).toHaveLength(1);
    expect(report.failures).toStrictEqual([]);
    expect(store.cleared).toHaveLength(1);
  });

  test("two runner instances keep their registries isolated", async () => {
    const storeA = new FakeStore([session("sa")]);
    const storeB = new FakeStore([session("sb")]);
    const seenSessions: string[] = [];

    factoryHook.create = (options) => {
      seenSessions.push(options.sessionId);
      return Promise.resolve(fakeAgent());
    };

    const runnerA = createAgentRunner({
      store: asRunnerStore(storeA),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });
    const runnerB = createAgentRunner({
      store: asRunnerStore(storeB),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runnerA.enqueue({
      sessionId: "sa",
      turn: userTurn("turn-a"),
      model,
    });

    await vi.waitFor(() => expect(seenSessions).toStrictEqual(["sa"]));
    expect(runnerB.state().running).toHaveLength(0);

    await runnerA.shutdown();
    await runnerB.shutdown();
  });

  test("forwards subagentLimit, subagentTimeoutMs, and now into child lifecycle", async () => {
    class SubagentStore extends FakeStore {
      override saveSession(write: Partial<SessionRecord> & { id: string }) {
        const current = this.sessions.get(write.id) ?? session(write.id);
        this.sessions.set(write.id, { ...current, ...write });
        return Promise.resolve(true);
      }

      findSessionByParentToolCall({
        parentSessionId,
        toolCallId,
      }: {
        parentSessionId: string;
        toolCallId: string;
      }) {
        for (const entry of this.sessions.values()) {
          if (
            entry.parentSessionId === parentSessionId &&
            entry.parentToolCallId === toolCallId
          ) {
            return Promise.resolve(entry);
          }
        }
        return Promise.resolve(null);
      }

      saveTurn() {
        return Promise.resolve(1);
      }

      beginTurn() {
        return Promise.resolve();
      }

      saveStep() {
        return Promise.resolve(1);
      }
    }

    const server = createServer((_request, response) => {
      // Keep the stream request open until childAgent.abort() fires.
      response.on("close", () => {
        response.end();
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("expected tcp server address");
    }
    const baseURL = `http://127.0.0.1:${String(address.port)}/v1`;

    const store = new SubagentStore([session("s1")]);
    let clock = 1000;
    const seenFactories: ((agent: Agent) => Subagents)[] = [];
    const seenClaims: { inboxId: string; turn: AgentTurn<never> }[] = [];

    factoryHook.create = (input) => {
      if (input.subagentFactory) {
        seenFactories.push(input.subagentFactory);
      }
      return Promise.resolve(
        fakeAgent((options) => {
          if (options.claims) {
            seenClaims.push(...options.claims);
          }
          queueMicrotask(() => {
            void options.onFinish("done");
          });
        }, input.sessionId)
      );
    };

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      subagentLimit: 1,
      subagentTimeoutMs: 25,
      now: () => clock,
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    try {
      await runner.enqueue({
        sessionId: "s1",
        turn: userTurn("turn-1"),
        model,
      });

      await vi.waitFor(() => expect(seenFactories).toHaveLength(1));

      const parent = new Agent({
        name: "main",
        sessionId: "s1",
        approvalPolicy: "edit",
        session: new AgentSession({ turns: [] }),
        store: asRunnerStore(store) as never,
        model,
        resolveModel: (ref) => ({
          ref,
          name: "test-provider",
          protocol: "chat-completions",
          baseURL,
          apiKey: "test-key",
        }),
        context: new AgentContext({
          sessionId: "s1",
          projectDirs: ["/tmp"],
          sessionDir: "/tmp/sessions/s1",
          sandbox: testSandbox("/tmp", "/tmp/sessions/s1"),
          model,
        }),
      });

      const subagents = seenFactories[0]!(parent);
      const definition = getSubagentDefinition("general")!;

      const created = await subagents.create({
        toolCallId: "tc-1",
        definition,
        description: "hang until timeout",
        prompt: "wait",
      });

      // Advancing the injected clock confirms `now` drives `runningMs`.
      clock = 2500;
      const listed = await subagents.list();

      expect(listed.limit).toBe(1);
      expect(listed.running).toBe(1);
      expect(listed.subagents).toMatchObject([
        {
          sessionId: created.sessionId,
          status: "running",
          runningMs: 1500,
        },
      ]);

      await expect(
        subagents.create({
          toolCallId: "tc-2",
          definition,
          description: "exceeds limit",
          prompt: "second",
        })
      ).rejects.toBeInstanceOf(SubagentLimitReachedError);

      // The 25ms `subagentTimeoutMs` aborts the hanging child and emits its notice.
      await vi.waitFor(() =>
        expect(
          store.cleared.some(
            (entry) =>
              entry.sessionId === created.sessionId &&
              entry.status === "timed-out"
          )
        ).toBeTruthy()
      );
      await vi.waitFor(() => expect(seenClaims).toHaveLength(2));

      const noticePart = seenClaims[1]?.turn.content[0]?.content[0];
      expect(noticePart).toMatchObject({
        type: "text",
        text: expect.stringContaining("settled: timed-out"),
      });
    } finally {
      server.closeAllConnections();
      await Promise.all([
        runner.shutdown(),
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
      ]);
    }
  });
});

describe("AgentRunner host seam and internal wiring", () => {
  afterEach(() => {
    factoryHook.create = undefined;
  });

  test("keeps runtime-owned internals in runner and passes them into createSessionAgent across run sources", async () => {
    const store = new FakeStore([
      session("s1", { approvalPolicy: "edit", botId: "b-custom" }),
    ]);
    const jobs = new JobRegistry({ warn: () => true });
    const timers: TimerStore = {
      insertTimer: () => Promise.reject(new Error("not used")),
      listTimers: () => Promise.resolve([]),
      cancelTimer: () => Promise.resolve(false),
      fireDueTimers: () => Promise.resolve([]),
      timerCounts: () => Promise.resolve({ pending: 0 }),
    };

    const assembled: SessionAgentOptions[] = [];
    const hostInputs: unknown[] = [];

    factoryHook.create = (options) => {
      assembled.push(options);
      return Promise.resolve(fakeAgent());
    };

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      jobs,
      timers,
      resolveHost: (input) => {
        hostInputs.push(input);
        return hostConfig(input.sessionId);
      },
    });

    try {
      await runner.enqueue({
        sessionId: "s1",
        turn: userTurn("turn-user"),
        model,
      });
      await vi.waitFor(() => expect(assembled).toHaveLength(1));

      await store.insertInboxItem({
        sessionId: "s1",
        kind: "timer",
        dedupeKey: "timer:1",
        deliverAt: "run-boundary",
        content: userTurn("turn-timer"),
        payload: { model },
      });
      runner.wake("s1");
      await vi.waitFor(() => expect(assembled).toHaveLength(2));

      await runner.notices.write({
        sessionId: "s1",
        text: "job done",
        dedupeKey: "job-notice:1",
        form: JOB_NOTICE,
      });
      await vi.waitFor(() => expect(assembled).toHaveLength(3));

      expect(hostInputs[0]).toStrictEqual({
        sessionId: "s1",
        model,
        purpose: "turn",
        botId: "b-custom",
        projectId: "p1",
      });
      expect(
        assembled.map((options) => ({
          hasStore: options.store === (store as unknown),
          hasSession: options.session instanceof AgentSession,
          approvalPolicy: options.approvalPolicy,
          botId: options.botId,
          hasJobs: options.jobs === jobs,
          hasTimers: options.timers !== undefined,
          hasNotices: options.notices === runner.notices,
          hasSteering: options.steering === runner.steeringSignal("s1"),
          hasSubagentFactory: typeof options.subagentFactory === "function",
        }))
      ).toStrictEqual(
        Array.from({ length: 3 }, () => ({
          hasStore: true,
          hasSession: true,
          approvalPolicy: "edit",
          botId: "b-custom",
          hasJobs: true,
          hasTimers: true,
          hasNotices: true,
          hasSteering: true,
          hasSubagentFactory: true,
        }))
      );
    } finally {
      await jobs.dispose();
      await runner.shutdown();
    }
  });

  test("honors host-clamped model effort and detached projectId without falling back to run input", async () => {
    const store = new FakeStore([session("s1", { projectId: "p1" })]);
    const assembled = captureAssembly();

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) =>
        hostConfig(sessionId, {
          // Host stripped `effort` via `acceptedEffort` and cleared `projectId`.
          model: { ref: model },
          projectId: undefined,
          botId: "resolved-bot",
        }),
    });

    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
      effort: "high",
      projectId: "p1",
    });

    await vi.waitFor(() => expect(assembled).toHaveLength(1));
    expect(assembled[0]?.model).toStrictEqual({ ref: model });
    expect(assembled[0]?.projectId).toBeUndefined();
    expect(assembled[0]?.botId).toBe("resolved-bot");

    await runner.shutdown();
  });
});

describe("AgentRunner pause semantics", () => {
  afterEach(() => {
    factoryHook.create = undefined;
  });
  test("wake does not clear pause; wakeAfterPause does", async () => {
    const store = new FakeStore([session("s1")]);
    store.claimOnRead = false;
    let attempts = 0;
    captureAssembly();

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("model is not configured"))
          : Promise.resolve(hostConfig(sessionId));
      },
      logger: { warn: () => {} },
    });

    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
    });

    await vi.waitFor(() => {
      expect(runner.state().paused).toStrictEqual([
        { sessionId: "s1", reason: "error" },
      ]);
    });

    runner.wake("s1");
    await vi.waitFor(() => {
      expect(runner.state().paused).toHaveLength(1);
    });
    expect(attempts).toBe(1);

    store.claimOnRead = true;
    runner.wakeAfterPause("s1");
    await vi.waitFor(() => {
      expect(attempts).toBe(2);
      expect(runner.state().paused).toStrictEqual([]);
    });

    await runner.shutdown();
  });
});

describe("AgentRunner.stop and AgentRunner.delete", () => {
  afterEach(() => {
    factoryHook.create = undefined;
  });
  test("stop clears stale activeStreamId on parent and child rows", async () => {
    const store = new FakeStore([
      session("s1", { activeStreamId: "old-stream" }),
      session("c1", {
        kind: "subagent",
        parentSessionId: "s1",
        activeStreamId: "old-child-stream",
      }),
    ]);
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    await expect(runner.stop("s1")).resolves.toStrictEqual({ aborted: false });
    expect(store.cleared).toStrictEqual([
      {
        sessionId: "s1",
        streamId: "old-stream",
        status: "canceled",
        recordActivity: false,
      },
      {
        sessionId: "c1",
        streamId: "old-child-stream",
        status: "canceled",
        recordActivity: false,
      },
    ]);
  });

  test("stop aborts live children by default and keeps them when subagents is keep", async () => {
    class ChildStopStore extends FakeStore {
      override saveSession(write: Partial<SessionRecord> & { id: string }) {
        const current = this.sessions.get(write.id) ?? session(write.id);
        this.sessions.set(write.id, { ...current, ...write });
        return Promise.resolve(true);
      }

      findSessionByParentToolCall({
        parentSessionId,
        toolCallId,
      }: {
        parentSessionId: string;
        toolCallId: string;
      }) {
        for (const entry of this.sessions.values()) {
          if (
            entry.parentSessionId === parentSessionId &&
            entry.parentToolCallId === toolCallId
          ) {
            return Promise.resolve(entry);
          }
        }
        return Promise.resolve(null);
      }

      saveTurn() {
        return Promise.resolve(1);
      }

      beginTurn() {
        return Promise.resolve();
      }

      saveStep() {
        return Promise.resolve(1);
      }
    }

    const server = createServer((_request, response) => {
      response.on("close", () => {
        response.end();
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("expected tcp server address");
    }
    const baseURL = `http://127.0.0.1:${String(address.port)}/v1`;

    const store = new ChildStopStore([session("s1")]);
    const seenFactories: ((agent: Agent) => Subagents)[] = [];
    let finishParent: (() => void) | undefined;

    factoryHook.create = (input) => {
      if (input.subagentFactory) {
        seenFactories.push(input.subagentFactory);
      }
      return Promise.resolve({
        sessionId: input.sessionId,
        stream: (options: FakeStreamOptions) =>
          Promise.resolve(
            new ReadableStream({
              start(controller) {
                finishParent = () => {
                  void options.onFinish("canceled").then(() => {
                    controller.close();
                  });
                };
              },
            })
          ),
        abort: () => {
          finishParent?.();
        },
        dispose: () => Promise.resolve(),
      } as unknown as Agent);
    };

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    try {
      await runner.enqueue({
        sessionId: "s1",
        turn: userTurn("turn-1"),
        model,
      });

      await vi.waitFor(() => {
        expect(seenFactories).toHaveLength(1);
        expect(store.sessions.get("s1")?.activeStreamId).not.toBeNull();
      });

      const parent = new Agent({
        name: "main",
        sessionId: "s1",
        approvalPolicy: "edit",
        session: new AgentSession({ turns: [] }),
        store: asRunnerStore(store) as never,
        model,
        resolveModel: (ref) => ({
          ref,
          name: "test-provider",
          protocol: "chat-completions",
          baseURL,
          apiKey: "test-key",
        }),
        context: new AgentContext({
          sessionId: "s1",
          projectDirs: ["/tmp"],
          sessionDir: "/tmp/sessions/s1",
          sandbox: testSandbox("/tmp", "/tmp/sessions/s1"),
          model,
        }),
      });

      const subagents = seenFactories[0]!(parent);
      const definition = getSubagentDefinition("general")!;

      const child = await subagents.create({
        toolCallId: "tc-keep",
        definition,
        description: "live child",
        prompt: "wait",
      });

      // Keeping subagents ends the parent run while leaving the child running.
      await expect(
        runner.stop("s1", { subagents: "keep" })
      ).resolves.toStrictEqual({ aborted: true });
      const listedWhileKept = await subagents.list();
      expect(listedWhileKept.running).toBe(1);

      // Default stop aborts the still-running child and clears its active stream.
      await expect(runner.stop("s1")).resolves.toStrictEqual({
        aborted: false,
      });
      expect(
        store.cleared.some(
          (entry) =>
            entry.sessionId === child.sessionId && entry.status === "canceled"
        )
      ).toBeTruthy();
      const listedAfterStop = await subagents.list();
      expect(listedAfterStop.running).toBe(0);
    } finally {
      server.closeAllConnections();
      await Promise.all([
        runner.shutdown(),
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
      ]);
    }
  });

  test("delete stops children, removes the session row, and refuses when busy", async () => {
    const store = new FakeStore([
      session("s1"),
      session("c1", {
        kind: "subagent",
        parentSessionId: "s1",
        activeStreamId: "cs1",
      }),
    ]);

    let releaseParent!: () => void;
    const parentGate = new Promise<void>((resolve) => {
      releaseParent = resolve;
    });
    let parentStarted!: () => void;
    const parentEntered = new Promise<void>((resolve) => {
      parentStarted = resolve;
    });

    captureAssembly(
      (sessionId) =>
        ({
          sessionId,
          stream: (options: FakeStreamOptions) => {
            parentStarted();
            return Promise.resolve(
              new ReadableStream({
                start(controller) {
                  void parentGate.then(async () => {
                    await options.onFinish("done");
                    controller.close();
                  });
                },
              })
            );
          },
          dispose: () => Promise.resolve(),
        }) as unknown as Agent
    );

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.enqueue({ sessionId: "s1", turn: userTurn("turn-1"), model });
    await parentEntered;
    await vi.waitFor(() =>
      expect(store.sessions.get("s1")?.activeStreamId).not.toBeNull()
    );

    await expect(runner.delete("s1")).rejects.toMatchObject({
      name: "AgentRunnerError",
      code: "SESSION_BUSY",
    });

    releaseParent();
    await vi.waitFor(() => expect(runner.state().running).toHaveLength(0));

    await expect(runner.delete("s1")).resolves.toStrictEqual({
      removed: true,
      sessionIds: ["s1", "c1"],
    });
    expect(
      store.cleared.some(
        (entry) => entry.sessionId === "c1" && entry.status === "canceled"
      )
    ).toBeTruthy();
    await expect(runner.delete("s1")).resolves.toStrictEqual({
      removed: false,
      sessionIds: [],
    });

    await runner.shutdown();
  });
});

/** Branch records for a fake store, parented in order. */
const branchOf = (turns: AgentTurn<AgentToolSet>[]) =>
  turns.map((turn, index) => ({
    id: turn.id,
    sessionId: "s1",
    type: turn.type,
    metadata: {},
    parentId: index === 0 ? null : (turns[index - 1]?.id ?? null),
    status: turn.status,
    detail: {},
    runId: null,
    summary: null,
    completedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    content: turn,
  }));

describe("AgentRunner.fork", () => {
  test("writes one session row and no turn", async () => {
    const turns = [
      fixtureUserTurn("u1", "Hi."),
      assistantTurn("a1", [assistantStep("s1", { text: "Hello." })]),
    ];
    const store = new FakeStore([
      session("s1", { approvalPolicy: "edit", botId: "b-custom" }),
    ]);
    store.branchTurns = branchOf(turns);

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    const result = await runner.fork("s1", "a1");

    expect({
      savedSessions: store.savedSessions.length,
      turnWrites: store.turnWrites.length,
    }).toStrictEqual({ savedSessions: 1, turnWrites: 0 });
    expect(store.savedSessions[0]).toMatchObject({
      id: result.sessionId,
      title: "Fork: ",
      // The head is the turn the branch read follows into the source session.
      activeHeadId: "a1",
      forkedFromSessionId: "s1",
      approvalPolicy: "edit",
      botId: "b-custom",
    });
  });

  test("refuses a fork that would cut a unit before its report", async () => {
    const started = {
      ...assistantTurn("a1", []),
      content: [
        {
          id: "s1",
          type: "assistant",
          createdAt: 1,
          status: "done",
          content: [
            {
              type: "tool-create_subagent",
              toolCallId: "c1",
              input: {},
              state: "output-available",
              output: {
                output: "started subagent x",
                code: "ok",
                metadata: { status: "running", sessionId: "child-1" },
              },
            },
          ],
        },
      ],
    } as unknown as AgentTurn<AgentToolSet>;
    const store = new FakeStore([session("s1")]);
    store.branchTurns = branchOf([fixtureUserTurn("u1", "Hi."), started]);

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    await expect(runner.fork("s1", "a1")).rejects.toMatchObject({
      code: "FORK_WOULD_CUT_PENDING_WORK",
    });
    expect(store.savedSessions).toHaveLength(0);
  });

  test("forks once the unit has reported", async () => {
    const started = {
      ...assistantTurn("a1", []),
      content: [
        {
          id: "s1",
          type: "assistant",
          createdAt: 1,
          status: "done",
          content: [
            {
              type: "tool-create_subagent",
              toolCallId: "c1",
              input: {},
              state: "output-available",
              output: {
                output: "started subagent x",
                code: "ok",
                metadata: { status: "running", sessionId: "child-1" },
              },
            },
          ],
        },
      ],
    } as unknown as AgentTurn<AgentToolSet>;
    const store = new FakeStore([session("s1")]);
    const branch = branchOf([fixtureUserTurn("u1", "Hi."), started]);
    // The report turn carries the key of the inbox item it came from.
    store.branchTurns = [
      ...branch,
      {
        ...branch[1]!,
        id: "n1",
        type: "user",
        metadata: { noticeRef: "subagent-settled:child-1:run-1" },
        content: fixtureUserTurn("n1", "the child reported"),
      },
      {
        ...branch[1]!,
        id: "a2",
        metadata: {},
        content: assistantTurn("a2", [assistantStep("s2", { text: "done" })]),
      },
    ] as typeof branch;

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    const result = await runner.fork("s1", "a2");
    expect(result.sessionId).toBeTruthy();
  });

  test("refuses a turn that has not finished", async () => {
    const streaming = {
      ...assistantTurn("a1", [assistantStep("s1", { text: "Hello." })]),
      status: "streaming" as const,
    };
    const store = new FakeStore([session("s1")]);
    store.branchTurns = branchOf([fixtureUserTurn("u1", "Hi."), streaming]);

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    await expect(runner.fork("s1", "a1")).rejects.toMatchObject({
      code: "TURN_NOT_FORKABLE",
    });
    expect(store.savedSessions).toHaveLength(0);
  });

  test("refuses a turn that is not an answer", async () => {
    const store = new FakeStore([session("s1")]);
    store.branchTurns = branchOf([fixtureUserTurn("u1", "Hi.")]);

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    await expect(runner.fork("s1", "u1")).rejects.toMatchObject({
      code: "TURN_NOT_FORKABLE",
    });
    // The default point is the last turn of the branch, and it is not an answer.
    await expect(runner.fork("s1")).rejects.toMatchObject({
      code: "TURN_NOT_FORKABLE",
    });
  });

  test("refuses a branch with no turn", async () => {
    const store = new FakeStore([session("s1")]);
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    await expect(runner.fork("s1")).rejects.toMatchObject({
      code: "NOTHING_TO_FORK",
    });
  });

  test("rejects a missing session and a turn that is not on the branch", async () => {
    const store = new FakeStore([session("s1")]);
    store.branchTurns = branchOf([
      fixtureUserTurn("u1", "Hi."),
      assistantTurn("a1", [assistantStep("s1", { text: "Hello." })]),
    ]);
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    await expect(runner.fork("missing")).rejects.toMatchObject({
      code: "SESSION_NOT_FOUND",
    });
    await expect(runner.fork("s1", "no-such-turn")).rejects.toMatchObject({
      code: "TURN_NOT_FOUND",
    });
  });
});

const approvalTurn = (
  approvalIds: readonly string[],
  stepId = "step-1"
): TurnRecord => ({
  id: "turn-a1",
  sessionId: "s1",
  type: "assistant",
  metadata: {},
  parentId: null,
  status: "wait_review",
  detail: {},
  runId: null,
  summary: null,
  completedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  content: {
    id: "turn-a1",
    type: "assistant",
    createdAt: 1,
    status: "wait_review",
    content: [
      {
        id: stepId,
        type: "assistant",
        createdAt: 1,
        status: "done",
        request: unrecordedRequestOf("test-model"),
        content: approvalIds.map((approvalId, index) => ({
          type: "tool-write-file" as const,
          toolCallId: `call-${index}`,
          rawInput: "{}",
          state: "approval-requested" as const,
          input: { path: "a.txt", content: "x" },
          approval: {
            id: approvalId,
            createdAt: 1,
          },
        })),
      },
    ],
  },
});

describe("AgentRunner.resume", () => {
  afterEach(() => {
    factoryHook.create = undefined;
  });

  test("rejects missing session with SESSION_NOT_FOUND", async () => {
    const store = new FakeStore();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    await expect(
      runner.resume({
        sessionId: "missing",
        approvals: [
          {
            type: "tool.approval-response",
            id: "call-0",
            turnId: "turn-a1",
            stepId: "step-1",
            approvalId: "app-1",
            approved: true,
            createdAt: 1,
          },
        ],
        model,
      })
    ).rejects.toMatchObject({
      name: "AgentRunnerError",
      code: "SESSION_NOT_FOUND",
    });
  });

  test("refuses an answer for a turn this session does not hold", async () => {
    const store = new FakeStore([session("s1", { status: "wait_review" })]);
    store.branchTurns = [approvalTurn(["app-1"])];
    // The turn came from a session this one reads but does not own, so the
    // write reaches no row.
    store.updateTurn = () => Promise.resolve(0);

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await expect(
      runner.resume({
        sessionId: "s1",
        approvals: [
          {
            type: "tool.approval-response",
            id: "call-0",
            turnId: "turn-a1",
            stepId: "step-1",
            approvalId: "app-1",
            approved: true,
            createdAt: 1,
          },
        ],
        model,
      })
    ).rejects.toMatchObject({ code: "TURN_NOT_FOUND" });
    expect(store.startedRuns).toHaveLength(0);
  });

  test("returns held when unanswered approvals remain, and runs once all are answered", async () => {
    const store = new FakeStore([
      session("s1", {
        status: "wait_review",
        botId: "b-custom",
        approvalPolicy: "readonly",
      }),
    ]);
    store.branchTurns = [approvalTurn(["app-1", "app-2"])];

    const assembled = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    const held = await runner.resume({
      sessionId: "s1",
      approvals: [
        {
          type: "tool.approval-response",
          id: "call-0",
          turnId: "turn-a1",
          stepId: "step-1",
          approvalId: "app-1",
          approved: true,
          createdAt: 1,
        },
      ],
      model,
    });

    expect({
      held,
      actions: store.actions,
    }).toStrictEqual({
      held: { status: "held", awaitingToolApprovals: 1 },
      // A partial answer is a write to the turn, not a completed approval action.
      actions: [],
    });
    expect(assembled).toHaveLength(0);
    expect(store.updatedTurns[0]?.stepIds).toStrictEqual(new Set(["step-1"]));

    // Queue a follow-up item to confirm the resumed run wakes the queue on `done`.
    await store.insertInboxItem({
      sessionId: "s1",
      kind: "user-message",
      dedupeKey: "queued-after-resume",
      deliverAt: "run-boundary",
      content: userTurn("turn-next"),
      payload: { model },
    });

    const started = await runner.resume({
      sessionId: "s1",
      approvals: [
        {
          type: "tool.approval-response",
          id: "call-1",
          turnId: "turn-a1",
          stepId: "step-1",
          approvalId: "app-2",
          approved: true,
          createdAt: 1,
        },
      ],
      model,
    });

    expect(started.status).toBe("running");
    await vi.waitFor(() => expect(assembled).toHaveLength(2));
    expect(assembled[0]).toMatchObject({
      approvalPolicy: "readonly",
      botId: "b-custom",
    });

    await runner.shutdown();
  });
});

describe("AgentRunner.compact", () => {
  afterEach(() => {
    factoryHook.create = undefined;
  });

  test("rejects missing session, live or stale activeStreamId, and wait_review turns", async () => {
    const store = new FakeStore([
      session("busy-marker", { activeStreamId: "stream-old" }),
      session("reviewing"),
    ]);
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
    });

    await expect(runner.compact("missing", { model })).rejects.toMatchObject({
      code: "SESSION_NOT_FOUND",
    });

    await expect(
      runner.compact("busy-marker", { model })
    ).rejects.toMatchObject({
      code: "SESSION_BUSY",
      data: { reason: "running" },
    });

    store.branchTurns = [approvalTurn(["app-1"])];

    await expect(runner.compact("reviewing", { model })).rejects.toMatchObject({
      code: "SESSION_BUSY",
      data: { reason: "wait_review" },
    });
  });

  test("runs manual compaction without recording activity and wakes queued items on finish", async () => {
    const store = new FakeStore([session("s1", { status: "idle" })]);
    const signals: unknown[] = [];
    const preCompact: string[] = [];
    let finishCompaction!: () => Promise<void>;

    const calls = captureAssembly(
      (sessionId) =>
        ({
          sessionId,
          stream: (options: FakeStreamOptions) => {
            signals.push(options.signal);
            if (options.signal.type !== "compaction") {
              queueMicrotask(() => {
                void options.onFinish("done");
              });
              return Promise.resolve(
                new ReadableStream({
                  start(controller) {
                    controller.close();
                  },
                })
              );
            }
            return Promise.resolve(
              new ReadableStream({
                start(controller) {
                  finishCompaction = async () => {
                    await options.onFinish("done");
                    controller.close();
                  };
                },
              })
            );
          },
          dispose: () => Promise.resolve(),
        }) as unknown as Agent
    );

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
      onPreCompact: (sessionId) => preCompact.push(sessionId),
    });

    const { activeStreamId } = await runner.compact("s1", { model });
    expect({
      activeStreamId: Boolean(activeStreamId),
      preCompact,
    }).toStrictEqual({ activeStreamId: true, preCompact: ["s1"] });
    expect(signals).toStrictEqual([{ type: "compaction", trigger: "manual" }]);
    // Manual compaction asks the host for a compaction-only assembly.
    expect(calls[0]?.purpose).toBe("compaction");

    // Queue an inbox item while compacting; completion of compaction wakes the runner.
    await store.insertInboxItem({
      sessionId: "s1",
      kind: "user-message",
      dedupeKey: "after-compact",
      deliverAt: "run-boundary",
      content: userTurn("turn-after"),
      payload: { model },
    });

    await finishCompaction();
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    expect(store.cleared[0]).toStrictEqual({
      sessionId: "s1",
      streamId: activeStreamId,
      status: "idle",
      recordActivity: false,
    });
    expect(store.items).toHaveLength(0);

    await runner.shutdown();
  });

  test("shutdown waits for a live compaction run", async () => {
    const store = new FakeStore([session("s1", { status: "idle" })]);
    let finishCompaction!: () => Promise<void>;

    captureAssembly(
      (sessionId) =>
        ({
          sessionId,
          stream: (options: FakeStreamOptions) => {
            if (options.signal.type !== "compaction") {
              queueMicrotask(() => {
                void options.onFinish("done");
              });
              return Promise.resolve(
                new ReadableStream({
                  start(controller) {
                    controller.close();
                  },
                })
              );
            }
            return Promise.resolve(
              new ReadableStream({
                start(controller) {
                  finishCompaction = async () => {
                    await options.onFinish("done");
                    controller.close();
                  };
                },
              })
            );
          },
          dispose: () => Promise.resolve(),
        }) as unknown as Agent
    );

    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });
    await runner.compact("s1", { model });

    let shutdownDone = false;
    const stopping = runner.shutdown().then(() => {
      shutdownDone = true;
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    // The compaction run is outside the pump; shutdown must not resolve first.
    expect(shutdownDone).toBeFalsy();

    await finishCompaction();
    await stopping;
    expect(shutdownDone).toBeTruthy();
  });

  test("keeps the previous status when a compaction stream fails to start", async () => {
    const store = new FakeStore([session("s1", { status: "done" })]);
    captureAssembly(
      (sessionId) =>
        ({
          sessionId,
          stream: () => Promise.reject(new Error("no compaction")),
          dispose: () => Promise.resolve(),
        }) as unknown as Agent
    );
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await expect(runner.compact("s1", { model })).rejects.toThrow(
      "no compaction"
    );

    expect(store.cleared).toStrictEqual([
      expect.objectContaining({ status: "done", recordActivity: false }),
    ]);
    expect(store.endedRuns[0]?.outcome).toBe("failed");

    await runner.shutdown();
  });
});

describe("AgentRunner wait_review", () => {
  afterEach(() => {
    factoryHook.create = undefined;
  });
  test("neither pauses nor continues claiming on wait_review", async () => {
    const store = new FakeStore([session("s1")]);
    store.claimOnRead = false;
    captureAssembly(() =>
      fakeAgent((options) => {
        void options.onFinish("wait_review");
      })
    );
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
    });

    await vi.waitFor(() => {
      expect(runner.state().running).toHaveLength(0);
    });
    expect(runner.state().paused).toStrictEqual([]);
    expect(store.items).toHaveLength(1);

    await runner.shutdown();
  });
});

/** Start one task that settles only when its signal aborts. */
const spawnWaitingTask = (
  tasks: NonNullable<SessionAgentOptions["tasks"]>,
  settled: () => void
) =>
  tasks.spawn(
    "slow task",
    (signal) =>
      new Promise<void>((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            settled();
            resolve();
          },
          { once: true }
        );
      })
  );

describe("AgentRunner tracked extension tasks", () => {
  afterEach(() => {
    factoryHook.create = undefined;
  });

  /** A store that remembers whether a task settled before the rows went. */
  class TaskStore extends FakeStore {
    settled = false;
    settledAtDelete: boolean | undefined;

    override deleteSession(sessionId: string, deletedAt: Date) {
      this.settledAtDelete = this.settled;
      return super.deleteSession(sessionId, deletedAt);
    }
  }

  const started = async () => {
    const store = new TaskStore([session("s1")]);
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
    });
    await vi.waitFor(() => expect(store.cleared).toHaveLength(1));

    const tasks = calls.at(-1)?.tasks;
    expect(tasks).toBeDefined();

    return { store, runner, tasks: tasks! };
  };

  test("delete stops and awaits them before the rows go", async () => {
    const { store, runner, tasks } = await started();
    let settled = false;
    void spawnWaitingTask(tasks, () => {
      settled = true;
      store.settled = true;
    });

    await runner.delete("s1");

    expect(settled).toBeTruthy();
    expect(store.settledAtDelete).toBeTruthy();
  });

  test("shutdown cancels them and waits", async () => {
    const { runner, tasks } = await started();
    let settled = false;
    void spawnWaitingTask(tasks, () => {
      settled = true;
    });

    await runner.shutdown();

    expect(settled).toBeTruthy();
  });

  test("delete closes the tracker to later work", async () => {
    const { runner, tasks } = await started();
    await runner.delete("s1");

    let ran = false;
    await tasks.spawn("late task", () => {
      ran = true;
    });

    expect(ran).toBeFalsy();
  });

  test("wires signals into createSessionAgent and broadcasts transient extension frames without persisting", async () => {
    const store = new TaskStore([session("s1")]);
    const calls = captureAssembly();
    const runner = createAgentRunner({
      store: asRunnerStore(store),
      resolveHost: ({ sessionId }) => hostConfig(sessionId),
    });

    await runner.createSession({ sessionId: "s1" });
    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("turn-1"),
      model,
    });
    await vi.waitFor(() => expect(store.cleared).toHaveLength(1));

    const signals = calls.at(-1)?.signals;
    expect(signals).toBeDefined();
    if (!signals) {
      throw new Error("expected signals to be wired into createSessionAgent");
    }

    const appendEventSpy = vi.spyOn(store, "appendSessionEvent");
    const turnWritesBefore = store.turnWrites.length;

    const stream = runner.subscribe("s1");
    const reader = stream.getReader();
    const received: SessionStreamEvent<AgentToolSet>[] = [];
    const readDone = (async () => {
      while (true) {
        const next = await reader.read();
        if (next.done) {
          break;
        }
        received.push(next.value);
        if (next.value.type === "extension") {
          break;
        }
      }
    })();

    signals.broadcast("acme.sync", "progress", {
      done: 1,
      total: 2,
    });
    await readDone;
    await reader.cancel();

    expect(received.find((event) => event.type === "extension")).toMatchObject({
      type: "extension",
      pluginId: "acme.sync",
      kind: "progress",
      payload: { done: 1, total: 2 },
    });
    expect({
      sessionEvents: appendEventSpy.mock.calls.length,
      turnWritesDelta: store.turnWrites.length - turnWritesBefore,
    }).toStrictEqual({ sessionEvents: 0, turnWritesDelta: 0 });
  });

  test("pauses on interrupted and continues with an empty inbox without creating a fake user turn", async () => {
    const store = new FakeStore([
      session("s1", {
        status: "interrupted",
        lastPayload: { model: testModel() },
      }),
    ]);
    let runCount = 0;
    factoryHook.create = (options) => {
      runCount += 1;
      const agent = new Agent({
        approvalPolicy: options.approvalPolicy ?? "edit",
        name: "main",
        sessionId: options.sessionId,
        session: options.session,
        store: options.store,
        context: new AgentContext({
          sandbox: options.sandbox,
          sessionId: options.sessionId,
          projectDirs: options.projectDirs,
          sessionDir: options.sessionDir,
          model: options.model.ref,
        }),
        model: options.model.ref,
        resolveModel: options.resolveModel,
      });
      const currentRun = runCount;
      vi.spyOn(agent, "stream").mockImplementation((streamOptions) => {
        const outcome: SessionEndStatus =
          currentRun === 1 ? "interrupted" : "done";
        queueMicrotask(() => {
          void streamOptions.onFinish(outcome, undefined);
        });
        return Promise.resolve(
          new ReadableStream({
            start(controller) {
              controller.close();
            },
          })
        );
      });
      return Promise.resolve(agent);
    };

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.resolve(hostConfig("s1")),
    });

    await runner.enqueue({
      sessionId: "s1",
      turn: userTurn("u1"),
      model: testModel(),
    });
    await vi.waitFor(() => {
      expect(runner.state().paused).toContainEqual({
        sessionId: "s1",
        reason: "interrupted",
      });
    });

    const turnWritesBeforeContinue = store.turnWrites.length;
    const continued = await runner.continueInterrupted({ sessionId: "s1" });
    await expect(continued.settled).resolves.toBe("done");
    expect(store.startedRuns.at(-1)?.trigger).toBe("continue");
    expect(store.turnWrites).toHaveLength(turnWritesBeforeContinue);
    expect(runner.state().paused).toStrictEqual([]);
  });

  test("continueInterrupted drains queued inbox items, guards invalid sessions, preserves pause on failure, and blocks concurrent calls", async () => {
    const store = new FakeStore([
      session("s-queued", {
        status: "interrupted",
        lastPayload: { model: testModel() },
      }),
      session("s-nomodel", {
        status: "interrupted",
        lastPayload: null,
      }),
      session("s-sub", {
        kind: "subagent",
        status: "interrupted",
        lastPayload: { model: testModel() },
      }),
    ]);

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.resolve(hostConfig("s-queued")),
    });

    factoryHook.create = (options) => {
      const agent = new Agent({
        approvalPolicy: options.approvalPolicy ?? "edit",
        name: "main",
        sessionId: options.sessionId,
        session: options.session,
        store: options.store,
        context: new AgentContext({
          sandbox: options.sandbox,
          sessionId: options.sessionId,
          projectDirs: options.projectDirs,
          sessionDir: options.sessionDir,
          model: options.model.ref,
        }),
        model: options.model.ref,
        resolveModel: options.resolveModel,
      });
      vi.spyOn(agent, "stream").mockImplementation((streamOptions) => {
        queueMicrotask(() => {
          void streamOptions.onFinish("done", undefined);
        });
        return Promise.resolve(
          new ReadableStream({
            start(controller) {
              controller.close();
            },
          })
        );
      });
      return Promise.resolve(agent);
    };

    // Missing session and subagent session reject with typed errors.
    await expect(
      runner.continueInterrupted({ sessionId: "missing" })
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    await expect(
      runner.continueInterrupted({ sessionId: "s-sub" })
    ).rejects.toMatchObject({ code: "SESSION_NOT_RUNNABLE" });
    await expect(
      runner.continueInterrupted({ sessionId: "s-nomodel" })
    ).rejects.toMatchObject({ code: "SESSION_NOT_RUNNABLE" });

    // Queued inbox items drain via inbox trigger instead of empty-inbox continue.
    await store.insertInboxItem({
      sessionId: "s-queued",
      kind: "user-message",
      dedupeKey: "u-queued",
      deliverAt: "run-boundary",
      content: userTurn("u-queued"),
      payload: { model: testModel() },
    });

    // Hold listInboxItems to prove a concurrent continueInterrupted gets SESSION_BUSY.
    let releaseInbox!: () => void;
    const inboxGate = new Promise<void>((resolve) => {
      releaseInbox = resolve;
    });
    const origList = store.listInboxItems.bind(store);
    const listSpy = vi
      .spyOn(store, "listInboxItems")
      .mockImplementationOnce(async (id) => {
        await inboxGate;
        return await origList(id);
      });

    const firstPromise = runner.continueInterrupted({ sessionId: "s-queued" });
    await expect(
      runner.continueInterrupted({ sessionId: "s-queued" })
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });
    releaseInbox();
    listSpy.mockRestore();

    const first = await firstPromise;
    expect({
      settled: await first.settled,
      trigger: store.startedRuns.at(-1)?.trigger,
    }).toStrictEqual({ settled: "done", trigger: "inbox" });
  });

  test("continueInterrupted restores pause on launch failure and blocks peer compact, wake, and busy checks while preparing", async () => {
    const store = new FakeStore([
      session("s-lock", {
        status: "interrupted",
        lastPayload: { model: testModel() },
      }),
    ]);

    let resolveCalls = 0;
    let streamCount = 0;
    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => {
        resolveCalls += 1;
        // Run 1 starts via inbox -> settles interrupted; Run 2 fails after pauseCleared = true; Run 3 succeeds.
        if (resolveCalls === 2) {
          return Promise.reject(new Error("host assembly boom"));
        }
        return Promise.resolve(hostConfig("s-lock"));
      },
    });

    factoryHook.create = (options) => {
      streamCount += 1;
      const runIndex = streamCount;
      const agent = new Agent({
        approvalPolicy: options.approvalPolicy ?? "edit",
        name: "main",
        sessionId: options.sessionId,
        session: options.session,
        store: options.store,
        context: new AgentContext({
          sandbox: options.sandbox,
          sessionId: options.sessionId,
          projectDirs: options.projectDirs,
          sessionDir: options.sessionDir,
          model: options.model.ref,
        }),
        model: options.model.ref,
        resolveModel: options.resolveModel,
      });
      vi.spyOn(agent, "stream").mockImplementation((streamOptions) => {
        const outcome: SessionEndStatus =
          runIndex === 1 ? "interrupted" : "done";
        queueMicrotask(() => {
          void streamOptions.onFinish(outcome, undefined);
        });
        return Promise.resolve(
          new ReadableStream({
            start(controller) {
              controller.close();
            },
          })
        );
      });
      return Promise.resolve(agent);
    };

    // First run settles as `interrupted` -> session is paused in memory.
    await runner.enqueue({
      sessionId: "s-lock",
      turn: userTurn("u1"),
      model: testModel(),
    });
    await vi.waitFor(() => {
      expect(runner.state().paused).toContainEqual({
        sessionId: "s-lock",
        reason: "interrupted",
      });
    });

    // Second call fails inside `#startRun` after `pauseCleared = true`:
    // pause state must be restored and `#continuing` must be released.
    await expect(
      runner.continueInterrupted({ sessionId: "s-lock" })
    ).rejects.toThrow("host assembly boom");
    const pausedAfterFailure = runner.state().paused;

    // On retry, pause inside `listInboxItems` so peer `isSessionBusy`, `compact`,
    // and `wake` observe the `#continuing` lock window before registration.
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const origList = store.listInboxItems.bind(store);
    const listSpy = vi
      .spyOn(store, "listInboxItems")
      .mockImplementationOnce(async (id) => {
        await gate;
        return await origList(id);
      });

    const retryPromise = runner.continueInterrupted({ sessionId: "s-lock" });
    const busyDuringPrepare = runner.isSessionBusy("s-lock");
    runner.wakeAfterPause("s-lock");
    await Promise.resolve();
    const runsDuringPrepare = runner.state().running;

    await expect(
      runner.compact("s-lock", { model: testModel() })
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });

    releaseGate();
    listSpy.mockRestore();
    const retried = await retryPromise;

    expect({
      pausedAfterFailure,
      busyDuringPrepare,
      runsDuringPrepare,
      settled: await retried.settled,
      pausedAfterSuccess: runner.state().paused,
    }).toStrictEqual({
      pausedAfterFailure: [{ sessionId: "s-lock", reason: "interrupted" }],
      busyDuringPrepare: true,
      runsDuringPrepare: [],
      settled: "done",
      pausedAfterSuccess: [],
    });
  });

  test("restart waits for Continue when an interrupted session still has queued inbox work", async () => {
    const store = new FakeStore([
      session("s-restart", {
        status: "interrupted",
        lastPayload: { model: testModel() },
      }),
    ]);
    // Keep the queued row during startup's stale-notice scan so the restart
    // path sees the same pending item a real database would hold.
    store.claimOnRead = false;
    await store.insertInboxItem({
      sessionId: "s-restart",
      kind: "user-message",
      dedupeKey: "queued-after-interrupt",
      deliverAt: "run-boundary",
      content: userTurn("u-queued"),
      payload: { model: testModel() },
    });

    factoryHook.create = (options) => {
      const agent = new Agent({
        approvalPolicy: options.approvalPolicy ?? "edit",
        name: "main",
        sessionId: options.sessionId,
        session: options.session,
        store: options.store,
        context: new AgentContext({
          sandbox: options.sandbox,
          sessionId: options.sessionId,
          projectDirs: options.projectDirs,
          sessionDir: options.sessionDir,
          model: options.model.ref,
        }),
        model: options.model.ref,
        resolveModel: options.resolveModel,
      });
      vi.spyOn(agent, "stream").mockImplementation((streamOptions) => {
        queueMicrotask(() => {
          void streamOptions.onFinish("done", undefined);
        });
        return Promise.resolve(
          new ReadableStream({
            start(controller) {
              controller.close();
            },
          })
        );
      });
      return Promise.resolve(agent);
    };

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.resolve(hostConfig("s-restart")),
    });

    const report = await runner.start();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    const startedBeforeContinue = [...store.startedRuns];
    runner.wake("s-restart");
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    const startedAfterAutomaticWake = [...store.startedRuns];

    const continued = await runner.continueInterrupted({
      sessionId: "s-restart",
    });

    expect({
      woken: report.woken,
      startedBeforeContinue,
      startedAfterAutomaticWake,
      settled: await continued.settled,
      startedAfterContinue: store.startedRuns.map((run) => run.trigger),
    }).toStrictEqual({
      woken: [],
      startedBeforeContinue: [],
      startedAfterAutomaticWake: [],
      settled: "done",
      startedAfterContinue: ["inbox"],
    });

    await runner.shutdown();
  });

  test("an explicit wake with nothing to run does not leave an interrupted session auto-resumable", async () => {
    const store = new FakeStore([
      session("s-oneshot", {
        status: "interrupted",
        lastPayload: { model: testModel() },
      }),
    ]);
    store.claimOnRead = false;

    factoryHook.create = (options) => {
      const agent = new Agent({
        approvalPolicy: options.approvalPolicy ?? "edit",
        name: "main",
        sessionId: options.sessionId,
        session: options.session,
        store: options.store,
        context: new AgentContext({
          sandbox: options.sandbox,
          sessionId: options.sessionId,
          projectDirs: options.projectDirs,
          sessionDir: options.sessionDir,
          model: options.model.ref,
        }),
        model: options.model.ref,
        resolveModel: options.resolveModel,
      });
      vi.spyOn(agent, "stream").mockImplementation((streamOptions) => {
        queueMicrotask(() => {
          void streamOptions.onFinish("done", undefined);
        });
        return Promise.resolve(
          new ReadableStream({
            start(controller) {
              controller.close();
            },
          })
        );
      });
      return Promise.resolve(agent);
    };

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.resolve(hostConfig("s-oneshot")),
    });

    // An explicit resume with no inbox item clears nothing durable. A later
    // timer/notice wake must still wait for the Operator.
    runner.wakeAfterPause("s-oneshot");
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    await store.insertInboxItem({
      sessionId: "s-oneshot",
      kind: "user-message",
      dedupeKey: "arrived-later",
      deliverAt: "run-boundary",
      content: userTurn("u-later"),
      payload: { model: testModel() },
    });
    runner.wake("s-oneshot");
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(store.startedRuns).toStrictEqual([]);
    await runner.shutdown();
  });

  test("records Outbox items for done-with-text, wait_review, interrupted, and error runs, and skips silent done and canceled", async () => {
    const cases: {
      name: string;
      status: SessionEndStatus;
      turn?: AgentTurn<AgentToolSet>;
    }[] = [
      {
        name: "s-outbox-done",
        status: "done",
        turn: assistantTurn("t-done", [
          assistantStep("st-done", { text: "All green." }),
        ]),
      },
      {
        name: "s-outbox-silent",
        status: "done",
        turn: assistantTurn("t-silent", [
          assistantStep("st-silent", { text: "   " }),
        ]),
      },
      {
        name: "s-outbox-review",
        status: "wait_review",
        turn: assistantTurn("t-review", []),
      },
      {
        name: "s-outbox-interrupted",
        status: "interrupted",
        turn: assistantTurn("t-interrupted", []),
      },
      {
        name: "s-outbox-error-no-turn",
        status: "error",
        turn: undefined,
      },
      {
        name: "s-outbox-canceled",
        status: "canceled",
        turn: assistantTurn("t-canceled", [
          assistantStep("st-canceled", { text: "Aborted." }),
        ]),
      },
    ];

    const store = new FakeStore(cases.map((entry) => session(entry.name)));
    const recorded: OutboxRecordInput[] = [];
    const bySession = new Map(cases.map((entry) => [entry.name, entry]));

    factoryHook.create = (options) => {
      const target = bySession.get(options.sessionId);
      const agent = new Agent({
        approvalPolicy: options.approvalPolicy ?? "edit",
        name: "main",
        sessionId: options.sessionId,
        session: options.session,
        store: options.store,
        context: new AgentContext({
          sandbox: options.sandbox,
          sessionId: options.sessionId,
          projectDirs: options.projectDirs,
          sessionDir: options.sessionDir,
          model: options.model.ref,
        }),
        model: options.model.ref,
        resolveModel: options.resolveModel,
      });
      vi.spyOn(agent, "stream").mockImplementation((streamOptions) => {
        queueMicrotask(() => {
          void streamOptions.onFinish(target?.status ?? "done", target?.turn);
        });
        return Promise.resolve(
          new ReadableStream({
            start(controller) {
              controller.close();
            },
          })
        );
      });
      return Promise.resolve(agent);
    };

    const runner = createAgentRunner({
      outbox: {
        recordOutboxItem: (input) => {
          recorded.push(input);
          return Promise.resolve();
        },
      },
      store: store as unknown as AgentRunnerStore,
      resolveHost: ({ sessionId }) => Promise.resolve(hostConfig(sessionId)),
    });

    for (const entry of cases) {
      await runner.enqueue({
        sessionId: entry.name,
        turn: userTurn(`u-${entry.name}`),
        model: testModel(),
      });
    }

    await vi.waitFor(() => {
      expect(store.cleared).toHaveLength(cases.length);
    });

    expect(
      recorded.map(({ kind, sessionId, turnId, runId }) => ({
        hasRunId: runId.length > 0,
        kind,
        sessionId,
        turnId,
      }))
    ).toStrictEqual([
      {
        hasRunId: true,
        kind: "done",
        sessionId: "s-outbox-done",
        turnId: "t-done",
      },
      {
        hasRunId: true,
        kind: "wait_review",
        sessionId: "s-outbox-review",
        turnId: "t-review",
      },
      {
        hasRunId: true,
        kind: "interrupted",
        sessionId: "s-outbox-interrupted",
        turnId: "t-interrupted",
      },
      {
        hasRunId: true,
        kind: "error",
        sessionId: "s-outbox-error-no-turn",
        turnId: null,
      },
    ]);

    await runner.shutdown();
  });

  test("records an error Outbox item and persists error status when run startup fails before opening a stream", async () => {
    const recorded: OutboxRecordInput[] = [];
    const order: string[] = [];
    const store = new FakeStore([session("s-start-fail")], order);
    const realClearActiveStream = store.clearActiveStream.bind(store);
    let releaseClear!: () => void;
    const clearGate = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    vi.spyOn(store, "clearActiveStream").mockImplementation(async (...args) => {
      const result = await realClearActiveStream(...args);
      await clearGate;
      return result;
    });
    let releaseOutbox!: () => void;
    const outboxGate = new Promise<void>((resolve) => {
      releaseOutbox = resolve;
    });

    const runner = createAgentRunner({
      outbox: {
        recordOutboxItem: (input) => {
          order.push("outbox");
          recorded.push(input);
          return outboxGate;
        },
      },
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.reject(new Error("sandbox unavailable")),
    });

    const iterator = runner.subscribe("s-start-fail")[Symbol.asyncIterator]();
    let endRunId: string | undefined;
    const eventsDone = (async () => {
      while (true) {
        const next = await iterator.next();
        if (next.done) {
          break;
        }
        if (next.value.type === "run.end") {
          endRunId = next.value.streamId;
          order.push("run.end");
          break;
        }
      }
    })();

    await runner.enqueue({
      sessionId: "s-start-fail",
      turn: userTurn("u-start-fail"),
      model: testModel(),
    });

    await vi.waitFor(() => {
      expect(order).toStrictEqual(["setActiveStream", "clearActiveStream"]);
    });
    expect(endRunId).toBeUndefined();

    releaseClear();
    await vi.waitFor(() => {
      expect(order).toStrictEqual([
        "setActiveStream",
        "clearActiveStream",
        "outbox",
      ]);
    });
    expect(endRunId).toBeUndefined();

    releaseOutbox();
    await eventsDone;

    expect({
      clearedStatus: store.cleared.at(-1)?.status,
      order,
      runIdMatches: endRunId === recorded[0]?.runId && endRunId !== undefined,
      recorded: recorded.map(({ kind, sessionId, turnId }) => ({
        kind,
        sessionId,
        turnId,
      })),
    }).toStrictEqual({
      clearedStatus: "error",
      order: ["setActiveStream", "clearActiveStream", "outbox", "run.end"],
      runIdMatches: true,
      recorded: [
        {
          kind: "error",
          sessionId: "s-start-fail",
          turnId: null,
        },
      ],
    });

    await iterator.return?.();
    await runner.shutdown();
  });

  test("skips recording an Outbox item when pre-stream startup failure cannot persist error status", async () => {
    const store = new FakeStore([session("s-deleted-midstart")]);
    vi.spyOn(store, "setActiveStream").mockResolvedValue(0);
    const recorded: OutboxRecordInput[] = [];

    const runner = createAgentRunner({
      outbox: {
        recordOutboxItem: (input) => {
          recorded.push(input);
          return Promise.resolve();
        },
      },
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.reject(new Error("sandbox unavailable")),
    });

    const sub = runner.subscribe("s-deleted-midstart");
    const iterator = sub[Symbol.asyncIterator]();
    const eventsDone = (async () => {
      while (true) {
        const next = await iterator.next();
        if (next.done || next.value.type === "run.end") {
          break;
        }
      }
    })();

    await runner.enqueue({
      sessionId: "s-deleted-midstart",
      turn: userTurn("u-deleted-midstart"),
      model: testModel(),
    });

    await eventsDone;

    expect(recorded).toStrictEqual([]);
    expect(store.cleared).toStrictEqual([]);

    await iterator.return?.();
    await runner.shutdown();
  });

  test("skips recording an Outbox item when clearing the failed stream affects no row", async () => {
    const store = new FakeStore([session("s-clear-fail")]);
    const clearActiveStream = vi
      .spyOn(store, "clearActiveStream")
      .mockResolvedValue(0);
    const recorded: OutboxRecordInput[] = [];

    const runner = createAgentRunner({
      outbox: {
        recordOutboxItem: (input) => {
          recorded.push(input);
          return Promise.resolve();
        },
      },
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.reject(new Error("sandbox unavailable")),
    });

    const iterator = runner.subscribe("s-clear-fail")[Symbol.asyncIterator]();
    let endRunId: string | undefined;
    const eventsDone = (async () => {
      while (true) {
        const next = await iterator.next();
        if (next.done) {
          break;
        }
        if (next.value.type === "run.end") {
          endRunId = next.value.streamId;
          break;
        }
      }
    })();

    await runner.enqueue({
      sessionId: "s-clear-fail",
      turn: userTurn("u-clear-fail"),
      model: testModel(),
    });

    await eventsDone;

    expect(recorded).toStrictEqual([]);
    expect(clearActiveStream).toHaveBeenCalledOnce();
    expect(store.sessions.get("s-clear-fail")?.activeStreamId).toBe(endRunId);

    await iterator.return?.();
    await runner.shutdown();
  });

  test("settles onFinish before rejecting the stream when RunController catches an early turn error", async () => {
    const order: string[] = [];
    const boom = new Error("turn start write failed");
    const agentSession = new AgentSession({ turns: [] });
    vi.spyOn(agentSession, "startTurn").mockRejectedValue(boom);

    const agent = new Agent({
      approvalPolicy: "edit",
      name: "main",
      sessionId: "s-rc-error",
      session: agentSession,
      store: Object.assign(new FakeStore([session("s-rc-error")]), {
        saveTurn: () => Promise.resolve(1),
      }) as unknown as AgentRunnerStore,
      context: new AgentContext({
        sandbox: testSandbox("/tmp", "/tmp/sessions/s-rc-error"),
        sessionId: "s-rc-error",
        projectDirs: ["/tmp"],
        sessionDir: "/tmp/sessions/s-rc-error",
        model: testModel(),
      }),
      model: testModel(),
      resolveModel: testResolveModel,
    });

    const stream = await agent.stream({
      turns: [userTurn("u-rc-error")],
      model: testModel(),
      streamId: "run-rc-error",
      signal: { type: "turn" },
      onFinish: async (status, turn) => {
        await new Promise((resolve) => {
          setTimeout(resolve, 10);
        });
        order.push(`onFinish:${status}:${turn?.id ?? "none"}`);
      },
    });

    const reader = stream.getReader();
    let caught: unknown;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
      }
    } catch (error) {
      caught = error;
      order.push("stream-rejected");
    }

    expect(caught).toBe(boom);
    expect(order).toStrictEqual(["onFinish:error:none", "stream-rejected"]);
  });
});
