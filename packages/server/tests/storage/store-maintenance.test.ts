import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Database } from "@workspace/db";
import { closeDb, createDb, migrateDb, turn_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { SQLiteStore } from "../../src/storage/sqlite-store";
import { userTurn } from "../helpers/compaction-fixtures";

let directory: string;
let db: Database;
let store: SQLiteStore;

async function saveMainSession(id: string): Promise<void> {
  await store.saveSession({ id, title: id, metadata: {}, kind: "main" });
}

async function saveTurn(
  sessionId: string,
  id: string,
  text: string
): Promise<void> {
  await store.saveTurn({
    id,
    sessionId,
    type: "user",
    createdAt: new Date(1),
    content: userTurn(id, text),
  });
}

const turnIdsOf = async (sessionId: string): Promise<string[]> => {
  const rows = await db
    .select({ turnId: turn_table.turnId })
    .from(turn_table)
    .where(eq(turn_table.sessionId, sessionId));
  return rows.map((row) => row.turnId);
};

describe("store maintenance passes", () => {
  beforeEach(async () => {
    directory = mkdtempSync(path.join(tmpdir(), "aify-store-maintenance-"));
    db = createDb({ url: `file:${path.join(directory, "test.db")}` });
    await migrateDb(db);
    store = new SQLiteStore(db);
  });

  afterEach(() => {
    closeDb(db);
    rmSync(directory, { force: true, recursive: true });
  });

  test("reconcileInterruptedEventLogs restores rows of sessions with an active stream only", async () => {
    await saveMainSession("s-active");
    await saveTurn("s-active", "t-active", "the active session");
    await store.setActiveStream("s-active", "stream-1", {
      recordActivity: false,
    });

    await saveMainSession("s-idle");
    await saveTurn("s-idle", "t-idle", "the idle session");

    // No store call leaves a turn row behind its record; deleting the rows
    // directly is the only way to set the state recovery reads.
    await db.delete(turn_table).where(eq(turn_table.sessionId, "s-active"));
    await db.delete(turn_table).where(eq(turn_table.sessionId, "s-idle"));

    const written = await store.reconcileInterruptedEventLogs();

    expect({
      written,
      active: await turnIdsOf("s-active"),
      idle: await turnIdsOf("s-idle"),
    }).toStrictEqual({
      written: 1,
      active: ["t-active"],
      idle: [],
    });
  });
});
