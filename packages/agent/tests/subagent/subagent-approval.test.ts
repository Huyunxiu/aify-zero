/**
 * A Subagent that waits on a Tool decision, and what happens after one.
 *
 * The seam is the supervisor: a child run ends in `wait_review`, a person answers
 * the held call, and the supervisor writes that answer to the child's Transcript
 * before it starts the run that executes it. The child agent is faked because
 * the subject is the supervisor's decisions, not what the kernel writes.
 */
import type {
  AgentTurn,
  EnqueueInboxInput,
  InboxItem,
} from "@workspace/agent-client";
import { describe, expect, test, vi } from "vitest";

import { AgentContext } from "../../src/agent-context.js";
import type { Agent } from "../../src/agents.js";
import type { AssemblyGeneration } from "../../src/extensions/lifecycle.js";
import type { NoticeWriter } from "../../src/inbox/notice-writer.js";
import { SessionEventRegistry } from "../../src/session-events.js";
import type { AgentStore } from "../../src/storage/index.js";
import type {
  SessionEndStatus,
  SessionRecord,
  SessionWrite,
  TurnRecord,
} from "../../src/storage/types.js";
import type * as CreateModule from "../../src/subagent/create.js";
import type { SubagentHost } from "../../src/subagent/create.js";
import { SUBAGENT_DEFINITIONS } from "../../src/subagent/definitions.js";
import { SubagentSupervisor } from "../../src/subagent/supervisor.js";
import type { AgentToolSet } from "../../src/types.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";

type FakeChild = {
  sessionId: string;
  streamKind: "turn";
  context: { model: ReturnType<typeof testModel> };
  session: { turns: AgentTurn<AgentToolSet>[] };
  readonly runs: {
    claims?: readonly { inboxId: string }[];
    turns: readonly AgentTurn<AgentToolSet>[];
  }[];
  abort(): void;
  dispose(): Promise<void>;
  stream(options: unknown): Promise<ReadableStream<never>>;
  finish(status: SessionEndStatus): Promise<void>;
};

const children = vi.hoisted(() => ({ made: [] as FakeChild[] }));

vi.mock(import("../../src/subagent/create.js"), async (importOriginal) => {
  const actual = await importOriginal<typeof CreateModule>();
  return {
    ...actual,
    buildSubagent: (_host: unknown, options: { sessionId: string }) => {
      children.made.push(fakeChild(options.sessionId));
      return children.made.at(-1) as unknown as Agent;
    },
  };
});

function fakeChild(sessionId: string): FakeChild {
  const runs: FakeChild["runs"][number][] = [];
  let settle: ((status: SessionEndStatus) => Promise<void>) | undefined;
  let close: (() => void) | undefined;

  return {
    sessionId,
    streamKind: "turn",
    context: { model: testModel() },
    session: { turns: [] },
    runs,
    abort: () => {
      void settle?.("canceled");
    },
    dispose: () => Promise.resolve(),
    stream: (options: unknown) => {
      const input = options as {
        claims?: readonly { inboxId: string }[];
        turns: readonly AgentTurn<AgentToolSet>[];
        onFinish: (status: SessionEndStatus) => Promise<void>;
      };
      runs.push({
        ...(input.claims === undefined ? {} : { claims: input.claims }),
        turns: input.turns,
      });
      // A claim consumes its row, the way the kernel's claim write does.
      for (const claim of input.claims ?? []) {
        void active.deleteInboxItems(sessionId, [claim.inboxId]);
      }

      // The source closes after `onFinish`, not before it. That order is the
      // opposite of the kernel's, so the registry can warn that a run started
      // while another was running when settlement opens the next run. It is a
      // property of this fake, not of the supervisor.
      const body = new ReadableStream<never>({
        start(controller) {
          let closed = false;
          close = () => {
            if (!closed) {
              closed = true;
              controller.close();
            }
          };
        },
      });
      settle = async (status) => {
        await input.onFinish(status);
        close?.();
      };

      return Promise.resolve(body);
    },
    finish: async (status) => {
      await settle?.(status);
    },
  };
}

