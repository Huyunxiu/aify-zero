/**
 * The delete of a session is one transaction.
 *
 * Delete Session marks the session row and clears three queues: inbox items, timers, and
 * outbox items. A failure in the middle must leave all four as they were. The second test
 * proves the same transaction clears them when it completes.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { closeDb, createDb, migrateDb, timer_table } from "@workspace/db";
import type { Database } from "@workspace/db";
import { getTableName, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { SQLiteStore } from "../../src/storage/sqlite-store.js";
import { userTurn } from "../helpers/compaction-fixtures.js";

let dir: string;
let db: Database;
let store: SQLiteStore;

const BLOCK = "block_timer_delete";
const NOW = 1_700_000_000_000;
const payload = {
  model: { providerId: "test-provider", modelId: "test-model" },
};

const blockDeletes = async (): Promise<void> => {
  await db.run(
    sql.raw(
      `CREATE TRIGGER ${BLOCK} BEFORE DELETE ON "${getTableName(timer_table)}" BEGIN SELECT RAISE(ABORT, 'timer delete blocked'); END;`
    )
  );
};

const unblockDeletes = async (): Promise<void> => {
  await db.run(sql.raw(`DROP TRIGGER IF EXISTS ${BLOCK}`));
};

/** One session with one row in each of the three queues that the delete clears. */
async function seed(sessionId: string): Promise<void> {
  await store.saveSession({
    id: sessionId,
    title: sessionId,
    metadata: {},
    status: "done",
  } as Parameters<SQLiteStore["saveSession"]>[0]);

  await store.insertInboxItem({
    sessionId,
    kind: "user-message",
    dedupeKey: `${sessionId}-item`,
    deliverAt: "run-boundary",
    content: userTurn(`${sessionId}-turn`, "queued"),
    payload,
  });

  await store.insertTimer({
    sessionId,
    toolCallId: `${sessionId}-call`,
    note: "later",
    dueAt: NOW + 60_000,
    payload,
  });

  await store.recordOutboxItem({
    kind: "done",
    runId: `${sessionId}-run`,
    sessionId,
    turnId: `${sessionId}-turn`,
  });
}

describe("the delete of a session", () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aify-atomic-"));
    db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);
    store = new SQLiteStore(db);
  });

  afterAll(() => {
    closeDb(db);
    rmSync(dir, { recursive: true, force: true });
  });

  test("rolls back the whole cascade when one delete fails", async () => {
    const session = "session-atomic-fail";
    await seed(session);
    const pending = await store.countPendingOutbox();
    await blockDeletes();

    try {
      // Drizzle wraps the driver error, so the test asserts the rejection and then
      // reads the rows back: the rollback is the fact under test.
      await expect(store.deleteSession(session, new Date(NOW))).rejects.toThrow(
        /delete from "timer"/u
      );
    } finally {
      await unblockDeletes();
    }

    const row = await store.findSessionRow(session);
    expect(row?.deletedAt).toBeNull();
    await expect(store.listInboxItems(session)).resolves.toHaveLength(1);
    await expect(store.listTimers(session)).resolves.toHaveLength(1);
    await expect(store.countPendingOutbox()).resolves.toBe(pending);
  });

  test("marks the session and clears the three queues", async () => {
    const session = "session-atomic-ok";
    await seed(session);
    const pending = await store.countPendingOutbox();

    const result = await store.deleteSession(session, new Date(NOW));

    expect(result).toStrictEqual({ removed: true, sessionIds: [session] });
    const row = await store.findSessionRow(session);
    expect(row?.deletedAt?.getTime()).toBe(NOW);
    await expect(store.listInboxItems(session)).resolves.toStrictEqual([]);
    await expect(store.listTimers(session)).resolves.toStrictEqual([]);
    await expect(store.countPendingOutbox()).resolves.toBe(pending - 1);
  });
});
