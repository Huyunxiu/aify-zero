import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AgentToolSet } from "@workspace/agent";
import { unrecordedRequestOf } from "@workspace/agent-client";
import type { AgentStep, AgentTurn } from "@workspace/agent-client";
import { closeDb, createDb, migrateDb, outbox_item_table } from "@workspace/db";
import type { Database } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { deliveryBody } from "../src/outbox/snippet.js";
import { SQLiteStore } from "../src/storage/sqlite-store.js";

const NOW = 1_700_000_000_000;

let dir: string;
let db: Database;
let store: SQLiteStore;

const assistantStep = (stepId: string, text: string): AgentStep<AgentToolSet> =>
  ({
    content: [{ createdAt: NOW, text, type: "text" }],
    createdAt: NOW,
    id: stepId,
    request: unrecordedRequestOf("fake"),
    status: "done",
    type: "assistant",
  }) as AgentStep<AgentToolSet>;

/**
 * 种一个会话、一个回合和它的 step。
 *
 * 这里刻意走存储自己的写入口，而不是直接 INSERT：`getTurnRecord` 读的正是
 * 这些行，种进去的形状不对，用例就没有意义。
 */
const seedTurn = async (input: {
  sessionId: string;
  status?:
    | "done"
    | "idle"
    | "running"
    | "wait_review"
    | "interrupted"
    | "error";
  text: string;
  turnId: string;
}): Promise<void> => {
  const { status = "done", sessionId, text, turnId } = input;

  await store.saveSession({
    id: sessionId,
    metadata: {},
    status,
    title: "Fix the build",
  });

  await store.saveTurn(
    {
      content: {
        content: [],
        createdAt: NOW,
        id: turnId,
        status: "done",
        type: "assistant",
      } as AgentTurn<AgentToolSet>,
      createdAt: new Date(NOW),
      id: turnId,
      metadata: {},
      parentId: null,
      sessionId,
      type: "assistant",
    },
    { head: true }
  );

  await store.saveStep({
    content: assistantStep(`${turnId}-step`, text),
    createdAt: new Date(NOW),
    seq: 1,
    sessionId,
    status: "done",
    stepId: `${turnId}-step`,
    streamId: null,
    turnId,
    type: "assistant",
    updatedAt: new Date(NOW),
  });
};

