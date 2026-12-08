/**
 * The Session Event Log port, proved against both backends.
 *
 * Every case enters through the port and asserts only on the records it
 * returns: no SQL, no file layout, no private helper. A behavior that only one
 * backend holds would fail here, which is the point of the shared suite.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { reduceStepSnapshots } from "@workspace/agent-client";
import type { SessionEventInput } from "@workspace/agent-client";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { JsonlEventLog } from "../../src/storage/event-log/jsonl.js";
import { SqliteEventLog } from "../../src/storage/event-log/sqlite.js";
import type { SessionEventLog } from "../../src/storage/event-log/types.js";
import { createSessionLocks } from "../../src/storage/session-lock.js";
import { assistantStep } from "../helpers/compaction-fixtures.js";

const BACKENDS = ["sqlite", "jsonl"] as const;

let dir: string;
let db: Database;
let log: SessionEventLog;

/** A unique session for each case, so no case reads another's facts. */
const sessionOf = (name: string): string => `event-log-${name}`;

/** Append one fact and return the record it produced. */
const append = async (
  sessionId: string,
  event: SessionEventInput
): Promise<number> => await log.append({ sessionId, event });

/** One `step.settle` fact of the position test. */
const positionFact = (id: string, stepSeq: number): SessionEventInput => ({
  type: "step.settle",
  at: stepSeq,
  turnId: "t-positions",
  stepId: id,
  runId: "run-1",
  stepSeq,
  payload: { step: assistantStep(id, { text: id }) },
});

/** One `step.settle` fact of the snapshot test. */
const snapshotFact = (
  step: ReturnType<typeof assistantStep>,
  at: number,
  stepSeq: number
): SessionEventInput => ({
  type: "step.settle",
  at,
  turnId: "t-snapshot",
  stepId: step.id,
  runId: "run-1",
  stepSeq,
  payload: { step },
});