let active: FakeStore;

const notices = vi.hoisted(() => ({ written: [] as string[] }));

const noticeWriter = (): NoticeWriter => ({
  write: (request) => {
    notices.written.push(request.text);
    return Promise.resolve(undefined as InboxItem | undefined);
  },
  canDeliver: () => true,
  resetBudget: () => {},
});

const asStore = (store: FakeStore): AgentStore =>
  store as unknown as AgentStore;

/** The minimal record shape a branch read returns. */
const turnRecord = (
  sessionId: string,
  turn: AgentTurn<AgentToolSet>
): TurnRecord => ({
  completedAt: null,
  content: turn,
  createdAt: new Date(1),
  detail: undefined,
  id: turn.id,
  metadata: {},
  parentId: null,
  runId: null,
  sessionId,
  status: turn.status,
  summary: null,
  type: turn.type,
  updatedAt: new Date(1),
});

class FakeStore {
  readonly sessions = new Map<string, SessionRecord>();
  readonly items: InboxItem[] = [];
  readonly turns = new Map<string, AgentTurn<AgentToolSet>[]>();
  readonly actions: {
    sessionId: string;
    action: unknown;
    turnId?: string;
    stepId?: string;
  }[] = [];
  readonly runEnds: { sessionId: string; runId: string }[] = [];
  readonly runStarts: { sessionId: string; runId: string }[] = [];
  readonly branchReads: {
    sessionId: string;
    options?: {
      activeStreamId?: string;
      fromTurnId?: string;
      tailTurns?: number;
    };
  }[] = [];
  #seq = 0;

  getSessionById(sessionId: string): Promise<SessionRecord | null> {
    return Promise.resolve(this.sessions.get(sessionId) ?? null);
  }

  saveSession(write: SessionWrite): Promise<boolean> {
    this.sessions.set(write.id, {
      activeHeadId: null,
      activeStreamId: null,
      approvalPolicy: write.approvalPolicy ?? "edit",
      botId: write.botId ?? "default",
      createdAt: new Date(1),
      delegateBotId: write.delegateBotId ?? null,
      deletedAt: null,
      forkedFromSessionId: null,
      id: write.id,
      kind: write.kind ?? "main",
      lastPayload: null,
      metadata: write.metadata ?? {},
      parentSessionId: write.parentSessionId ?? null,
      parentToolCallId: write.parentToolCallId ?? null,
      projectId: write.projectId ?? null,
      status: "idle",
      subagentName: write.subagentName ?? null,
      title: write.title,
      updatedAt: new Date(1),
    });

    return Promise.resolve(true);
  }

