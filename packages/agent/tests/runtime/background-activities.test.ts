import type {
  AgentUserTurn,
  InboxItem,
  InboxPayload,
  JobOutputStreamEvent,
  SessionStreamEvent,
} from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import { afterEach, describe, expect, test, vi } from "vitest";

import type * as AgentFactoryModule from "../../src/agent-factory";
import type {
  SessionAgentOptions,
  SessionHostConfig,
} from "../../src/agent-factory";
import type { Agent } from "../../src/agents";
import type { Subagents } from "../../src/extensions/capabilities";
import { JobRegistry } from "../../src/jobs/registry";
import type { JobHandle, JobOutcome } from "../../src/jobs/types";
import type { AgentRunnerStore } from "../../src/runtime";
import { createAgentRunner } from "../../src/runtime";
import type {
  SessionEndStatus,
  SessionRecord,
  TurnRecord,
} from "../../src/storage";
import type * as SubagentCreateModule from "../../src/subagent/create";
import { getSubagentDefinition } from "../../src/subagent/definitions";
import type { FiredTimer, Timer, TimerStore } from "../../src/timers/types";
import type { AgentToolSet } from "../../src/types";
import { testResolveModel } from "../helpers/model-target";
import { testSandbox } from "../helpers/sandbox";

const factoryHook = vi.hoisted(() => ({
  create: undefined as
    | ((options: SessionAgentOptions) => Promise<Agent>)
    | undefined,
  buildSubagent: undefined as
    | ((options: { sessionId: string; definition: unknown }) => Agent)
    | undefined,
}));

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

vi.mock(import("../../src/subagent/create.js"), async (importOriginal) => {
  const actual = await importOriginal<typeof SubagentCreateModule>();
  return {
    ...actual,
    buildSubagent: (
      host: SubagentCreateModule.SubagentHost,
      options: {
        definition: Parameters<typeof actual.buildSubagent>[1]["definition"];
        sessionId: string;
        turns: Parameters<typeof actual.buildSubagent>[1]["turns"];
        store: Parameters<typeof actual.buildSubagent>[1]["store"];
        isCurrentRun?: Parameters<
          typeof actual.buildSubagent
        >[1]["isCurrentRun"];
      }
    ) =>
      factoryHook.buildSubagent
        ? factoryHook.buildSubagent(options)
        : actual.buildSubagent(host, options),
  };
});

const sessionRow = (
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
  createdAt: new Date(100),
  updatedAt: new Date(100),
  ...overrides,
});

const model: ModelRef = { providerId: "test", modelId: "test-model" };

class InMemoryRunnerStore {
  readonly sessions = new Map<string, SessionRecord>();
  readonly items: InboxItem[] = [];
  branchTurns: TurnRecord[] = [];

  constructor(initial: SessionRecord[] = []) {
    for (const row of initial) {
      this.sessions.set(row.id, row);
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
    this.sessions.set(write.id, sessionRow(write.id, write));
    return Promise.resolve(true);
  }

  insertInboxItem(input: {
    sessionId: string;
    kind: InboxItem["kind"];
    dedupeKey: string;
    deliverAt: InboxItem["deliverAt"];
    content: InboxItem["content"];
    payload: InboxPayload;
  }) {
    const existing = this.items.find(
      (item) =>
        item.sessionId === input.sessionId && item.dedupeKey === input.dedupeKey
    );
    if (existing) {
      return Promise.resolve(existing);
    }
    const created: InboxItem = {
      seq: this.items.length,
      id: `inbox-${this.items.length}`,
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
    const list = this.items.filter((item) => item.sessionId === sessionId);
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      if (this.items[i]?.sessionId === sessionId) {
        this.items.splice(i, 1);
      }
    }
    return Promise.resolve(list);
  }

  deleteInboxItems(sessionId: string, ids?: readonly string[]) {
    const before = this.items.length;
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const item = this.items[i];
      if (!item || item.sessionId !== sessionId) {
        continue;
      }
      if (ids === undefined || ids.includes(item.id)) {
        this.items.splice(i, 1);
      }
    }
    return Promise.resolve(before - this.items.length);
  }

