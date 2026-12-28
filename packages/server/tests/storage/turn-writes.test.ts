/**
 * The turn write path, against both Session Event Log backends.
 *
 * These tests enter through the store port: they write facts, read rows, rebuild
 * rows from the record, and never assert on SQL. The cases are the ones the
 * design promises: a rebuilt turn equals its row, the summary is a reduction of
 * its own steps, an unknown fact is skipped, a failed write leaves no row, a
 * bounded read equals a full one, the write path cannot grow a second writer
 * per step, an unpaired run start means a crash, and one click is one action.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AgentToolSet } from "@workspace/agent";
import type {
  AgentAssistantStep,
  AgentStep,
  AgentTurn,
} from "@workspace/agent-client";
import {
  STEP_EVENT_LIMIT,
  summarizeTurn,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import type { TurnRecord } from "@workspace/agent/store";
import { closeDb, createDb, migrateDb, turn_table } from "@workspace/db";
import type { Database } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { JsonlEventLog } from "../../src/storage/event-log/jsonl.js";
import { createSessionLocks } from "../../src/storage/session-lock.js";
import { SQLiteStore } from "../../src/storage/sqlite-store.js";
import {
  assistantStep,
  assistantTurn,
  userTurn,
} from "../helpers/compaction-fixtures.js";

let dir: string;
let db: Database;
let store: SQLiteStore;

const SESSION = "session-record";

/** A row without the fields that describe when it was last written. */
function comparable(turn: TurnRecord) {
  const { updatedAt: _updatedAt, ...rest } = turn;
  return rest;
}

const compactionStepOf = (
  stepId: string,
  retainedFromTurnId: string
): AgentStep<AgentToolSet> => ({
  id: stepId,
  type: "compaction",
  createdAt: 3,
  completedAt: 3,
  status: "done",
  request: unrecordedRequestOf("m"),
  content: [
    {
      type: "compaction",
      id: `${stepId}-part`,
      state: "done",
      createdAt: 3,
      record: {
        version: 1,
        id: `${stepId}-part`,
        trigger: "pressure",
        summary: "s",
        tokensBefore: 10,
        tokensAfter: 2,
        shadowedTokens: 8,
        shadowedTurns: 1,
        shadowedSteps: 1,
        model: "m",
        createdAt: 3,
        retainedFromTurnId,
      },
    },
  ],
});
const BACKENDS = ["sqlite", "jsonl"] as const;