  findSessionByParentToolCall({
    parentSessionId,
    toolCallId,
  }: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<SessionRecord | null> {
    return Promise.resolve(
      [...this.sessions.values()].find(
        (session) =>
          session.parentSessionId === parentSessionId &&
          session.parentToolCallId === toolCallId
      ) ?? null
    );
  }

  findSessionBySubagentName({
    parentSessionId,
    name,
  }: {
    parentSessionId: string;
    name: string;
  }): Promise<SessionRecord | null> {
    return Promise.resolve(
      [...this.sessions.values()].find(
        (session) =>
          session.parentSessionId === parentSessionId &&
          session.subagentName === name
      ) ?? null
    );
  }

  listChildSessions(parentSessionId: string): Promise<SessionRecord[]> {
    return Promise.resolve(
      [...this.sessions.values()].filter(
        (session) => session.parentSessionId === parentSessionId
      )
    );
  }

  getBranchTurns(
    sessionId: string,
    options?: {
      activeStreamId?: string;
      fromTurnId?: string;
      tailTurns?: number;
    }
  ): Promise<TurnRecord[]> {
    this.branchReads.push({
      ...(options === undefined ? {} : { options }),
      sessionId,
    });

    // The bound itself is proved against the real store; a copy of it here would
    // only test this fake. This store records what was asked and returns the
    // rows, so a caller that reads a stale window still sees what it asked for.
    // A copy, the way a real read returns rows: a caller that changes a turn in
    // memory must write it back, or the store keeps the row it read.
    return Promise.resolve(
      (this.turns.get(sessionId) ?? []).map((turn) =>
        turnRecord(sessionId, structuredClone(turn))
      )
    );
  }

  updateTurn(
    sessionId: string,
    id: string,
    turn: AgentTurn<AgentToolSet>
  ): Promise<number> {
    const branch = this.turns.get(sessionId) ?? [];
    const index = branch.findIndex((entry) => entry.id === id);
    if (index === -1) {
      return Promise.resolve(0);
    }

    branch[index] = turn;
    return Promise.resolve(1);
  }

  appendAction(input: {
    sessionId: string;
    action: unknown;
    turnId?: string;
    stepId?: string;
  }): Promise<number> {
    this.actions.push(input);
    return Promise.resolve(1);
  }

  listOpenRuns() {
    return Promise.resolve([]);
  }

  appendRecovery() {
    return Promise.resolve();
  }

  startRun(input: { sessionId: string; runId: string }) {
    this.runStarts.push(input);
    return Promise.resolve();
  }

  endRun(input: { sessionId: string; runId: string }) {
    this.runEnds.push(input);
    return Promise.resolve();
  }

  appendSessionEvent() {
    return Promise.resolve(0);
  }

  listSessionEvents() {
    return Promise.resolve([]);
  }

  listTurnSteps() {
    return Promise.resolve({ hasMore: false, steps: [] });
  }

  listTurnSummaries() {
    return Promise.resolve([]);
  }

  rebuildTurns() {
    return Promise.resolve([]);
  }

  modelHistoryStartTurnId() {
    return Promise.resolve();
  }

  setActiveStream(sessionId: string, streamId: string): Promise<number> {
    const row = this.sessions.get(sessionId);
    if (row !== undefined) {
      row.activeStreamId = streamId;
      row.status = "running";
    }

    return Promise.resolve(1);
  }

  clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus
  ): Promise<number> {
    const row = this.sessions.get(sessionId);
    if (row?.activeStreamId !== streamId) {
      return Promise.resolve(0);
    }

    row.activeStreamId = null;
    row.status = status;

    return Promise.resolve(1);
  }

  insertInboxItem(input: EnqueueInboxInput): Promise<InboxItem> {
    const existing = this.items.find(
      (item) =>
        item.sessionId === input.sessionId && item.dedupeKey === input.dedupeKey
    );
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }

    this.#seq += 1;
    const item: InboxItem = {
      content: input.content,
      createdAt: 1,
      dedupeKey: input.dedupeKey,
      deliverAt: input.deliverAt,
      id: `item-${String(this.#seq)}`,
      kind: input.kind,
      payload: input.payload,
      seq: this.#seq,
      sessionId: input.sessionId,
    };
    this.items.push(item);

    return Promise.resolve(item);
  }

  listInboxItems(sessionId: string): Promise<InboxItem[]> {
    return Promise.resolve(
      this.items.filter((item) => item.sessionId === sessionId)
    );
  }

  deleteInboxItems(
    sessionId: string,
    ids?: readonly string[]
  ): Promise<number> {
    const kept = this.items.filter(
      (item) =>
        item.sessionId !== sessionId ||
        (ids !== undefined && !ids.includes(item.id))
    );
    const removed = this.items.length - kept.length;
    this.items.splice(0, this.items.length, ...kept);

    return Promise.resolve(removed);
  }
}

/** The parent agent double: the supervisor reads the session, model, and policy. */
const parentAgent = (generation?: AssemblyGeneration): Agent =>
  ({
    approvalPolicy: "edit",
    context: {
      botId: undefined,
      delegatableBots: [
        { description: "Reviews", id: "bot-reviewer", name: "Reviewer" },
      ],
      instructionsSections: [],
      model: testModel(),
      projectId: undefined,
    },
    extensions: { capability: () => {} },
    resolveModel: testResolveModel,
    sessionId: "parent-1",
    toolExposure: new Map(),
    toolRoute: new Map(),
    tools: {},
    ...(generation === undefined ? {} : { retain: () => generation.retain() }),
  }) as unknown as Agent;