  listPendingInboxSessionIds() {
    return Promise.resolve([
      ...new Set(this.items.map((item) => item.sessionId)),
    ]);
  }

  listInterruptedSessions() {
    return Promise.resolve([]);
  }

  listSessionsHoldingAnAnswer() {
    return Promise.resolve([]);
  }

  getBranchTurns() {
    return Promise.resolve(this.branchTurns);
  }

  setActiveStream(sessionId: string, streamId: string) {
    const row = this.sessions.get(sessionId);
    if (row) {
      row.activeStreamId = streamId;
      row.status = "running";
    }
    return Promise.resolve(1);
  }

  clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus
  ) {
    const row = this.sessions.get(sessionId);
    if (row && row.activeStreamId === streamId) {
      row.activeStreamId = null;
      row.status = status;
      row.updatedAt = new Date(Date.now());
    }
    return Promise.resolve(1);
  }

  listChildSessions(parentSessionId: string) {
    return Promise.resolve(
      [...this.sessions.values()].filter(
        (row) => row.parentSessionId === parentSessionId
      )
    );
  }

  findSessionByParentToolCall(input: {
    parentSessionId: string;
    toolCallId: string;
  }) {
    return Promise.resolve(
      [...this.sessions.values()].find(
        (row) =>
          row.parentSessionId === input.parentSessionId &&
          row.parentToolCallId === input.toolCallId
      ) ?? null
    );
  }

  findSessionBySubagentName(input: { parentSessionId: string; name: string }) {
    return Promise.resolve(
      [...this.sessions.values()].find(
        (row) =>
          row.parentSessionId === input.parentSessionId &&
          row.subagentName === input.name
      ) ?? null
    );
  }

  setLastPayload() {
    return Promise.resolve(1);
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

  listOpenRuns() {
    return Promise.resolve([]);
  }

  appendRecovery() {
    return Promise.resolve();
  }

  listTurnSummaries() {
    return Promise.resolve([]);
  }
}

class InMemoryTimerStore implements TimerStore {
  readonly rows = new Map<string, Timer>();
  #seq = 0;

  insertTimer(input: Parameters<TimerStore["insertTimer"]>[0]): Promise<Timer> {
    this.#seq += 1;
    const timer: Timer = {
      id: `timer-${this.#seq}`,
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      note: input.note,
      dueAt: input.dueAt,
      recurrence: input.recurrence,
      payload: input.payload,
      createdAt: 100 + this.#seq,
    };
    this.rows.set(timer.id, timer);
    return Promise.resolve(timer);
  }

  listTimers(sessionId: string): Promise<Timer[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => row.sessionId === sessionId)
        .toSorted((a, b) => a.dueAt - b.dueAt)
    );
  }

  cancelTimer(sessionId: string, id: string): Promise<boolean> {
    const existing = this.rows.get(id);
    if (!existing || existing.sessionId !== sessionId) {
      return Promise.resolve(false);
    }
    this.rows.delete(id);
    return Promise.resolve(true);
  }

  fireDueTimers(): Promise<FiredTimer[]> {
    return Promise.resolve([]);
  }

  timerCounts() {
    return Promise.resolve({ pending: this.rows.size, pendingSchedules: 0 });
  }
}

const hostConfig = (sessionId = "s1"): SessionHostConfig => ({
  resolveModel: testResolveModel,
  projectDirs: ["/tmp"],
  sessionDir: `/tmp/sessions/${sessionId}`,
  sandbox: testSandbox("/tmp", `/tmp/sessions/${sessionId}`),
});

const collectActivityEvents = (
  stream: ReadableStream<SessionStreamEvent<AgentToolSet>>
) => {
  const events: SessionStreamEvent<AgentToolSet>[] = [];
  const reader = stream.getReader();
  const loop = (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      events.push(value);
    }
  })();

  return {
    events,
    stop: async () => {
      await reader.cancel();
      await loop.catch(() => {});
    },
  };
};