describe.each(BACKENDS)("the turn write path (%s)", (backend) => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aify-record-"));
    db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);
    const locks = createSessionLocks();
    store =
      backend === "sqlite"
        ? new SQLiteStore(db)
        : new SQLiteStore(db, {
            locks,
            eventLog: new JsonlEventLog({
              sessionDirOf: (sessionId) =>
                path.join(dir, "data", "sessions", sessionId),
              locks,
            }),
          });
    await store.saveSession({
      id: SESSION,
      title: "record",
      metadata: {},
      projectId: null,
    });
  });

  afterAll(() => {
    closeDb(db);
    rmSync(dir, { recursive: true, force: true });
  });

  /** One user turn and one settled assistant turn, as a run writes them. */
  async function writeRun(
    sessionId = SESSION
  ): Promise<{ user: TurnRecord; answer: TurnRecord }> {
    await store.saveTurn(
      {
        id: "u1",
        sessionId,
        type: "user",
        metadata: {},
        parentId: null,
        runId: "run-1",
        createdAt: new Date(1),
        content: userTurn("u1", "hello"),
      },
      { head: true }
    );

    await store.beginTurn({
      turn: {
        id: "a1",
        sessionId,
        type: "assistant",
        parentId: "u1",
        runId: "run-1",
        createdAt: new Date(2),
        content: {
          id: "a1",
          type: "assistant",
          createdAt: 2,
          status: "streaming",
          content: [],
        },
      },
    });

    const step = assistantStep("s1", { text: "hi there" });
    await store.saveStep({
      stepId: "s1",
      turnId: "a1",
      sessionId,
      seq: 0,
      streamId: "run-1",
      type: "assistant",
      status: "done",
      content: step,
      createdAt: new Date(3),
      updatedAt: new Date(3),
    });

    const settled = {
      ...assistantTurn("a1", [step]),
      status: "done",
      completedAt: 4,
    } as AgentTurn;
    await store.updateTurn(sessionId, "a1", settled);

    const branch = await store.getBranchTurns(sessionId);
    const user = branch.find((turn) => turn.id === "u1");
    const answer = branch.find((turn) => turn.id === "a1");
    if (!user || !answer) {
      throw new Error("the run did not write both turns");
    }

    return { user, answer };
  }

  test("rebuilds every turn of a run after the rows are gone", async () => {
    const rebuildSession = "session-rebuild";
    await store.saveSession({
      id: rebuildSession,
      title: "rebuild",
      metadata: {},
      projectId: null,
    });
    const { user, answer } = await writeRun(rebuildSession);

    // The rows are a read model. Delete them: only the record remains.
    await db.delete(turn_table).where(eq(turn_table.sessionId, rebuildSession));

    const rebuilt = await store.rebuildTurns(rebuildSession);

    expect(rebuilt.map(comparable)).toStrictEqual(
      [user, answer].map(comparable)
    );
  });

  test("round-trips an interrupted turn detail through rows and rebuilt events", async () => {
    const session = "session-interrupted";
    await store.saveSession({
      id: session,
      title: "interrupted",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "iu1",
        sessionId: session,
        type: "user",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: userTurn("iu1", "run this"),
      },
      { head: true }
    );
    await store.beginTurn({
      turn: {
        id: "ia1",
        sessionId: session,
        type: "assistant",
        parentId: "iu1",
        createdAt: new Date(2),
        content: {
          ...assistantTurn("ia1", []),
          status: "streaming",
        },
      },
    });
    const step = assistantStep("is1", { text: "Partial work." });
    await store.saveStep({
      stepId: "is1",
      turnId: "ia1",
      sessionId: session,
      seq: 0,
      streamId: "run-interrupted",
      type: "assistant",
      status: "done",
      content: step,
      createdAt: new Date(3),
      updatedAt: new Date(3),
    });
    const settled = {
      ...assistantTurn("ia1", [step]),
      status: "interrupted",
      interruptReason: "budget",
      interruptDetail: "Reached the Equivalent Tokens budget (310k / 300k).",
      completedAt: 4,
    } as AgentTurn;
    await store.updateTurn(session, "ia1", settled);

    const branch = await store.getBranchTurns(session);
    const row = branch.find((turn) => turn.id === "ia1");
    expect(row).toMatchObject({
      status: "interrupted",
      detail: {
        interruptReason: "budget",
        interruptDetail: "Reached the Equivalent Tokens budget (310k / 300k).",
      },
    });

    await db.delete(turn_table).where(eq(turn_table.sessionId, session));
    const rebuilt = await store.rebuildTurns(session);
    expect(rebuilt.find((turn) => turn.id === "ia1")).toMatchObject({
      status: "interrupted",
      detail: {
        interruptReason: "budget",
        interruptDetail: "Reached the Equivalent Tokens budget (310k / 300k).",
      },
    });
  });

  test("keeps the summary equal to a reduction of the turn's own steps", async () => {
    const { user, answer } = await writeRun();

    for (const turn of [user, answer]) {
      expect(turn.summary).toStrictEqual(summarizeTurn(turn.content));
    }
  });

  test("updates the summary incrementally across new steps and step rewrites", async () => {
    const session = "session-summary";
    await store.saveSession({
      id: session,
      title: "summary",
      metadata: {},
      projectId: null,
    });
    await store.beginTurn({
      turn: {
        id: "a-summary",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        runId: "run-1",
        createdAt: new Date(1),
        content: assistantTurn("a-summary", []),
      },
    });

    const pendingStep: AgentAssistantStep<AgentToolSet> = {
      id: "s-0",
      type: "assistant",
      createdAt: 2,
      completedAt: 2,
      status: "wait_review",
      request: unrecordedRequestOf("m"),
      content: [
        {
          type: "tool-edit-file",
          toolCallId: "tc-1",
          rawInput: "{}",
          state: "approval-requested",
          input: {
            path: "src/index.ts",
            edits: [{ oldText: "a", newText: "b" }],
          },
          approval: { id: "apr-1", createdAt: 2 },
        },
      ],
    };
    await store.saveStep({
      stepId: "s-0",
      turnId: "a-summary",
      sessionId: session,
      seq: 0,
      streamId: "run-1",
      type: "assistant",
      status: "wait_review",
      content: pendingStep,
      createdAt: new Date(2),
      updatedAt: new Date(2),
    });

    let [entry] = await store.listTurnSummaries(session);
    expect(entry?.summary).toStrictEqual({
      stepCount: 1,
      hasChain: true,
      toolCount: 1,
      failedToolCount: 0,
      awaitingApprovalCount: 1,
      changedFiles: ["src/index.ts"],
      textPartCount: 0,
      chainPartCount: 1,
      subagentStepSeqs: [],
      pendingStepSeqs: [0],
      startedSubagentIds: [],
      startedJobIds: [],
    });

    const resolvedStep: AgentAssistantStep<AgentToolSet> = {
      id: "s-0",
      type: "assistant",
      createdAt: 2,
      completedAt: 3,
      status: "done",
      request: unrecordedRequestOf("m"),
      content: [
        {
          type: "tool-edit-file",
          toolCallId: "tc-1",
          rawInput: "{}",
          state: "output-available",
          input: {
            path: "src/index.ts",
            edits: [{ oldText: "a", newText: "b" }],
          },
          output: { output: "ok", code: "ok" },
          approval: {
            id: "apr-1",
            approved: true,
            createdAt: 2,
            approvedAt: 3,
          },
        },
      ],
    };
    const answerStep = assistantStep("s-1", { text: "Updated src/index.ts." });

    await store.updateTurn(
      session,
      "a-summary",
      {
        ...assistantTurn("a-summary", [resolvedStep, answerStep]),
        status: "done",
        completedAt: 4,
      } as AgentTurn<AgentToolSet>,
      { stepIds: new Set(["s-0", "s-1"]) }
    );

    [entry] = await store.listTurnSummaries(session);
    expect(entry?.summary).toStrictEqual({
      stepCount: 2,
      hasChain: true,
      toolCount: 1,
      failedToolCount: 0,
      awaitingApprovalCount: 0,
      changedFiles: ["src/index.ts"],
      textPartCount: 1,
      chainPartCount: 1,
      answerStepSeq: 1,
      subagentStepSeqs: [],
      pendingStepSeqs: [],
      startedSubagentIds: [],
      startedJobIds: [],
    });
  });

  test("records one settlement for the same ending", async () => {
    const session = "session-settle-once";
    await store.saveSession({
      id: session,
      title: "settle once",
      metadata: {},
      projectId: null,
    });
    const settled = {
      ...assistantTurn("a-once", [assistantStep("s-once", { text: "done" })]),
      status: "done",
      completedAt: 4,
    } as AgentTurn<AgentToolSet>;
    await store.saveTurn(
      {
        id: "a-once",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: settled,
      },
      { head: true }
    );

    // The closing path writes the same ending twice: header first, then the
    // changed turn with its steps.
    await store.updateTurn(session, "a-once", settled);
    await store.updateTurn(session, "a-once", settled);
    const unchanged = await store.listSessionEvents({ sessionId: session });
    expect(
      unchanged.filter((event) => event.type === "turn.settle")
    ).toHaveLength(1);

    // A different ending is a new fact.
    const failed = {
      ...settled,
      status: "error",
      error: "boom",
    } as AgentTurn<AgentToolSet>;
    await store.updateTurn(session, "a-once", failed);
    const changed = await store.listSessionEvents({ sessionId: session });
    expect(
      changed.filter((event) => event.type === "turn.settle")
    ).toHaveLength(2);
  });

  test("does not settle a turn that has no row", async () => {
    const session = "session-no-row";
    await store.saveSession({
      id: session,
      title: "no row",
      metadata: {},
      projectId: null,
    });
    const changed = {
      ...assistantTurn("a-ghost", []),
      status: "done",
      completedAt: 2,
    } as AgentTurn<AgentToolSet>;

    const updated = await store.updateTurn(session, "a-ghost", changed);
    const orphaned = await store.listSessionEvents({ sessionId: session });
    expect(updated).toBe(0);
    expect(
      orphaned.filter((event) => event.type === "turn.settle")
    ).toHaveLength(0);

    // The caller writes the whole turn, and its one ending follows its beginning.
    await store.saveTurn(
      {
        id: "a-ghost",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: changed,
      },
      { head: true }
    );
    const events = await store.listSessionEvents({ sessionId: session });
    const settles = events.filter((event) => event.type === "turn.settle");
    const beginning = events.find(
      (event) => event.type === "turn.begin" && event.turnId === "a-ghost"
    );
    expect(settles).toHaveLength(1);
    expect(settles[0]!.seq).toBeGreaterThan(beginning!.seq);
  });

  test("skips a fact and an action kind this build does not know", async () => {
    await writeRun();

    await store.appendSessionEvent({
      sessionId: SESSION,
      event: {
        type: "future.fact",
        at: Date.now(),
        payload: { anything: true },
      },
    });
    await store.appendAction({
      sessionId: SESSION,
      action: { kind: "mystery" } as never,
      at: Date.now(),
    });

    const rebuilt = await store.rebuildTurns(SESSION);
    expect(rebuilt.map((turn) => turn.id)).toStrictEqual(["u1", "a1"]);

    const events = await store.listSessionEvents({ sessionId: SESSION });
    expect(events.some((event) => event.type === "future.fact")).toBeTruthy();
  });

  test("writes no turn row when its step fact cannot be written", async () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    const step = {
      ...assistantStep("s-bad", { text: "never lands" }),
      metadata: cyclic,
    };

    await expect(
      store.saveTurn({
        id: "a-bad",
        sessionId: SESSION,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(10),
        content: assistantTurn("a-bad", [step]),
      })
    ).rejects.toThrow(/circular|JSON/iu);

    const branch = await store.getBranchTurns(SESSION);
    expect(branch.some((turn) => turn.id === "a-bad")).toBeFalsy();
  });

  test("loads the same turns from a bounded start as from the whole branch", async () => {
    await writeRun();
    await store.saveTurn(
      {
        id: "u2",
        sessionId: SESSION,
        type: "user",
        metadata: {},
        parentId: "a1",
        createdAt: new Date(5),
        content: userTurn("u2", "again"),
      },
      { head: true }
    );

    const full = await store.getBranchTurns(SESSION);
    const bounded = await store.getBranchTurns(SESSION, { fromTurnId: "a1" });
    const start = full.findIndex((turn) => turn.id === "a1");

    expect(full.slice(start).map(comparable)).toStrictEqual(
      bounded.map(comparable)
    );
  });

  test("lists turn summaries from the rows alone", async () => {
    await writeRun();

    const summaries = await store.listTurnSummaries(SESSION);

    expect(summaries.map((entry) => entry.id)).toStrictEqual(["u1", "a1"]);
    expect(summaries.map((entry) => entry.summary?.stepCount)).toStrictEqual([
      1, 1,
    ]);
    expect(summaries.at(-1)?.summary?.hasChain).toBeFalsy();
    expect(summaries.at(-1)?.summary?.answerStepSeq).toBe(0);
  });

  test("joins the pages of a step chain into the whole chain", async () => {
    const session = "session-page";
    await store.saveSession({
      id: session,
      title: "page",
      metadata: {},
      projectId: null,
    });
    const steps = ["p0", "p1", "p2"].map((id) =>
      assistantStep(id, { text: id })
    );
    await store.saveTurn(
      {
        id: "a-page",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: assistantTurn("a-page", steps),
      },
      { head: true }
    );

    const latest = await store.listTurnSteps({
      sessionId: session,
      turnId: "a-page",
      limit: 2,
    });
    const older = await store.listTurnSteps({
      sessionId: session,
      turnId: "a-page",
      beforeStepSeq: latest.nextBeforeStepSeq,
      limit: 2,
    });
    const forward = await store.listTurnSteps({
      sessionId: session,
      turnId: "a-page",
      afterStepSeq: 0,
      limit: 2,
    });
    const whole = await store.getTurnRecord(session, "a-page");

    expect({
      latestIds: latest.steps.map((entry) => entry.step.id),
      latestHasMore: latest.hasMore,
      latestNextBefore: latest.nextBeforeStepSeq,
      olderIds: older.steps.map((entry) => entry.step.id),
      olderHasMore: older.hasMore,
      olderNextBefore: older.nextBeforeStepSeq,
      forwardIds: forward.steps.map((entry) => entry.step.id),
      joined: [...older.steps, ...latest.steps].map((entry) => entry.step),
    }).toStrictEqual({
      latestIds: ["p1", "p2"],
      latestHasMore: true,
      latestNextBefore: 1,
      olderIds: ["p0"],
      olderHasMore: false,
      olderNextBefore: undefined,
      forwardIds: ["p1", "p2"],
      joined: whole?.content.content,
    });
  });

  test("skips an unknown key inside a known payload", async () => {
    const session = "session-unknown-key";
    await store.saveSession({
      id: session,
      title: "unknown key",
      metadata: {},
      projectId: null,
    });
    await store.appendSessionEvent({
      sessionId: session,
      event: {
        type: "turn.begin",
        at: 1,
        turnId: "t-future",
        payload: {
          type: "assistant",
          parentId: null,
          createdAt: 1,
          metadata: {},
          future: true,
        },
      },
    });
    await store.appendSessionEvent({
      sessionId: session,
      event: {
        type: "step.settle",
        at: 2,
        turnId: "t-future",
        stepId: "s-future",
        stepSeq: 0,
        payload: {
          step: assistantStep("s-future", { text: "kept" }),
          future: { nested: true },
        },
      },
    });

    const rebuilt = await store.rebuildTurns(session);

    expect(rebuilt).toHaveLength(1);
    expect(rebuilt[0]?.content.content[0]?.id).toBe("s-future");
  });

  test("refuses a step whose facts passed the limit", async () => {
    const session = "session-limit";
    await store.saveSession({
      id: session,
      title: "limit",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "a-limit",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: assistantTurn("a-limit", []),
      },
      { head: true }
    );

    const step = assistantStep("s-limit", { text: "one fact too many" });
    const write = (index: number) => ({
      stepId: "s-limit",
      turnId: "a-limit",
      sessionId: session,
      seq: 0,
      streamId: "run-limit",
      type: "assistant" as const,
      status: "done" as const,
      content: step,
      createdAt: new Date(20 + index),
      updatedAt: new Date(20 + index),
    });

    for (let index = 0; index < STEP_EVENT_LIMIT; index += 1) {
      await store.saveStep(write(index));
    }

    await expect(store.saveStep(write(STEP_EVENT_LIMIT))).rejects.toThrow(
      /new writer/u
    );
  });

  test("keeps one position per step when a steering step shares a turn", async () => {
    const session = "session-steer";
    await store.saveSession({
      id: session,
      title: "steer",
      metadata: {},
      projectId: null,
    });
    const firstTurn: AgentTurn<AgentToolSet> = {
      ...assistantTurn("a-steer", [
        assistantStep("s-early", { text: "early" }),
      ]),
      status: "streaming",
    };
    await store.beginTurn({
      turn: {
        id: "a-steer",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        runId: "run-1",
        createdAt: new Date(1),
        content: { ...firstTurn, content: [] },
      },
    });
    await store.saveStep({
      stepId: "s-early",
      turnId: "a-steer",
      sessionId: session,
      seq: 0,
      streamId: "run-1",
      type: "assistant",
      status: "done",
      content: firstTurn.content[0]!,
      createdAt: new Date(2),
      updatedAt: new Date(2),
    });

    const item = await store.insertInboxItem({
      sessionId: session,
      kind: "user-message",
      dedupeKey: "steer-1",
      deliverAt: "step-boundary",
      content: userTurn("u-steer-1", "look here"),
      payload: { model: { providerId: "p", modelId: "m" } },
    });
    const claimed = await store.claimSteeringTurns({
      sessionId: session,
      assistantTurn: firstTurn,
      streamId: "run-1",
      messageIds: [item.id],
      settledAt: 5,
    });

    expect(claimed.map((entry) => entry.turn.id)).toStrictEqual(["u-steer-1"]);

    // A second claim on the same canceled/claimed id returns empty and leaves turns intact.
    await expect(
      store.claimSteeringTurns({
        sessionId: session,
        assistantTurn: firstTurn,
        streamId: "run-1",
        messageIds: [item.id],
        settledAt: 6,
      })
    ).resolves.toStrictEqual([]);

    const branch = await store.getBranchTurns(session);
    expect(
      branch.map((turn) => [turn.id, turn.parentId, turn.status])
    ).toStrictEqual([
      ["a-steer", null, "done"],
      ["u-steer-1", "a-steer", "done"],
    ]);
    expect(branch[1]?.metadata).toStrictEqual({
      steering: true,
    });

    // Mid-run completion notice carries noticeRef and does not set steering: true.
    const noticeItem = await store.insertInboxItem({
      sessionId: session,
      kind: "subagent-settled",
      dedupeKey: "subagent-settled:sub-1",
      deliverAt: "step-boundary",
      content: {
        ...userTurn("u-notice-1", "subagent done"),
        content: [
          {
            id: "u-notice-1-step",
            type: "user",
            source: "subagent-settled",
            createdAt: 7,
            status: "done",
            content: [{ type: "text", text: "subagent done", createdAt: 7 }],
          },
        ],
      },
      payload: { model: { providerId: "p", modelId: "m" } },
    });
    await store.beginTurn({
      turn: {
        id: "a-steer-2",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: "u-steer-1",
        runId: "run-1",
        createdAt: new Date(6),
        content: { ...assistantTurn("a-steer-2", []), status: "streaming" },
      },
    });
    await store.claimSteeringTurns({
      sessionId: session,
      assistantTurn: { ...assistantTurn("a-steer-2", []), status: "streaming" },
      streamId: "run-1",
      messageIds: [noticeItem.id],
      settledAt: 8,
    });
    const afterNotice = await store.getBranchTurns(session);
    expect(afterNotice.at(-1)).toMatchObject({
      id: "u-notice-1",
      metadata: { noticeRef: "subagent-settled:sub-1" },
    });
  });

  test("accepts a burst of denials on one step", async () => {
    const session = "session-burst";
    await store.saveSession({
      id: session,
      title: "burst",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "a-burst",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: assistantTurn("a-burst", []),
      },
      { head: true }
    );

    const step = assistantStep("s-burst", { text: "held calls" });
    const write = (index: number) => ({
      stepId: "s-burst",
      turnId: "a-burst",
      sessionId: session,
      seq: 0,
      streamId: "run-burst",
      type: "assistant" as const,
      status: "done" as const,
      content: step,
      createdAt: new Date(index),
      updatedAt: new Date(index),
    });

    for (let index = 0; index < 20; index += 1) {
      await store.saveStep(write(index));
    }

    const chain = await store.listTurnSteps({
      sessionId: session,
      turnId: "a-burst",
    });
    expect(chain.steps.map((entry) => entry.step.id)).toStrictEqual([
      "s-burst",
    ]);
  });

  test("keeps the first end of a run when it ends twice", async () => {
    const session = "session-double-end";
    await store.saveSession({
      id: session,
      title: "double end",
      metadata: {},
      projectId: null,
    });
    await store.startRun({
      sessionId: session,
      runId: "run-1",
      trigger: "inbox",
      at: 1,
    });
    await store.endRun({
      sessionId: session,
      runId: "run-1",
      outcome: "done",
      at: 2,
    });
    // A late `onFinish` from a superseded run must change nothing.
    await store.endRun({
      sessionId: session,
      runId: "run-1",
      outcome: "failed",
      at: 3,
    });

    const events = await store.listSessionEvents({ sessionId: session });
    const ends = events.filter((event) => event.type === "run.end");
    expect(ends).toHaveLength(1);
    expect(ends[0]?.payload).toStrictEqual({ outcome: "done" });
  });

  test("starts the model history at the turn the branch's last compaction kept", async () => {
    const session = "session-boundary";
    await store.saveSession({
      id: session,
      title: "boundary",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn({
      id: "u1",
      sessionId: session,
      type: "user",
      metadata: {},
      parentId: null,
      createdAt: new Date(1),
      content: userTurn("u1", "start"),
    });
    await store.saveTurn(
      {
        id: "a1",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: "u1",
        createdAt: new Date(2),
        content: {
          id: "a1",
          type: "assistant",
          createdAt: 2,
          status: "done",
          content: [compactionStepOf("c-step", "u1")],
        } as AgentTurn<AgentToolSet>,
      },
      { head: true }
    );
    // A compaction on an abandoned branch must not move the start.
    await store.saveTurn({
      id: "abandoned",
      sessionId: session,
      type: "assistant",
      metadata: {},
      parentId: null,
      createdAt: new Date(4),
      content: {
        id: "abandoned",
        type: "assistant",
        createdAt: 4,
        status: "done",
        content: [compactionStepOf("c-step-old", "zzz")],
      } as AgentTurn<AgentToolSet>,
    });

    await expect(store.modelHistoryStartTurnId(session)).resolves.toBe("u1");
  });

  test("starts a fork's model history at the turn the source's compaction kept", async () => {
    const source = "session-boundary-source";
    const fork = "session-boundary-fork";
    await store.saveSession({
      id: source,
      title: "source",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn({
      id: "su1",
      sessionId: source,
      type: "user",
      metadata: {},
      parentId: null,
      createdAt: new Date(1),
      content: userTurn("su1", "start"),
    });
    await store.saveTurn(
      {
        id: "sa1",
        sessionId: source,
        type: "assistant",
        metadata: {},
        parentId: "su1",
        createdAt: new Date(2),
        content: {
          id: "sa1",
          type: "assistant",
          createdAt: 2,
          status: "done",
          content: [compactionStepOf("sc-step", "su1")],
        } as AgentTurn<AgentToolSet>,
      },
      { head: true }
    );
    await store.saveSession({
      id: fork,
      title: "fork",
      metadata: {},
      projectId: null,
      forkedFromSessionId: source,
      activeHeadId: "sa1",
    });

    // The compaction belongs to the source. The fork reads it because the fork
    // reads the source's turns.
    await expect(store.modelHistoryStartTurnId(fork)).resolves.toBe("su1");
  });

  test("does not fall back to an older compaction when the newest kept nothing", async () => {
    const source = "session-full-compaction-source";
    const fork = "session-full-compaction-fork";
    await store.saveSession({
      id: source,
      title: "source",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn({
      id: "fu1",
      sessionId: source,
      type: "user",
      metadata: {},
      parentId: null,
      createdAt: new Date(1),
      content: userTurn("fu1", "start"),
    });
    await store.saveTurn(
      {
        id: "fa1",
        sessionId: source,
        type: "assistant",
        metadata: {},
        parentId: "fu1",
        createdAt: new Date(2),
        content: {
          id: "fa1",
          type: "assistant",
          createdAt: 2,
          status: "done",
          content: [compactionStepOf("fc-source", "fu1")],
        } as AgentTurn<AgentToolSet>,
      },
      { head: true }
    );

    // The fork compacts once, and its compaction kept no turn: the whole
    // history is replaced, so the source's older boundary no longer applies.
    const full = compactionStepOf("fc-fork", "fu1");
    for (const part of full.content) {
      if (part.type === "compaction" && part.record) {
        delete part.record.retainedFromTurnId;
      }
    }
    await store.saveSession({
      id: fork,
      title: "fork",
      metadata: {},
      projectId: null,
      forkedFromSessionId: source,
      activeHeadId: "fx1",
    });
    await store.saveTurn(
      {
        id: "fx1",
        sessionId: fork,
        type: "assistant",
        metadata: {},
        parentId: "fa1",
        createdAt: new Date(3),
        content: {
          id: "fx1",
          type: "assistant",
          createdAt: 3,
          status: "done",
          content: [full],
        } as AgentTurn<AgentToolSet>,
      },
      { head: true }
    );

    await expect(store.modelHistoryStartTurnId(fork)).resolves.toBeUndefined();
  });

  test("reads an unpaired run start as a crash, and a superseded run as ended", async () => {
    const session = "session-runs";
    await store.saveSession({
      id: session,
      title: "runs",
      metadata: {},
      projectId: null,
    });

    await store.startRun({
      sessionId: session,
      runId: "run-a",
      trigger: "inbox",
      at: 1,
    });
    await store.startRun({
      sessionId: session,
      runId: "run-b",
      trigger: "inbox",
      at: 2,
    });

    // The successor writes the predecessor's end: a run that was replaced
    // cannot report its own.
    await store.endRun({
      sessionId: session,
      runId: "run-a",
      outcome: "superseded",
      at: 3,
    });

    await expect(store.listOpenRuns(session)).resolves.toStrictEqual([
      { runId: "run-b", startedAt: 2 },
    ]);

    // A crash leaves the start unpaired, and recovery says so without closing it.
    await store.appendRecovery({
      sessionId: session,
      runId: "run-b",
      reason: "stopped before it finished",
      settledTurnIds: [],
      at: 4,
    });
    await expect(store.listOpenRuns(session)).resolves.toStrictEqual([
      { runId: "run-b", startedAt: 2 },
    ]);

    await store.endRun({
      sessionId: session,
      runId: "run-b",
      outcome: "done",
      at: 5,
    });
    await expect(store.listOpenRuns(session)).resolves.toStrictEqual([]);
  });

  test("records two answers in one click as one action", async () => {
    const session = "session-approval";
    await store.saveSession({
      id: session,
      title: "approval",
      metadata: {},
      projectId: null,
    });

    await store.appendAction({
      sessionId: session,
      action: {
        kind: "approve",
        decisions: [
          { callId: "call-1", decision: "approved" },
          { callId: "call-2", decision: "denied" },
        ],
      },
      at: 7,
      turnId: "t1",
      stepId: "s1",
    });

    const events = await store.listSessionEvents({ sessionId: session });
    const actions = events.filter((event) => event.type === "action");

    expect(actions).toHaveLength(1);
    expect(actions[0]?.payload).toStrictEqual({
      kind: "approve",
      decisions: [
        { callId: "call-1", decision: "approved" },
        { callId: "call-2", decision: "denied" },
      ],
    });
    expect(actions[0]).toMatchObject({ turnId: "t1", stepId: "s1" });
  });

  test("claimSteeringTurns leaves streaming turn untouched when nothing is claimed, links multi-item chains, and matches rebuildTurns", async () => {
    const session = "session-steer-multi";
    await store.saveSession({
      id: session,
      title: "steer multi",
      metadata: {},
      projectId: null,
    });

    const streamingTurn: AgentTurn<AgentToolSet> = {
      ...assistantTurn("a-live", [assistantStep("s-live", { text: "step" })]),
      status: "streaming",
    };
    await store.beginTurn({
      turn: {
        id: "a-live",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        runId: "run-m",
        createdAt: new Date(1),
        content: { ...streamingTurn, content: [] },
      },
    });
    await store.saveStep({
      stepId: "s-live",
      turnId: "a-live",
      sessionId: session,
      seq: 0,
      streamId: "run-m",
      type: "assistant",
      status: "done",
      content: streamingTurn.content[0]!,
      createdAt: new Date(2),
      updatedAt: new Date(2),
    });

    // Empty claim on a streaming turn must keep it streaming.
    const emptyClaim = await store.claimSteeringTurns({
      sessionId: session,
      assistantTurn: streamingTurn,
      streamId: "run-m",
      messageIds: ["missing-inbox-id"],
      settledAt: 3,
    });
    expect(emptyClaim).toStrictEqual([]);
    const beforeClaim = await store.getBranchTurns(session);
    expect(beforeClaim[0]?.status).toBe("streaming");

    const first = await store.insertInboxItem({
      sessionId: session,
      kind: "user-message",
      dedupeKey: "steer-m-1",
      deliverAt: "step-boundary",
      content: userTurn("u-m1", "first steer"),
      payload: { model: { providerId: "p", modelId: "m" } },
    });
    const second = await store.insertInboxItem({
      sessionId: session,
      kind: "user-message",
      dedupeKey: "steer-m-2",
      deliverAt: "step-boundary",
      content: userTurn("u-m2", "second steer"),
      payload: { model: { providerId: "p", modelId: "m" } },
    });

    await store.claimSteeringTurns({
      sessionId: session,
      assistantTurn: streamingTurn,
      streamId: "run-m",
      messageIds: [second.id, first.id],
      settledAt: 5,
    });

    const branch = await store.getBranchTurns(session);
    const rebuilt = await store.rebuildTurns(session);
    expect(
      branch.map((turn) => [turn.id, turn.parentId, turn.status])
    ).toStrictEqual([
      ["a-live", null, "done"],
      ["u-m1", "a-live", "done"],
      ["u-m2", "u-m1", "done"],
    ]);
    expect(
      rebuilt.map((turn) => [turn.id, turn.parentId, turn.status])
    ).toStrictEqual([
      ["a-live", null, "done"],
      ["u-m1", "a-live", "done"],
      ["u-m2", "u-m1", "done"],
    ]);
    const events = await store.listSessionEvents({ sessionId: session });
    expect(
      events.filter(
        (event) =>
          event.type === "action" &&
          (event.payload as { kind?: string }).kind === "steer"
      )
    ).toHaveLength(2);
  });

  test("recomputes accurate summary when saveTurn rewrites an existing turn with null summary", async () => {
    const session = "session-null-summary";
    await store.saveSession({
      id: session,
      title: "null summary",
      metadata: {},
      projectId: null,
    });
    const turnContent = assistantTurn("a-null", [
      assistantStep("s-null-0", { text: "hello" }),
      assistantStep("s-null-1", { text: "world" }),
    ]);
    await store.saveTurn(
      {
        id: "a-null",
        sessionId: session,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: turnContent,
      },
      { head: true }
    );

    await db
      .update(turn_table)
      .set({ summary: null })
      .where(eq(turn_table.sessionId, session));

    await store.saveTurn({
      id: "a-null",
      sessionId: session,
      type: "assistant",
      metadata: {},
      parentId: null,
      createdAt: new Date(1),
      content: turnContent,
    });

    const [entry] = await store.listTurnSummaries(session);
    expect(entry?.summary).toStrictEqual(summarizeTurn(turnContent));
  });
});

describe("the session event table index", () => {
  let indexDir: string;
  let indexDb: Database;

  beforeAll(async () => {
    indexDir = mkdtempSync(path.join(tmpdir(), "aify-event-index-"));
    indexDb = createDb({ url: `file:${path.join(indexDir, "index.db")}` });
    await migrateDb(indexDb);
  });

  afterAll(() => {
    closeDb(indexDb);
    rmSync(indexDir, { recursive: true, force: true });
  });

  test("targets idx_event_page for per-turn stepSeq lookups", async () => {
    const plan = await indexDb.all<{ detail: string }>(sql`
      EXPLAIN QUERY PLAN
      SELECT * FROM session_event
      WHERE session_id = 's-eqp'
        AND turn_id = 't-eqp'
        AND type = 'step.settle'
        AND step_seq IN (1, 5)
    `);

    expect(
      plan.some((row) =>
        row.detail.includes(
          "idx_event_page (session_id=? AND turn_id=? AND step_seq=?)"
        )
      )
    ).toBeTruthy();
  });
});