/** The host a continuation of a built-in Subagent runs on. */
const continuationHost = (): SubagentHost => ({
  approvalPolicy: "edit",
  context: new AgentContext({
    model: testModel(),
    projectDirs: ["/tmp"],
    sandbox: testSandbox("/tmp", "/tmp/sessions/parent-1"),
    sessionDir: "/tmp/sessions/parent-1",
    sessionId: "parent-1",
    instructionsSections: [],
  }),
  resolveModel: testResolveModel,
  sessionId: "parent-1",
  toolExposure: new Map(),
  toolRoute: new Map(),
  tools: {},
});

const definition = SUBAGENT_DEFINITIONS[0]!;
const CALL = "call-destroy";
const APPROVAL = "approval-1";

/** A child assistant turn held on one Tool call that asks. */
const heldTurn = (
  approvals: { approvalId: string; toolCallId: string; toolName: string }[]
): AgentTurn<AgentToolSet> =>
  ({
    content: [
      {
        completedAt: 2,
        content: [
          { createdAt: 1, state: "done", text: "Let me act.", type: "text" },
          ...approvals.map((entry) => ({
            approval: { createdAt: 1, id: entry.approvalId },
            input: { id: "record-1" },
            rawInput: "",
            state: "approval-requested" as const,
            toolCallId: entry.toolCallId,
            toolName: entry.toolName,
            type: "dynamic-tool" as const,
          })),
        ],
        createdAt: 1,
        id: "step-1",
        request: {
          approvalPolicy: "edit",
          model: testModel().modelId,
          providerId: testModel().providerId,
        },
        status: "done",
        type: "assistant",
      },
    ],
    createdAt: 1,
    id: "turn-1",
    status: "wait_review",
    type: "assistant",
  }) as never;

const fixture = (
  options: {
    timeoutMs?: number;
    /** What the runner answers about a Bot row; null means the Bot is gone. */
    botLabel?: (
      botId: string
    ) => { name: string; avatarPath: string | null } | null;
    /** Release the continuation host that a resumed approval acquired. */
    releaseContinuation?: () => Promise<void>;
  } = {}
) => {
  active = new FakeStore();
  children.made.length = 0;
  notices.written.length = 0;

  const registry = new SessionEventRegistry<AgentToolSet>();
  const supervisor = new SubagentSupervisor({
    limit: 4,
    notices: noticeWriter(),
    now: () => 1000,
    registry,
    ...(options.botLabel === undefined
      ? {}
      : {
          resolveDelegatedBotLabel: (botId) =>
            Promise.resolve(options.botLabel!(botId)),
        }),
    resolveContinuationHost: () =>
      Promise.resolve({
        host: continuationHost(),
        release: options.releaseContinuation ?? (() => Promise.resolve()),
      }),
    // A Delegated Bot child assembles through the host, so the fixture answers
    // the two calls that build one, with the same fake child.
    resolveSubagentHost: () =>
      Promise.resolve({
        approvalPolicy: "edit",
        botAvatarPath: null,
        botName: "Reviewer",
        host: {
          projectDirs: ["/tmp"],
          resolveModel: testResolveModel,
          sandbox: testSandbox("/tmp", "/tmp/sessions/parent-1"),
          sessionDir: "/tmp/sessions/parent-1",
        },
        model: { ref: testModel() },
      }),
    createDelegatedAgent: (input) => {
      children.made.push(fakeChild(input.sessionId));

      return Promise.resolve(children.made.at(-1) as unknown as Agent);
    },
    store: asStore(active),
    timeoutMs: options.timeoutMs ?? 0,
  });

  return {
    registry,
    store: active,
    supervisor,
    subagents: supervisor.forParent(parentAgent()),
  };
};