describe.each(BACKENDS)("the session event log port (%s)", (backend) => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aify-event-log-"));
    db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);
    const locks = createSessionLocks();
    log =
      backend === "sqlite"
        ? new SqliteEventLog(db)
        : new JsonlEventLog({
            sessionDirOf: (sessionId) =>
              path.join(dir, "data", "sessions", sessionId),
            locks,
          });
  });

  afterAll(() => {
    closeDb(db);
    rmSync(dir, { recursive: true, force: true });
  });

  test("numbers each fact of one session and keeps them apart", async () => {
    const sessionId = sessionOf("numbers");
    const other = sessionOf("numbers-other");

    const first = await append(sessionId, {
      type: "run.start",
      at: 1,
      runId: "run-1",
      payload: { trigger: "host" },
    });
    const second = await append(sessionId, {
      type: "run.end",
      at: 2,
      runId: "run-1",
      payload: { outcome: "done" },
    });
    const elsewhere = await append(other, {
      type: "run.start",
      at: 3,
      runId: "run-2",
      payload: { trigger: "host" },
    });

    expect([first, second]).toStrictEqual([1, 2]);
    expect(elsewhere).toBe(1);

    const records = await log.readSession(sessionId);
    expect(records.map((record) => [record.seq, record.type])).toStrictEqual([
      [1, "run.start"],
      [2, "run.end"],
    ]);
    expect(records[0]?.sessionId).toBe(sessionId);
  });

  test("pages the timeline from any seq", async () => {
    const sessionId = sessionOf("timeline");
    for (const at of [1, 2, 3, 4]) {
      await append(sessionId, { type: "action", at, payload: { kind: at } });
    }

    const page = await log.readTimeline({ sessionId, afterSeq: 1, limit: 2 });
    expect(page.map((record) => record.seq)).toStrictEqual([2, 3]);

    const all = await log.readTimeline({ sessionId, limit: 10 });
    expect(all.map((record) => record.seq)).toStrictEqual([1, 2, 3, 4]);
  });

  test("pages the step positions of one turn from either end", async () => {
    const sessionId = sessionOf("positions");

    for (const [index, id] of ["p0", "p1", "p2"].entries()) {
      await append(sessionId, positionFact(id, index));
    }

    const latest = await log.readStepPositions({
      sessionId,
      turnId: "t-positions",
      limit: 2,
    });
    const older = await log.readStepPositions({
      sessionId,
      turnId: "t-positions",
      beforeStepSeq: 1,
      limit: 2,
    });
    const forward = await log.readStepPositions({
      sessionId,
      turnId: "t-positions",
      afterStepSeq: 0,
      limit: 2,
    });

    expect(latest).toStrictEqual({ stepSeqs: [2, 1], hasMore: true });
    expect(older).toStrictEqual({ stepSeqs: [0], hasMore: false });
    expect(forward).toStrictEqual({ stepSeqs: [1, 2], hasMore: false });
  });

  test("reduces a rewritten step to its newest snapshot and keeps its place", async () => {
    const sessionId = sessionOf("snapshot");
    await append(
      sessionId,
      snapshotFact(assistantStep("s-rewrite", { text: "a" }), 1, 0)
    );
    await append(
      sessionId,
      snapshotFact(assistantStep("s-rewrite", { text: "b" }), 2, 0)
    );
    await append(
      sessionId,
      snapshotFact(assistantStep("s-next", { text: "c" }), 3, 1)
    );

    const latest = await log.readLatestStepSnapshot({
      sessionId,
      turnId: "t-snapshot",
      stepId: "s-rewrite",
    });
    const facts = await log.readStepSnapshots({
      sessionId,
      turnId: "t-snapshot",
      stepSeqs: [0],
    });

    expect({
      stepSeq: latest?.stepSeq,
      stepId: latest?.step.id,
      settles: await log.countStepSettles({ sessionId, stepId: "s-rewrite" }),
      nextStepSeq: await log.nextStepSeq({ sessionId, turnId: "t-snapshot" }),
      runId: await log.readStepRunId({ sessionId, stepId: "s-rewrite" }),
      snapshots: reduceStepSnapshots(facts).map((entry) => [
        entry.stepSeq,
        (entry.step.content[0] as { text?: string } | undefined)?.text,
      ]),
    }).toStrictEqual({
      stepSeq: 0,
      stepId: "s-rewrite",
      settles: 2,
      nextStepSeq: 2,
      runId: "run-1",
      snapshots: [[0, "b"]],
    });
  });

  test("returns the step facts of the named turns only", async () => {
    const sessionId = sessionOf("step-events");
    await append(sessionId, {
      type: "step.settle",
      at: 1,
      turnId: "t-a",
      stepId: "s-a",
      stepSeq: 0,
      payload: { step: assistantStep("s-a") },
    });
    await append(sessionId, {
      type: "step.settle",
      at: 2,
      turnId: "t-b",
      stepId: "s-b",
      stepSeq: 0,
      payload: { step: assistantStep("s-b") },
    });
    await append(sessionId, {
      type: "turn.begin",
      at: 3,
      turnId: "t-a",
      payload: { type: "user", parentId: null, createdAt: 3 },
    });

    const facts = await log.readStepEvents({
      sessionId,
      turnIds: ["t-a"],
    });
    expect(facts.map((fact) => fact.type)).toStrictEqual(["step.settle"]);
    expect(facts.map((fact) => fact.stepId)).toStrictEqual(["s-a"]);
  });

  test("reads the latest settlement of a turn, and its run boundaries", async () => {
    const sessionId = sessionOf("settle");
    await append(sessionId, {
      type: "turn.settle",
      at: 1,
      turnId: "t-settle",
      payload: { status: "streaming" },
    });
    await append(sessionId, {
      type: "turn.settle",
      at: 2,
      turnId: "t-settle",
      payload: { status: "done", completedAt: 2 },
    });
    await append(sessionId, {
      type: "run.start",
      at: 3,
      runId: "run-a",
      payload: { trigger: "inbox" },
    });
    await append(sessionId, {
      type: "run.end",
      at: 4,
      runId: "run-a",
      payload: { outcome: "done" },
    });
    await append(sessionId, {
      type: "run.start",
      at: 5,
      runId: "run-b",
      payload: { trigger: "host" },
    });

    await expect(
      log.readLatestTurnSettle({ sessionId, turnId: "t-settle" })
    ).resolves.toStrictEqual({ status: "done", completedAt: 2 });

    const facts = await log.readRunFacts(sessionId);
    expect(facts.map((fact) => [fact.type, fact.runId, fact.at])).toStrictEqual(
      [
        ["run.start", "run-a", 3],
        ["run.end", "run-a", 4],
        ["run.start", "run-b", 5],
      ]
    );
    await expect(
      log.hasRunEnd({ sessionId, runId: "run-a" })
    ).resolves.toBeTruthy();
    await expect(
      log.hasRunEnd({ sessionId, runId: "run-b" })
    ).resolves.toBeFalsy();
  });

  test("finds the newest compaction among the named turns", async () => {
    const sessionId = sessionOf("compaction");
    const compactionStep = {
      ...assistantStep("s-compact"),
      type: "compaction" as const,
      content: [],
    };

    await append(sessionId, {
      type: "step.settle",
      at: 1,
      turnId: "t-old",
      stepId: "s-old",
      stepSeq: 0,
      payload: {
        step: {
          ...assistantStep("s-old"),
          type: "compaction",
          content: [
            {
              type: "compaction",
              id: "part-old",
              state: "done",
              createdAt: 1,
              record: { retainedFromTurnId: "turn-kept" },
            },
          ],
        },
      },
    });
    await append(sessionId, {
      type: "step.settle",
      at: 2,
      turnId: "t-new",
      stepId: "s-new",
      stepSeq: 0,
      payload: {
        step: {
          ...compactionStep,
          id: "s-new",
          content: [
            {
              type: "compaction",
              id: "part-new",
              state: "done",
              createdAt: 2,
              record: { retainedFromTurnId: "turn-newer" },
            },
          ],
        },
      },
    });

    const payload = (await log.readLatestCompaction({
      sessionId,
      turnIds: ["t-old", "t-new"],
    })) as { step?: { id?: string } };
    expect(payload.step?.id).toBe("s-new");

    await expect(
      log.readLatestCompaction({ sessionId, turnIds: ["t-other"] })
    ).resolves.toBeUndefined();
  });

  test("keeps an unknown type and skips a version this build cannot read", async () => {
    const sessionId = sessionOf("forward");
    await append(sessionId, {
      type: "future.fact",
      at: 1,
      payload: { anything: true },
    });
    await append(sessionId, {
      type: "run.start",
      at: 2,
      v: 2,
      runId: "run-later",
      payload: { trigger: "host" },
    });
    await append(sessionId, {
      type: "action",
      at: 3,
      payload: { kind: "mystery" },
    });

    const records = await log.readSession(sessionId);
    expect(records.map((record) => record.type)).toStrictEqual([
      "future.fact",
      "action",
    ]);

    // The skipped line still holds its place in the sequence.
    await expect(
      append(sessionId, { type: "action", at: 4, payload: {} })
    ).resolves.toBe(4);
  });

  test("numbers concurrent appends of one session without a gap or a repeat", async () => {
    const sessionId = sessionOf("concurrent");
    const count = 20;

    const numbers = await Promise.all(
      Array.from(
        { length: count },
        async (_, index) =>
          await append(sessionId, {
            type: "action",
            at: index,
            payload: { index },
          })
      )
    );
    const records = await log.readSession(sessionId);

    expect({
      numbers: numbers.toSorted((left, right) => left - right),
      seqs: records.map((record) => record.seq),
    }).toStrictEqual({
      numbers: Array.from({ length: count }, (_, index) => index + 1),
      seqs: Array.from({ length: count }, (_, index) => index + 1),
    });
  });
});