type ActivityEvent = Extract<
  SessionStreamEvent<AgentToolSet>,
  { type: "activity" }
>;

const activityEvents = (
  events: readonly SessionStreamEvent<AgentToolSet>[]
): ActivityEvent[] =>
  events.filter((event): event is ActivityEvent => event.type === "activity");

const readAllJobOutput = async (
  stream: ReadableStream<JobOutputStreamEvent>
): Promise<JobOutputStreamEvent[]> => {
  const reader = stream.getReader();
  const events: JobOutputStreamEvent[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    events.push(value);
  }
  return events;
};

describe("AgentRunner background activities", () => {
  afterEach(() => {
    factoryHook.create = undefined;
    factoryHook.buildSubagent = undefined;
  });

  test("listBackgroundActivities sorts active-first, filters deleted/foreign items, and isolates forks", async () => {
    const store = new InMemoryRunnerStore([
      sessionRow("s1", { lastPayload: { model } }),
      sessionRow("s1-fork", {
        forkedFromSessionId: "s1",
        activeHeadId: "turn-1",
      }),
      sessionRow("sub-done-old", {
        kind: "subagent",
        parentSessionId: "s1",
        subagentName: "AGENT-1",
        status: "done",
        updatedAt: new Date(100),
      }),
      sessionRow("sub-run", {
        kind: "subagent",
        parentSessionId: "s1",
        subagentName: "AGENT-2",
        status: "wait_review",
        updatedAt: new Date(50),
      }),
      sessionRow("sub-done-new", {
        kind: "subagent",
        parentSessionId: "s1",
        subagentName: "AGENT-3",
        status: "done",
        updatedAt: new Date(200),
      }),
      sessionRow("sub-deleted", {
        kind: "subagent",
        parentSessionId: "s1",
        subagentName: "AGENT-4",
        status: "done",
        deletedAt: new Date(300),
      }),
    ]);

    const jobs = new JobRegistry();
    const timers = new InMemoryTimerStore();
    await timers.insertTimer({
      sessionId: "s1",
      toolCallId: "tc-later",
      note: "later",
      dueAt: 5000,
      recurrence: { type: "interval", everySeconds: 300 },
      payload: { model },
    });
    await timers.insertTimer({
      sessionId: "s1",
      toolCallId: "tc-soon",
      note: "soon",
      dueAt: 2000,
      recurrence: null,
      payload: { model },
    });

    const jobDone = jobs.start({
      kind: "bash",
      label: "done job",
      owner: "s1",
      run: () => ({
        cancel: () => {},
        done: Promise.resolve({ status: "completed" }),
      }),
    });
    let resolveRunning!: (outcome: JobOutcome) => void;
    const jobRunning = jobs.start({
      kind: "bash",
      label: "running job",
      owner: "s1",
      run: () => ({
        cancel: () => resolveRunning({ status: "killed" }),
        done: new Promise<JobOutcome>((resolve) => {
          resolveRunning = resolve;
        }),
      }),
    });
    jobs.start({
      kind: "bash",
      label: "unowned job",
      run: () => ({
        cancel: () => {},
        done: Promise.resolve({ status: "completed" }),
      }),
    });

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
      jobs,
      timers,
    });

    try {
      await vi.waitFor(() =>
        expect(jobs.get(jobDone, "s1").status).toBe("completed")
      );

      const s1Activities = await runner.listBackgroundActivities("s1");
      expect(
        s1Activities.subagents.map((item) => item.sessionId)
      ).toStrictEqual(["sub-run", "sub-done-new", "sub-done-old"]);
      expect(s1Activities.jobs.map((item) => item.id)).toStrictEqual([
        jobRunning,
        jobDone,
      ]);
      expect(
        s1Activities.timers.map((item) => ({ id: item.id, kind: item.kind }))
      ).toStrictEqual([
        { id: "timer-2", kind: "follow-up" },
        { id: "timer-1", kind: "schedule" },
      ]);

      const forkActivities = await runner.listBackgroundActivities("s1-fork");
      expect(forkActivities).toStrictEqual({
        subagents: [],
        jobs: [],
        timers: [],
      });
    } finally {
      await jobs.dispose();
      await runner.shutdown();
    }
  });

  test("stopSubagent stops a running child silently and broadcasts subagent upsert", async () => {
    const store = new InMemoryRunnerStore([
      sessionRow("s1", { lastPayload: { model } }),
    ]);
    let childGate!: () => void;
    let subagentsCap!: Subagents;
    let finishParent!: () => void;
    let closeChildStream!: () => void;

    factoryHook.buildSubagent = (options) =>
      ({
        sessionId: options.sessionId,
        streamKind: "turn",
        session: { turns: [] },
        context: { model },
        abort: () => {
          closeChildStream();
          childGate();
        },
        dispose: () => Promise.resolve(),
        stream: ({
          onFinish,
        }: {
          onFinish: (status: SessionEndStatus) => Promise<void>;
        }) => {
          void new Promise<void>((resolve) => {
            childGate = resolve;
          }).then(() => onFinish("canceled"));
          return Promise.resolve(
            new ReadableStream({
              start(controller) {
                closeChildStream = () => controller.close();
              },
            })
          );
        },
      }) as unknown as Agent;

    factoryHook.create = (options) => {
      if (options.subagentFactory === undefined) {
        throw new Error("expected subagentFactory");
      }
      subagentsCap = options.subagentFactory({
        sessionId: "s1",
        context: {
          botId: "default",
          projectId: "p1",
          model,
          instructionsSections: [],
        },
        approvalPolicy: "edit",
        tools: {},
        toolExposure: new Map(),
        toolRoute: undefined,
        resolveModel: testResolveModel,
        extensions: { capability: () => {} },
      } as unknown as Agent);
      return Promise.resolve({
        sessionId: "s1",
        streamKind: "turn",
        context: {
          botId: "default",
          projectId: "p1",
          model,
          instructionsSections: [],
        },
        approvalPolicy: "edit",
        tools: {},
        toolExposure: new Map(),
        toolRoute: undefined,
        resolveModel: testResolveModel,
        extensions: { capability: () => {} },
        abort: () => finishParent(),
        dispose: () => Promise.resolve(),
        stream: ({
          onFinish,
        }: {
          onFinish: (status: SessionEndStatus) => Promise<void>;
        }) => {
          finishParent = () => {
            void onFinish("done");
          };
          return Promise.resolve(
            new ReadableStream({
              start(controller) {
                controller.close();
              },
            })
          );
        },
      } as unknown as Agent);
    };

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
    });

    const collector = collectActivityEvents(runner.subscribe("s1"));
    try {
      await runner.enqueue({
        sessionId: "s1",
        turn: {
          id: "u1",
          type: "user",
          createdAt: 1,
          status: "done",
          content: [],
        } as unknown as AgentUserTurn,
        model,
      });
      await vi.waitFor(() => expect(subagentsCap).toBeDefined());

      const created = await subagentsCap.create({
        toolCallId: "tc-sub-1",
        description: "wait child",
        prompt: "run forever",
        definition: getSubagentDefinition("general")!,
      });
      finishParent();

      const stopResult = await runner.stopSubagent("s1", created.sessionId);
      expect(stopResult).toStrictEqual({ stopped: true });
      expect(store.items).toStrictEqual([]);

      await vi.waitFor(() =>
        expect(
          collector.events.some(
            (event) =>
              event.type === "activity" &&
              event.activity.kind === "subagent" &&
              event.activity.action === "upsert" &&
              event.activity.item.status === "canceled"
          )
        ).toBeTruthy()
      );
    } finally {
      await collector.stop();
      await runner.shutdown();
    }
  });

  test("killJob broadcasts its status and keeps raw output off the session stream", async () => {
    const store = new InMemoryRunnerStore([
      sessionRow("s1", { lastPayload: { model } }),
    ]);
    const jobs = new JobRegistry();
    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
      jobs,
    });
    const collector = collectActivityEvents(runner.subscribe("s1"));

    try {
      let handle!: JobHandle;
      let finishJob!: (outcome: JobOutcome) => void;
      const jobId = jobs.start({
        kind: "bash",
        label: "long cmd",
        owner: "s1",
        run: (h) => {
          handle = h;
          return {
            cancel: (reason) => finishJob({ status: "killed", detail: reason }),
            done: new Promise<JobOutcome>((resolve) => {
              finishJob = resolve;
            }),
          };
        },
      });
      handle.append("hello world\n", { channel: "stdout" });

      const killed = runner.killJob("s1", jobId);
      expect(killed).toStrictEqual({ outcome: "requested" });

      await vi.waitFor(() =>
        expect(
          collector.events.some(
            (event) =>
              event.type === "activity" &&
              event.activity.kind === "job" &&
              event.activity.action === "upsert" &&
              event.activity.item.status === "killed" &&
              event.activity.item.detail?.includes("stopped by user") === true
          )
        ).toBeTruthy()
      );
      const jobEvents = (): ActivityEvent[] =>
        activityEvents(collector.events).filter(
          (event) => event.activity.kind === "job"
        );

      await vi.waitFor(() => expect(jobEvents()).toHaveLength(3));
      expect(jobEvents().map(({ activity }) => activity)).toStrictEqual([
        {
          kind: "job",
          action: "upsert",
          item: expect.objectContaining({ status: "running" }),
        },
        {
          kind: "job",
          action: "upsert",
          item: expect.objectContaining({ status: "stopping" }),
        },
        {
          kind: "job",
          action: "upsert",
          item: expect.objectContaining({ status: "killed" }),
        },
      ]);
      expect(
        collector.events.some((event) =>
          JSON.stringify(event).includes("hello world")
        )
      ).toBeFalsy();
    } finally {
      await collector.stop();
      await jobs.dispose();
      await runner.shutdown();
    }
  });

  test("streamJobOutput streams initial and live chunks from fromByte plus done result without moving model cursor", async () => {
    const store = new InMemoryRunnerStore([sessionRow("s1")]);
    const jobs = new JobRegistry();
    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
      jobs,
    });

    try {
      let handle!: JobHandle;
      let finishJob!: (outcome: JobOutcome) => void;
      const jobId = jobs.start({
        kind: "bash",
        label: "stream cmd",
        owner: "s1",
        run: (h) => {
          handle = h;
          return {
            cancel: () => finishJob({ status: "killed" }),
            done: new Promise<JobOutcome>((resolve) => {
              finishJob = resolve;
            }),
          };
        },
      });
      handle.append("line-1\n", { channel: "stdout" });

      const streamPromise = readAllJobOutput(
        runner.streamJobOutput("s1", jobId, 7)
      );
      handle.updateProgress("step 2");
      handle.append("err-2\n", { channel: "stderr" });
      handle.append("note\n", { channel: "log" });
      finishJob({ status: "completed", result: "structured result" });

      const frames = await streamPromise;
      expect(frames.some((frame) => frame.type === "status")).toBeTruthy();
      expect(
        frames
          .filter((frame) => frame.type === "chunks")
          .flatMap((frame) => frame.chunks.map((chunk) => chunk.text))
      ).toStrictEqual(["err-2\n", "note\n"]);
      expect(frames.at(-1)).toMatchObject({
        type: "done",
        result: "structured result",
        job: { status: "completed" },
      });

      const modelRead = jobs.read(jobId, "s1");
      expect(modelRead.chunks.map((chunk) => chunk.text)).toStrictEqual([
        "line-1\n",
        "err-2\n",
        "note\n",
      ]);
      expect(modelRead.result).toBe("structured result");
    } finally {
      await jobs.dispose();
      await runner.shutdown();
    }
  });

  test("streamJobOutput closes an already-settled job with its retained chunks and result", async () => {
    const store = new InMemoryRunnerStore([sessionRow("s1")]);
    const jobs = new JobRegistry();
    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
      jobs,
    });

    try {
      const jobId = jobs.start({
        kind: "bash",
        label: "finished before anyone watched",
        owner: "s1",
        run: (handle) => {
          handle.append("already done\n", { channel: "stdout" });
          return {
            cancel: () => {},
            done: Promise.resolve({ status: "completed", result: "finished" }),
          };
        },
      });
      await vi.waitFor(() =>
        expect(jobs.get(jobId, "s1").status).toBe("completed")
      );

      const frames = await readAllJobOutput(
        runner.streamJobOutput("s1", jobId)
      );
      expect(
        frames
          .filter((frame) => frame.type === "chunks")
          .flatMap((frame) => frame.chunks.map((chunk) => chunk.text))
      ).toStrictEqual(["already done\n"]);
      expect(frames.at(-1)).toMatchObject({
        type: "done",
        result: "finished",
        job: { id: jobId, status: "completed" },
      });

      expect(jobs.read(jobId, "s1").result).toBe("finished");
    } finally {
      await jobs.dispose();
      await runner.shutdown();
    }
  });

  test("canceling a job output reader stops pulling output from the registry", async () => {
    const store = new InMemoryRunnerStore([sessionRow("s1")]);
    const jobs = new JobRegistry();
    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
      jobs,
    });
    const readAtSpy = vi.spyOn(jobs, "readAt");

    try {
      let handle!: JobHandle;
      let finishJob!: (outcome: JobOutcome) => void;
      const jobId = jobs.start({
        kind: "bash",
        label: "reader leaves",
        owner: "s1",
        run: (h) => {
          handle = h;
          return {
            cancel: () => finishJob({ status: "killed" }),
            done: new Promise<JobOutcome>((resolve) => {
              finishJob = resolve;
            }),
          };
        },
      });
      handle.append("one\n", { channel: "stdout" });

      const reader = runner.streamJobOutput("s1", jobId).getReader();
      await reader.read();
      expect(readAtSpy).toHaveBeenCalledWith(jobId, 0, "s1");

      await reader.cancel();
      readAtSpy.mockClear();

      handle.append("two\n", { channel: "stdout" });
      expect(readAtSpy).not.toHaveBeenCalled();

      finishJob({ status: "killed" });
    } finally {
      readAtSpy.mockRestore();
      await jobs.dispose();
      await runner.shutdown();
    }
  });

  test("streamJobOutput does not rewind offset when fromByte exceeds current total and rejects unowned jobs", async () => {
    const store = new InMemoryRunnerStore([sessionRow("s1")]);
    const jobs = new JobRegistry();
    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
      jobs,
    });

    try {
      const unownedId = jobs.start({
        kind: "bash",
        label: "unowned cmd",
        run: () => ({
          cancel: () => {},
          done: Promise.resolve({ status: "completed" }),
        }),
      });
      expect(() => runner.killJob("s1", unownedId)).toThrow(/No job/);
      expect(() => runner.streamJobOutput("s1", unownedId)).toThrow(/No job/);

      let handle!: JobHandle;
      let finishJob!: (outcome: JobOutcome) => void;
      const ownedId = jobs.start({
        kind: "bash",
        label: "ahead offset cmd",
        owner: "s1",
        run: (h) => {
          handle = h;
          return {
            cancel: () => finishJob({ status: "killed" }),
            done: new Promise<JobOutcome>((resolve) => {
              finishJob = resolve;
            }),
          };
        },
      });
      handle.append("abc", { channel: "stdout" });

      const streamPromise = readAllJobOutput(
        runner.streamJobOutput("s1", ownedId, 5)
      );
      handle.append("de", { channel: "stdout" });
      handle.append("fg", { channel: "stdout" });
      finishJob({ status: "completed" });

      const frames = await streamPromise;
      const texts = frames
        .filter((frame) => frame.type === "chunks")
        .flatMap((frame) => frame.chunks.map((chunk) => chunk.text));
      expect(texts).toStrictEqual(["fg"]);
      expect(frames.at(-1)).toMatchObject({ type: "done" });
    } finally {
      await jobs.dispose();
      await runner.shutdown();
    }
  });

  test("timer insert, fire, and cancel broadcast activity updates silently on cancel", async () => {
    const store = new InMemoryRunnerStore([
      sessionRow("s1", { lastPayload: { model } }),
    ]);
    const timers = new InMemoryTimerStore();
    let capturedTimers: TimerStore | undefined;

    factoryHook.create = (options) => {
      capturedTimers = options.timers;
      return Promise.resolve({
        sessionId: options.sessionId,
        abort: () => {},
        dispose: () => Promise.resolve(),
        stream: ({
          onFinish,
        }: {
          onFinish: (status: SessionEndStatus) => Promise<void>;
        }) => {
          queueMicrotask(() => {
            void onFinish("done");
          });
          return Promise.resolve(
            new ReadableStream({
              start(controller) {
                controller.close();
              },
            })
          );
        },
      } as unknown as Agent);
    };

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
      timers,
    });
    const collector = collectActivityEvents(runner.subscribe("s1"));

    try {
      await runner.enqueue({
        sessionId: "s1",
        turn: {
          id: "u1",
          type: "user",
          createdAt: 1,
          status: "done",
          content: [],
        } as unknown as AgentUserTurn,
        model,
      });
      await vi.waitFor(() => expect(capturedTimers).toBeDefined());

      const created = await capturedTimers!.insertTimer({
        sessionId: "s1",
        toolCallId: "tc-1",
        note: "wake me",
        dueAt: 1000,
        recurrence: null,
        payload: { model },
      });

      runner.notifyTimersFired([
        {
          ...created,
          firedAt: 1000,
          nextDueAt: 2000,
          recurrence: { type: "interval", everySeconds: 300 },
        },
      ]);

      const canceled = await runner.cancelTimer("s1", created.id);
      expect(canceled).toStrictEqual({ canceled: true });
      expect(store.items).toStrictEqual([]);

      await vi.waitFor(() => {
        const timerActions = collector.events
          .filter(
            (event) =>
              event.type === "activity" && event.activity.kind === "timer"
          )
          .map((event) =>
            event.type === "activity" ? event.activity.action : undefined
          );
        expect(timerActions).toStrictEqual(["upsert", "upsert", "removed"]);
      });
    } finally {
      await collector.stop();
      await runner.shutdown();
    }
  });

  test("a fired follow-up timer is broadcast as removed, not as an updated item", async () => {
    const store = new InMemoryRunnerStore([sessionRow("s1")]);
    const timers = new InMemoryTimerStore();
    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: (input) => hostConfig(input.sessionId),
      timers,
    });
    const collector = collectActivityEvents(runner.subscribe("s1"));

    try {
      // Insert through the raw store so the only timer activity comes from the fire.
      const created = await timers.insertTimer({
        sessionId: "s1",
        toolCallId: "tc-once",
        note: "follow up",
        dueAt: 1000,
        recurrence: null,
        payload: { model },
      });

      const fired: FiredTimer = { ...created, firedAt: 1000, nextDueAt: null };
      runner.notifyTimersFired([fired]);

      await vi.waitFor(() =>
        expect(
          activityEvents(collector.events).filter(
            (event) => event.activity.kind === "timer"
          )
        ).toStrictEqual([
          {
            type: "activity",
            seq: expect.any(Number),
            activity: { kind: "timer", action: "removed", id: created.id },
          },
        ])
      );
    } finally {
      await collector.stop();
      await runner.shutdown();
    }
  });
});
