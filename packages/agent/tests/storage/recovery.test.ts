import type { AgentTurn } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import type { SessionEndStatus } from "../../src/storage/index.js";
import {
  INTERRUPTED_TURN_ERROR,
  recoverInterruptedRuns,
} from "../../src/storage/recovery.js";
import type { RecoveryStore } from "../../src/storage/recovery.js";
import type { TurnRecord } from "../../src/storage/turn-record.js";
import type { OpenRun, SessionRecord } from "../../src/storage/types.js";
import type { AgentToolSet } from "../../src/types.js";
import {
  assistantStep,
  assistantTurn,
  compactionTurn,
  userTurn,
} from "../compaction/fixtures.js";

const session = (overrides: Partial<SessionRecord> = {}): SessionRecord => ({
  id: "session-1",
  title: "test",
  metadata: {},
  botId: "default",
  delegateBotId: null,
  projectId: null,
  kind: "main",
  activeHeadId: "a1",
  activeStreamId: "stream-1",
  status: "running",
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

const record = (
  content: AgentTurn<AgentToolSet>,
  overrides: Partial<TurnRecord> = {}
): TurnRecord => ({
  id: content.id,
  sessionId: "session-1",
  type: content.type,
  metadata: {},
  parentId: null,
  status: content.status,
  detail: null,
  runId: null,
  summary: null,
  completedAt:
    content.completedAt === undefined ? null : new Date(content.completedAt),
  createdAt: new Date(content.createdAt),
  updatedAt: new Date(content.createdAt),
  content,
  ...overrides,
});

const streamingTurn = (): AgentTurn<AgentToolSet> => {
  const step = {
    ...assistantStep("s1", { text: "half" }),
    completedAt: 500,
  };
  return {
    ...assistantTurn("a1", [step]),
    status: "streaming",
  } as AgentTurn<AgentToolSet>;
};

const interruptedTurn = (): AgentTurn<AgentToolSet> =>
  ({
    ...assistantTurn("a1", [assistantStep("s1", { text: "partial" })]),
    status: "interrupted",
    interruptReason: "budget",
    interruptDetail: "Reached the Equivalent Tokens budget (310k / 300k).",
  }) as AgentTurn<AgentToolSet>;

/** A streaming turn that holds an answered call. */
const answeringTurn = (approved = true): AgentTurn<AgentToolSet> => {
  const step = {
    ...assistantStep("s1", { text: "I need to write a file." }),
    completedAt: 500,
  };
  return {
    ...assistantTurn("a1", [
      {
        ...step,
        content: [
          ...step.content,
          {
            type: "tool-write-file",
            toolCallId: "call-1",
            state: "approval-responded",
            input: { path: "written.txt", content: "hi" },
            approval: { id: "app-1", approved, createdAt: 1, approvedAt: 2 },
          } as never,
        ],
      },
    ]),
    status: "streaming",
  } as AgentTurn<AgentToolSet>;
};

class FakeStore implements RecoveryStore {
  readonly updates: { id: string; turn: AgentTurn }[] = [];
  readonly recoveries: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }[] = [];
  readonly clears: {
    sessionId: string;
    streamId: string;
    status: SessionEndStatus;
    recordActivity: boolean;
  }[] = [];

  private readonly options: {
    sessions: SessionRecord[];
    branch: TurnRecord[];
    openRuns?: OpenRun[];
    atWaitReview?: SessionRecord[];
    failUpdate?: boolean;
    failPromote?: boolean;
  };

  constructor(options: {
    sessions: SessionRecord[];
    branch: TurnRecord[];
    openRuns?: OpenRun[];
    atWaitReview?: SessionRecord[];
    failUpdate?: boolean;
    failPromote?: boolean;
  }) {
    this.options = options;
  }

  listInterruptedSessions(): Promise<SessionRecord[]> {
    return Promise.resolve(this.options.sessions);
  }

  listSessionsHoldingAnAnswer(): Promise<SessionRecord[]> {
    return Promise.resolve(this.options.atWaitReview ?? []);
  }

  getBranchTurns(): Promise<TurnRecord[]> {
    return Promise.resolve(this.options.branch);
  }

  listOpenRuns(): Promise<OpenRun[]> {
    return Promise.resolve(this.options.openRuns ?? []);
  }

  appendRecovery(input: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }): Promise<void> {
    this.recoveries.push(input);
    return Promise.resolve();
  }

  updateTurn(_sessionId: string, id: string, turn: AgentTurn): Promise<number> {
    if (this.options.failUpdate) {
      return Promise.reject(new Error("db down"));
    }
    this.updates.push({ id, turn });
    return Promise.resolve(1);
  }

  clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    options: { recordActivity: boolean }
  ): Promise<number> {
    this.clears.push({ sessionId, streamId, status, ...options });
    return Promise.resolve(1);
  }
}

