import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import type { Database } from "@workspace/db";
import { turn_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createSessionEventLog } from "../../src/storage/event-log";
import { EVENT_LOG_FILE } from "../../src/storage/event-log/codec";
import { createSessionLocks } from "../../src/storage/session-lock";
import { SQLiteStore } from "../../src/storage/sqlite-store";
import { openTestStore } from "../helpers";
import type { TestStore } from "../helpers";
import { userTurn } from "../helpers/compaction-fixtures";

let opened: TestStore;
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
    opened = await openTestStore("aify-store-maintenance-");
    ({ db } = opened);
    ({ store } = opened);
  });

  afterEach(() => {
    opened.close();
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

  test("reconcileInterruptedEventLogs keeps going past an unreadable session log", async () => {
    const sessionsDir = path.join(opened.dir, "sessions");
    const jsonlStore = new SQLiteStore(opened.db, {
      eventLog: createSessionEventLog({
        db: opened.db,
        settings: { backend: "jsonl", compressIdleDays: 0 },
        sessionDirOf: (sessionId) => path.join(sessionsDir, sessionId),
        locks: createSessionLocks(),
      }),
    });
    await jsonlStore.saveSession({
      id: "s-broken",
      title: "Broken",
      metadata: {},
      kind: "main",
    });
    await jsonlStore.saveTurn({
      id: "t-broken",
      sessionId: "s-broken",
      type: "user",
      createdAt: new Date(1),
      content: userTurn("t-broken", "broken log"),
    });
    await jsonlStore.setActiveStream("s-broken", "stream-broken", {
      recordActivity: false,
    });
    await jsonlStore.saveSession({
      id: "s-good",
      title: "Good",
      metadata: {},
      kind: "main",
    });
    await jsonlStore.saveTurn({
      id: "t-good",
      sessionId: "s-good",
      type: "user",
      createdAt: new Date(1),
      content: userTurn("t-good", "good log"),
    });
    await jsonlStore.setActiveStream("s-good", "stream-good", {
      recordActivity: false,
    });

    await db.delete(turn_table).where(eq(turn_table.sessionId, "s-broken"));
    await db.delete(turn_table).where(eq(turn_table.sessionId, "s-good"));

    // A directory where the hot log file belongs makes the read fail with an
    // error that no parser can turn into an empty record.
    const brokenLog = path.join(sessionsDir, "s-broken", EVENT_LOG_FILE);
    rmSync(brokenLog, { force: true });
    mkdirSync(brokenLog, { recursive: true });

    const written = await jsonlStore.reconcileInterruptedEventLogs();

    expect({
      written,
      broken: await turnIdsOf("s-broken"),
      good: await turnIdsOf("s-good"),
    }).toStrictEqual({
      written: 1,
      broken: [],
      good: ["t-good"],
    });
  });
});