/** A child row parked on a held step, with its turn in the fake transcript. */
const parkedChild = async (
  store: FakeStore,
  approvals = [
    { approvalId: APPROVAL, toolCallId: CALL, toolName: "svc__destroy" },
  ],
  delegateBotId: string | null = null
) => {
  await store.saveSession({
    id: "child-1",
    kind: "subagent",
    metadata: { subagentType: "general" },
    parentSessionId: "parent-1",
    parentToolCallId: CALL,
    subagentName: "AGENT-1",
    title: "guarded child",
    ...(delegateBotId === null ? {} : { delegateBotId }),
  });
  const row = store.sessions.get("child-1")!;
  row.status = "wait_review";
  store.turns.set("child-1", [heldTurn(approvals)]);

  return row;
};

describe("a Subagent that asks for approval", () => {
  test("parks in wait_review, sends no notice, and lists the call it waits on", async () => {
    const { store, subagents, supervisor } = fixture();
    const child = await parkedChild(store);

    // The parent asks its child a question; the child answers, then parks.
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");

    expect({
      activeStreamId: child.activeStreamId,
      notices: notices.written,
      runEnds: store.runEnds.length,
      status: child.status,
    }).toStrictEqual({
      activeStreamId: null,
      notices: [],
      runEnds: 1,
      status: "wait_review",
    });

    const items = await supervisor.listForSession("parent-1");
    expect({
      approvals: items[0]?.pendingApprovals,
      status: items[0]?.status,
    }).toStrictEqual({
      approvals: [
        {
          approvalId: APPROVAL,
          createdAt: 1,
          inputText: '{\n  "id": "record-1"\n}',
          stepId: "step-1",
          toolCallId: CALL,
          toolName: "svc__destroy",
          turnId: "turn-1",
        },
      ],
      status: "wait_review",
    });
  });

  test("an approval resumes the child with the answered turn and no claimed item", async () => {
    const { subagents, store, supervisor } = fixture();
    await parkedChild(store);
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");
    children.made.length = 0;

    const outcome = await supervisor.respondApproval("parent-1", "child-1", [
      { approvalId: APPROVAL, approved: true },
    ]);

    expect(outcome).toStrictEqual({ status: "resumed" });
    // The answer is on the row before the run starts.
    const branch = await store.getBranchTurns("child-1");
    const part = branch[0]?.content.content[0]?.content.find(
      (entry) => entry.type === "dynamic-tool"
    );
    expect(part).toMatchObject({
      approval: { approved: true, id: APPROVAL },
      state: "approval-responded",
    });
    // One run opened, and it claimed nothing: the answered Step runs first.
    expect(children.made).toHaveLength(1);
    expect(children.made[0]?.runs).toHaveLength(1);
    // The decision is on the child's timeline.
    expect(store.actions).toStrictEqual([
      expect.objectContaining({
        action: {
          decisions: [{ callId: CALL, decision: "approved" }],
          kind: "approve",
        },
        sessionId: "child-1",
        stepId: "step-1",
        turnId: "turn-1",
      }),
    ]);
  });

  test("a denial reaches the child as a refusal and still resumes it", async () => {
    const { subagents, store, supervisor } = fixture();
    await parkedChild(store);
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");
    children.made.length = 0;

    const outcome = await supervisor.respondApproval("parent-1", "child-1", [
      { approvalId: APPROVAL, approved: false, reason: "not this file" },
    ]);

    expect(outcome).toStrictEqual({ status: "resumed" });
    expect(children.made).toHaveLength(1);
    const branch = await store.getBranchTurns("child-1");
    const part = branch[0]?.content.content[0]?.content.find(
      (entry) => entry.type === "dynamic-tool"
    );
    expect(part).toMatchObject({
      approval: { approved: false, reason: "not this file" },
      state: "approval-responded",
    });
  });

  test("a partly answered Step stays parked until every call is answered", async () => {
    const { subagents, store, supervisor } = fixture();
    const approvals = [
      {
        approvalId: "approval-1",
        toolCallId: "call-a",
        toolName: "svc__destroy",
      },
      {
        approvalId: "approval-2",
        toolCallId: "call-b",
        toolName: "svc__destroy",
      },
    ];
    await parkedChild(store, approvals);
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on both records.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");
    children.made.length = 0;

    const held = await supervisor.respondApproval("parent-1", "child-1", [
      { approvalId: "approval-1", approved: true },
    ]);

    expect({
      held,
      actions: store.actions,
    }).toStrictEqual({
      held: { status: "held", awaitingToolApprovals: 1 },
      // The supervisor records an action for every answer, including a partial one.
      actions: [
        expect.objectContaining({
          action: {
            decisions: [{ callId: "call-a", decision: "approved" }],
            kind: "approve",
          },
        }),
      ],
    });
    expect(children.made).toStrictEqual([]);
    // The answered item leaves the list; the open one stays.
    const items = await supervisor.listForSession("parent-1");
    expect(
      items[0]?.pendingApprovals?.map((entry) => entry.approvalId)
    ).toStrictEqual(["approval-2"]);

    const resumed = await supervisor.respondApproval("parent-1", "child-1", [
      { approvalId: "approval-2", approved: false },
    ]);

    expect(resumed).toStrictEqual({ status: "resumed" });
    expect(children.made).toHaveLength(1);
  });

  test("releases the continuation host when writing the approval fails", async () => {
    const release = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const { subagents, store, supervisor } = fixture({
      releaseContinuation: release,
    });
    await parkedChild(store);
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");
    children.made.length = 0;
    store.updateTurn = () => Promise.reject(new Error("db busy"));

    await expect(
      supervisor.respondApproval("parent-1", "child-1", [
        { approvalId: APPROVAL, approved: true },
      ])
    ).rejects.toThrow("db busy");

    expect(release).toHaveBeenCalledOnce();
    expect(store.actions).toStrictEqual([]);
  });

  test("refuses an answer while the child already runs", async () => {
    const { subagents, store, supervisor } = fixture();
    await parkedChild(store);
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });

    await expect(
      supervisor.respondApproval("parent-1", "child-1", [
        { approvalId: APPROVAL, approved: true },
      ])
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });

    await children.made[0]!.finish("done");
  });

  test("refuses a child of another parent session", async () => {
    const { store, supervisor } = fixture();
    await parkedChild(store);

    await expect(
      supervisor.respondApproval("parent-2", "child-1", [
        { approvalId: APPROVAL, approved: true },
      ])
    ).rejects.toMatchObject({ name: "SubagentNotFoundError" });
  });

  test("the run behind an answer claims no queued message", async () => {
    const { subagents, store, supervisor } = fixture();
    await parkedChild(store);
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");
    await subagents.handoff({
      dedupeKey: "call-next",
      name: "AGENT-1",
      text: "Also check the header.",
    });
    children.made.length = 0;

    await supervisor.respondApproval("parent-1", "child-1", [
      { approvalId: APPROVAL, approved: true },
    ]);

    // The answered Step runs alone; the waiting sentence is read by the run that
    // settlement opens after this one.
    expect(children.made[0]?.runs[0]).toStrictEqual({
      turns: expect.any(Array),
    });
    expect(children.made[0]?.runs[0]?.claims).toBeUndefined();
    expect(store.items).toHaveLength(1);
  });

  test("settlement reads the queued message once the answered run is done", async () => {
    const { subagents, store, supervisor } = fixture();
    await parkedChild(store);
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");
    await subagents.handoff({
      dedupeKey: "call-next",
      name: "AGENT-1",
      text: "Also check the header.",
    });
    children.made.length = 0;

    await supervisor.respondApproval("parent-1", "child-1", [
      { approvalId: APPROVAL, approved: true },
    ]);
    await children.made[0]!.finish("done");

    // A second run reads the sentence that waited for the first one to end.
    expect(children.made).toHaveLength(2);
    expect(children.made[1]?.runs[0]?.claims).toStrictEqual([
      expect.objectContaining({ inboxId: expect.any(String) }),
    ]);
    expect(store.items).toStrictEqual([]);
  });

  test("queues a message from the parent instead of opening a conflicting run", async () => {
    const { subagents, store } = fixture();
    await parkedChild(store);
    await subagents.create({
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");
    children.made.length = 0;

    const handoff = await subagents.handoff({
      dedupeKey: "call-next",
      name: "AGENT-1",
      text: "After the answer, also check the header.",
    });

    expect(handoff).toBe("queued");
    expect(children.made).toStrictEqual([]);
    expect(store.items).toHaveLength(1);
  });

  test("does not time out while the child waits for an answer", async () => {
    vi.useFakeTimers();
    try {
      const { subagents, store } = fixture({ timeoutMs: 60_000 });
      await parkedChild(store);
      await subagents.create({
        definition,
        description: "guarded child",
        prompt: "Act on the record.",
        toolCallId: CALL,
      });

      const child = children.made[0]!;
      const abort = vi.spyOn(child, "abort");

      // The run ends on a question, so its clock stops with it.
      await child.finish("wait_review");
      expect(store.sessions.get("child-1")?.status).toBe("wait_review");

      // The wait is longer than the whole run limit: a parked child is not late.
      await vi.advanceTimersByTimeAsync(120_000);

      expect(abort).not.toHaveBeenCalled();
      expect(store.sessions.get("child-1")?.status).toBe("wait_review");
    } finally {
      vi.useRealTimers();
    }
  });

  test("parks and resumes a Delegated Bot, and gives each run its own id", async () => {
    const { store, subagents, supervisor } = fixture({
      botLabel: () => ({ avatarPath: null, name: "Reviewer" }),
    });
    await store.saveSession({ id: "parent-1", title: "parent" });
    // The payload the parent session last ran with is what a resumed run reads.
    store.sessions.get("parent-1")!.lastPayload = { model: testModel() };
    const row = await parkedChild(store, undefined, "bot-reviewer");

    // The parent starts the child as a Delegated Bot; it parks on the question.
    await subagents.create({
      botId: "bot-reviewer",
      definition,
      description: "guarded child",
      prompt: "Act on the record.",
      toolCallId: CALL,
    });
    await children.made[0]!.finish("wait_review");
    expect(row.status).toBe("wait_review");

    const outcome = await supervisor.respondApproval("parent-1", "child-1", [
      { approvalId: APPROVAL, approved: true },
    ]);

    // Two runs, two ids, and neither is the session id: a reader can tell their
    // starts and ends apart across the pause.
    const runIds = store.runStarts.map((entry) => entry.runId);
    expect({
      distinct: new Set(runIds).size,
      outcome,
      status: row.status,
    }).toStrictEqual({
      distinct: 2,
      outcome: { status: "resumed" },
      status: "running",
    });
    expect(runIds).not.toContain("child-1");
  });

  test("refuses a Delegated Bot whose Bot was deleted, and writes nothing", async () => {
    const { store, supervisor } = fixture({ botLabel: () => null });
    await store.saveSession({ id: "parent-1", title: "parent" });
    store.sessions.get("parent-1")!.lastPayload = { model: testModel() };
    await parkedChild(store, undefined, "bot-gone");

    await expect(
      supervisor.respondApproval("parent-1", "child-1", [
        { approvalId: APPROVAL, approved: true },
      ])
    ).rejects.toMatchObject({ name: "SubagentUnavailableError" });

    // The question must stay answerable: no answer on the row, no action, and
    // the child still waits.
    const branch = await store.getBranchTurns("child-1");
    const part = branch[0]?.content.content[0]?.content.find(
      (entry) => entry.type === "dynamic-tool"
    );
    expect({
      actions: store.actions,
      state: (part as { state?: string } | undefined)?.state,
      status: store.sessions.get("child-1")?.status,
    }).toStrictEqual({
      actions: [],
      state: "approval-requested",
      status: "wait_review",
    });
  });

  test("reads only the newest Turns to list a child with a long history", async () => {
    const { store, supervisor } = fixture();
    await parkedChild(store);
    // Thirty answered Turns before the parked head. The snapshot asks about the
    // head, so it must not read them.
    const [head] = store.turns.get("child-1")!;
    store.turns.set("child-1", [
      ...Array.from({ length: 30 }, (_, index) => ({
        ...structuredClone(head!),
        id: `old-${index}`,
        status: "done" as const,
      })),
      head!,
    ]);
    store.branchReads.length = 0;

    const items = await supervisor.listForSession("parent-1");

    expect(
      items[0]?.pendingApprovals?.map((item) => item.approvalId)
    ).toStrictEqual([APPROVAL]);

    const windows = store.branchReads.map((read) => read.options?.tailTurns);
    expect(windows).toStrictEqual([4]);
  });

  test("the parent model's stop cancels a parked child, with a notice", async () => {
    const { store, subagents } = fixture();
    const child = await parkedChild(store);

    const result = await subagents.stop({ name: "AGENT-1" });

    expect({ result, status: child.status }).toStrictEqual({
      result: { dropped: 0, stopped: true },
      status: "canceled",
    });
    // The parent asked, so it hears the answer.
    expect(notices.written).toHaveLength(1);
    expect(notices.written[0]).toContain("settled: canceled");
  });

  test("boot continues a parked child whose answer a prior process left unrun", async () => {
    const { store, supervisor } = fixture();
    await parkedChild(store);
    // The answer is on the row, and no run ever took it up.
    const turn = store.turns.get("child-1")![0]!;
    const part = turn.content[0]?.content.find(
      (entry) => entry.type === "dynamic-tool"
    );
    Object.assign(part!, {
      approval: { approved: true, approvedAt: 2, createdAt: 1, id: APPROVAL },
      state: "approval-responded",
    });
    children.made.length = 0;
    store.branchReads.length = 0;

    await supervisor.resumeAnsweredChild("child-1");

    expect(children.made).toHaveLength(1);
    expect(children.made[0]?.runs).toHaveLength(1);
    // The check and the run share one read: a boot that finds an answer does
    // not pull the same child twice.
    expect(store.branchReads.map((read) => read.sessionId)).toStrictEqual([
      "child-1",
    ]);
  });

  test("boot leaves an unanswered parked child alone", async () => {
    const { store, supervisor } = fixture();
    const child = await parkedChild(store);
    children.made.length = 0;

    await supervisor.resumeAnsweredChild("child-1");

    expect(children.made).toStrictEqual([]);
    expect(child.status).toBe("wait_review");
  });

  test("a recovered row that waits on a person writes no crash notice", async () => {
    const { store, supervisor } = fixture();
    const child = await parkedChild(store);
    store.sessions.set("parent-1", {
      ...child,
      id: "parent-1",
      kind: "main",
      lastPayload: { model: testModel() },
      parentSessionId: null,
      status: "idle",
      subagentName: null,
    });

    await supervisor.reportRecovered([{ sessionId: "child-1" }]);

    expect(notices.written).toStrictEqual([]);
  });

  test("a person's stop cancels a parked child and closes its held turn", async () => {
    const { store, supervisor } = fixture();
    const child = await parkedChild(store);
    store.items.push({
      content: {
        id: "queued",
        type: "user",
        createdAt: 1,
        status: "done",
        content: [],
      } as never,
      createdAt: 1,
      dedupeKey: "queued",
      deliverAt: "run-boundary",
      id: "queued-item",
      kind: "user-message",
      payload: { model: testModel() },
      seq: 99,
      sessionId: "child-1",
    });

    const result = await supervisor.stopOneByUser("parent-1", "child-1");

    expect(result.stopped).toBeTruthy();
    const branch = await store.getBranchTurns("child-1");
    expect(child.status).toBe("canceled");
    expect(branch[0]?.content.status).toBe("aborted");
    expect(store.items).toStrictEqual([]);
    // A user stop is silent: the parent's next turn does not open on it.
    expect(notices.written).toStrictEqual([]);
  });

  test("stopping the parent cancels a parked child quietly", async () => {
    const { store, supervisor } = fixture();
    const child = await parkedChild(store);

    await supervisor.stopChildren("parent-1");

    expect(child.status).toBe("canceled");
    expect(notices.written).toStrictEqual([]);
  });
});