describe(recoverInterruptedRuns, () => {
  test("settles a streaming turn and clears the marker", async () => {
    const store = new FakeStore({
      sessions: [session()],
      branch: [record(streamingTurn())],
    });

    const outcomes = await recoverInterruptedRuns(store);

    expect(store.updates).toHaveLength(1);
    expect(store.updates[0]?.turn).toMatchObject({
      status: "error",
      error: INTERRUPTED_TURN_ERROR,
      completedAt: 500,
    });
    expect(store.clears).toStrictEqual([
      {
        sessionId: "session-1",
        streamId: "stream-1",
        status: "error",
        recordActivity: false,
      },
    ]);
    // 上个进程没领走的 next-step 消息要提升为下一回合。
    expect(outcomes).toStrictEqual([
      { sessionId: "session-1", settledTurnId: "a1" },
    ]);
  });

  test("clears the marker without touching a finished turn", async () => {
    const store = new FakeStore({
      sessions: [session()],
      branch: [record(assistantTurn("a1", [assistantStep("s1")]))],
    });

    await recoverInterruptedRuns(store);

    expect(store.updates).toHaveLength(0);
    expect(store.clears).toStrictEqual([
      {
        sessionId: "session-1",
        streamId: "stream-1",
        status: "done",
        recordActivity: false,
      },
    ]);
  });

  test("keeps an interrupted head as interrupted when clearing the marker", async () => {
    const store = new FakeStore({
      sessions: [session()],
      branch: [record(interruptedTurn())],
    });

    await recoverInterruptedRuns(store);

    expect(store.updates).toHaveLength(0);
    expect(store.clears).toStrictEqual([
      {
        sessionId: "session-1",
        streamId: "stream-1",
        status: "interrupted",
        recordActivity: false,
      },
    ]);
  });

  test("marks a user turn as an interrupted run", async () => {
    const store = new FakeStore({
      sessions: [session({ activeHeadId: "u1" })],
      branch: [record(userTurn("u1", "hi"))],
    });

    await recoverInterruptedRuns(store);

    expect(store.clears).toStrictEqual([
      {
        sessionId: "session-1",
        streamId: "stream-1",
        status: "error",
        recordActivity: false,
      },
    ]);
  });

  test("leaves a compaction head idle", async () => {
    const turn = compactionTurn();
    const store = new FakeStore({
      sessions: [session({ activeHeadId: turn.id })],
      branch: [record(turn)],
    });

    await recoverInterruptedRuns(store);

    expect(store.clears).toStrictEqual([
      {
        sessionId: "session-1",
        streamId: "stream-1",
        status: "idle",
        recordActivity: false,
      },
    ]);
  });

  test("a turn that holds an answered call goes back to waiting", async () => {
    const store = new FakeStore({
      sessions: [session()],
      branch: [record(answeringTurn())],
    });

    const outcomes = await recoverInterruptedRuns(store);

    // The answer is a person's decision, not a crash: the turn goes back to
    // `wait_review`, and the next run executes it.
    expect(store.updates).toHaveLength(1);
    expect(store.updates[0]?.turn).toMatchObject({ status: "wait_review" });
    expect(store.updates[0]?.turn).not.toMatchObject({
      error: INTERRUPTED_TURN_ERROR,
    });
    // The session follows its head: it waits for a person, and it did not fail.
    expect(store.clears).toStrictEqual([
      {
        sessionId: "session-1",
        streamId: "stream-1",
        status: "wait_review",
        recordActivity: false,
      },
    ]);
    expect(outcomes).toStrictEqual([{ sessionId: "session-1" }]);
  });

  test("keeps the marker when the header write fails", async () => {
    const store = new FakeStore({
      sessions: [session()],
      branch: [record(streamingTurn())],
      failUpdate: true,
    });

    await expect(recoverInterruptedRuns(store)).resolves.toStrictEqual([]);
    expect(store.clears).toHaveLength(0);
  });

  test("does nothing when no session is interrupted", async () => {
    const store = new FakeStore({ sessions: [], branch: [] });

    await expect(recoverInterruptedRuns(store)).resolves.toStrictEqual([]);
    expect(store.updates).toHaveLength(0);
    expect(store.clears).toHaveLength(0);
  });
});