describe("outbox storage", () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aify-outbox-"));
    db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);
    store = new SQLiteStore(db);
  });

  afterAll(() => {
    closeDb(db);
    rmSync(dir, { recursive: true, force: true });
  });

  test("reads a delivery body out of the turn it stored", async () => {
    await seedTurn({
      sessionId: "session-body",
      text: "all tests pass",
      turnId: "turn-body",
    });

    // 这条断言走的是真实存储 + 真实 `hydrateTurn`：正文取错层级时它会是空串，
    // 而这正是评审里那个「永远不弹通知」的根因。
    const record = await store.getTurnRecord("session-body", "turn-body");

    expect(record).not.toBeNull();
    expect(deliveryBody(record?.content)).toBe("all tests pass");
  });

  test("returns null for a turn that is not there", async () => {
    await expect(
      store.getTurnRecord("session-body", "turn-missing")
    ).resolves.toBeNull();
  });

  test("lists a settled session's row and skips a session someone read", async () => {
    await seedTurn({
      sessionId: "session-done",
      text: "done",
      turnId: "turn-done",
    });
    await seedTurn({
      sessionId: "session-read",
      status: "idle",
      text: "done",
      turnId: "turn-read",
    });

    await store.recordOutboxItem({
      kind: "done",
      runId: "run-done",
      sessionId: "session-done",
      turnId: "turn-done",
    });
    await store.recordOutboxItem({
      kind: "done",
      runId: "run-read",
      sessionId: "session-read",
      turnId: "turn-read",
    });

    const candidates = await store.listOutboxCandidates({
      before: Date.now() + 1,
      limit: 10,
      since: 0,
    });

    expect(candidates.map((row) => row.sessionId)).toStrictEqual([
      "session-done",
    ]);
    expect(candidates[0]?.kind).toBe("done");
    expect(candidates[0]?.title).toBe("Fix the build");
  });

  test("lists wait_review, interrupted, and error deliveries and skips status mismatches", async () => {
    await seedTurn({
      sessionId: "session-review",
      status: "wait_review",
      text: "",
      turnId: "turn-review",
    });
    await seedTurn({
      sessionId: "session-interrupted",
      status: "interrupted",
      text: "",
      turnId: "turn-interrupted",
    });
    await seedTurn({
      sessionId: "session-error",
      status: "error",
      text: "",
      turnId: "turn-error",
    });
    await seedTurn({
      sessionId: "session-stale-kind",
      status: "done",
      text: "finished",
      turnId: "turn-stale-kind",
    });

    await store.recordOutboxItem({
      kind: "wait_review",
      runId: "run-review",
      sessionId: "session-review",
      turnId: "turn-review",
    });
    await store.recordOutboxItem({
      kind: "interrupted",
      runId: "run-interrupted",
      sessionId: "session-interrupted",
      turnId: "turn-interrupted",
    });
    await store.recordOutboxItem({
      kind: "error",
      runId: "run-error",
      sessionId: "session-error",
      turnId: null,
    });
    await store.recordOutboxItem({
      kind: "wait_review",
      runId: "run-stale-kind",
      sessionId: "session-stale-kind",
      turnId: "turn-stale-kind",
    });

    const candidates = await store.listOutboxCandidates({
      before: Date.now() + 1,
      limit: 20,
      since: 0,
    });

    const matched = candidates
      .filter((row) =>
        [
          "session-review",
          "session-interrupted",
          "session-error",
          "session-stale-kind",
        ].includes(row.sessionId)
      )
      .map(({ kind, sessionId, turnId }) => ({ kind, sessionId, turnId }));

    expect(matched).toStrictEqual([
      {
        kind: "wait_review",
        sessionId: "session-review",
        turnId: "turn-review",
      },
      {
        kind: "interrupted",
        sessionId: "session-interrupted",
        turnId: "turn-interrupted",
      },
      {
        kind: "error",
        sessionId: "session-error",
        turnId: null,
      },
    ]);
  });

  test("records a second delivery on the same turnId when a later Run settles and retires the prior pending row", async () => {
    await seedTurn({
      sessionId: "session-reused-turn",
      status: "wait_review",
      text: "",
      turnId: "turn-reused",
    });
    await store.recordOutboxItem({
      kind: "wait_review",
      runId: "run-1",
      sessionId: "session-reused-turn",
      turnId: "turn-reused",
    });
    await store.setActiveStream("session-reused-turn", "run-2", {
      recordActivity: false,
    });
    await store.clearActiveStream("session-reused-turn", "run-2", "done", {
      recordActivity: false,
    });
    await store.recordOutboxItem({
      kind: "done",
      runId: "run-2",
      sessionId: "session-reused-turn",
      turnId: "turn-reused",
    });

    const rows = await db
      .select()
      .from(outbox_item_table)
      .where(eq(outbox_item_table.sessionId, "session-reused-turn"));

    expect(
      rows.map((row) => ({
        expired: row.expiredAt !== null,
        kind: row.kind,
        runId: row.runId,
      }))
    ).toStrictEqual([
      { expired: true, kind: "wait_review", runId: "run-1" },
      { expired: false, kind: "done", runId: "run-2" },
    ]);
  });

  test("marking a wait_review, interrupted, or error session read expires pending outbox rows without clearing session status", async () => {
    const statuses = ["wait_review", "interrupted", "error"] as const;

    for (const status of statuses) {
      const sessionId = `session-read-${status}`;
      await seedTurn({
        sessionId,
        status,
        text: "",
        turnId: `turn-read-${status}`,
      });
      await store.recordOutboxItem({
        kind: status,
        runId: `run-read-${status}`,
        sessionId,
        turnId: `turn-read-${status}`,
      });

      const updated = await store.markSessionRead(sessionId);
      const sessionRow = await store.getSessionById(sessionId);
      const [outboxRow] = await db
        .select()
        .from(outbox_item_table)
        .where(eq(outbox_item_table.sessionId, sessionId));

      expect({
        expired: outboxRow?.expiredAt instanceof Date,
        status: sessionRow?.status,
        updated,
      }).toStrictEqual({
        expired: true,
        status,
        updated: 1,
      });
    }
  });

  test("marking a session read retires its pending outbox rows", async () => {
    await seedTurn({
      sessionId: "session-seen",
      text: "done",
      turnId: "turn-seen",
    });
    await store.recordOutboxItem({
      kind: "done",
      runId: "run-seen",
      sessionId: "session-seen",
      turnId: "turn-seen",
    });

    await store.markSessionRead("session-seen");

    const [row] = await db
      .select()
      .from(outbox_item_table)
      .where(eq(outbox_item_table.sessionId, "session-seen"));

    // 人已经在会话记录里看到了：这一行不能再弹。回执与过期是两件事，这里只写过期。
    expect(row?.expiredAt).toBeInstanceOf(Date);
    expect(row?.deliveredAt).toBeNull();
  });

  test("a read that changes no status leaves pending rows alone", async () => {
    await seedTurn({
      sessionId: "session-running",
      status: "running",
      text: "still working",
      turnId: "turn-running",
    });
    await store.recordOutboxItem({
      kind: "done",
      runId: "run-running",
      sessionId: "session-running",
      turnId: "turn-running",
    });

    const updated = await store.markSessionRead("session-running");

    const [row] = await db
      .select()
      .from(outbox_item_table)
      .where(eq(outbox_item_table.sessionId, "session-running"));

    // 没从 `done` 走回 `idle`，就什么都没发生：正在跑的会话不能被读掉。
    expect(updated).toBe(0);
    expect(row?.expiredAt).toBeNull();
  });

  test("a row inside the race window waits for the next sweep", async () => {
    await seedTurn({
      sessionId: "session-race",
      text: "done",
      turnId: "turn-race",
    });
    await store.recordOutboxItem({
      kind: "done",
      runId: "run-race",
      sessionId: "session-race",
      turnId: "turn-race",
    });

    const [row] = await db
      .select()
      .from(outbox_item_table)
      .where(eq(outbox_item_table.sessionId, "session-race"));

    // 到达时刻是毫秒：截止线早于它就不会被取走。
    expect(row?.createdAt).toBeInstanceOf(Date);

    const candidates = await store.listOutboxCandidates({
      before: (row?.createdAt?.getTime() ?? 0) - 1,
      limit: 10,
      since: 0,
    });

    expect(
      candidates.some((candidate) => candidate.sessionId === "session-race")
    ).toBeFalsy();
  });

  test("stamps expiry with the moment it gave up, not the deadline", async () => {
    await seedTurn({
      sessionId: "session-expire",
      text: "done",
      turnId: "turn-expire",
    });
    await store.recordOutboxItem({
      kind: "done",
      runId: "run-expire",
      sessionId: "session-expire",
      turnId: "turn-expire",
    });

    const now = Date.now();
    const deadline = now - 600_000;

    // 只有「早于截止线到达」的行才会过期：把这一行退到十分钟以前。
    await db
      .update(outbox_item_table)
      .set({ createdAt: new Date(deadline - 1000) })
      .where(eq(outbox_item_table.sessionId, "session-expire"));

    await store.expireOutboxBefore({ deadline, now });

    const [row] = await db
      .select()
      .from(outbox_item_table)
      .where(eq(outbox_item_table.sessionId, "session-expire"));

    expect(row?.expiredAt?.getTime()).toBeGreaterThan(deadline);
    expect(row?.deliveredAt).toBeNull();
  });

  test("records one row per run when the same run is recorded twice", async () => {
    await seedTurn({
      sessionId: "session-twice",
      text: "done",
      turnId: "turn-twice",
    });
    await store.recordOutboxItem({
      kind: "done",
      runId: "run-twice",
      sessionId: "session-twice",
      turnId: "turn-twice",
    });
    await store.recordOutboxItem({
      kind: "done",
      runId: "run-twice",
      sessionId: "session-twice",
      turnId: "turn-twice",
    });

    const rows = await db
      .select()
      .from(outbox_item_table)
      .where(eq(outbox_item_table.sessionId, "session-twice"));

    expect(rows).toHaveLength(1);
    expect(rows[0]?.expiredAt).toBeNull();
  });

  test("retires a legacy pending row with null runId when a new Run records an item", async () => {
    await seedTurn({
      sessionId: "session-legacy-null",
      status: "done",
      text: "done",
      turnId: "turn-legacy-null",
    });
    // Direct insert is required to simulate a pre-0044 row whose `run_id` is NULL.
    await db.insert(outbox_item_table).values({
      createdAt: new Date(NOW),
      kind: "done",
      runId: null,
      sessionId: "session-legacy-null",
      turnId: "turn-legacy-old",
    });

    await store.recordOutboxItem({
      kind: "done",
      runId: "run-new",
      sessionId: "session-legacy-null",
      turnId: "turn-legacy-null",
    });

    const rows = await db
      .select()
      .from(outbox_item_table)
      .where(eq(outbox_item_table.sessionId, "session-legacy-null"));

    expect(
      rows.map((row) => ({
        expired: row.expiredAt !== null,
        runId: row.runId,
      }))
    ).toStrictEqual([
      { expired: true, runId: null },
      { expired: false, runId: "run-new" },
    ]);
  });

  test("counts the rows that are neither delivered nor expired", async () => {
    // 前面几条用例各自留了待投的行，所以这里只断言增减，不咬死总数。
    await seedTurn({
      sessionId: "session-count",
      text: "done",
      turnId: "turn-count",
    });
    const before = await store.countPendingOutbox();

    await store.recordOutboxItem({
      kind: "done",
      runId: "run-count",
      sessionId: "session-count",
      turnId: "turn-count",
    });
    await expect(store.countPendingOutbox()).resolves.toBe(before + 1);

    const [row] = await db
      .select()
      .from(outbox_item_table)
      .where(eq(outbox_item_table.sessionId, "session-count"));

    if (!row) {
      throw new Error("the row was not recorded");
    }

    // 盖上回执之后它就不算等着了；只读状态报的就是这个数。
    await store.markOutboxDelivered([row.id], Date.now());
    await expect(store.countPendingOutbox()).resolves.toBe(before);
  });
});
