import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Database } from "@workspace/db";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { MemoryLifecycleEvent } from "../../src/memory/adapter";
import { SQLiteStore } from "../../src/storage/sqlite-store";
import { userTurn } from "../helpers/compaction-fixtures";

let directory: string;
let db: Database;
let store: SQLiteStore;

async function saveTurn(
  sessionId: string,
  id: string,
  text: string,
  parentId: string | null = null
): Promise<void> {
  await store.saveTurn({
    id,
    sessionId,
    type: "user",
    parentId,
    createdAt: new Date(1),
    content: userTurn(id, text),
  });
}

describe("session lifecycle events", () => {
  beforeEach(async () => {
    directory = mkdtempSync(path.join(tmpdir(), "aify-lifecycle-events-"));
    db = createDb({ url: `file:${path.join(directory, "test.db")}` });
    await migrateDb(db);
  });

  afterEach(() => {
    closeDb(db);
    rmSync(directory, { force: true, recursive: true });
  });

  test("reports fork, idle, promote, and delete writes and skips no-op writes", async () => {
    const events: MemoryLifecycleEvent[] = [];
    // Every listener reads the row back at event time, so the assertion fails
    // if an event is emitted before its write lands.
    const observed: unknown[] = [];
    store = new SQLiteStore(db, {
      onMemoryLifecycleEvent: async (event) => {
        events.push(event);
        switch (event.type) {
          case "session.forked": {
            const row = await store.getSessionById(event.sessionId);
            const turns = await store.getBranchTurns(event.sessionId);
            observed.push({
              type: event.type,
              sessionExists: row !== null,
              branchTurns: turns.length,
            });
            break;
          }
          case "session.idle": {
            const row = await store.getSessionById(event.sessionId);
            observed.push({
              type: event.type,
              sessionExists: row !== null,
              activeStreamId: row?.activeStreamId,
            });
            break;
          }
          case "session.promoted": {
            const row = await store.getSessionById(event.sessionId);
            observed.push({
              type: event.type,
              sessionExists: row !== null,
              kind: row?.kind,
            });
            break;
          }
          case "session.deleted": {
            const row = await store.getSessionById(event.sessionId);
            observed.push({
              type: event.type,
              sessionExists: row !== null,
            });
            break;
          }
          case "session.pre_compact": {
            break;
          }
          default: {
            break;
          }
        }
      },
    });

    await store.saveSession({
      id: "s-parent",
      title: "Parent",
      metadata: {},
      kind: "main",
    });
    await saveTurn("s-parent", "u1", "first");
    await saveTurn("s-parent", "u2", "second", "u1");

    await store.saveSession({
      id: "s-side",
      title: "Side",
      metadata: {},
      kind: "side",
      parentSessionId: "s-parent",
      forkedFromSessionId: "s-parent",
      activeHeadId: "u2",
    });

    await store.setActiveStream("s-side", "stream-1", {
      recordActivity: false,
    });
    const wrongStream = await store.clearActiveStream(
      "s-side",
      "other-stream",
      "done",
      { recordActivity: false }
    );
    const cleared = await store.clearActiveStream(
      "s-side",
      "stream-1",
      "done",
      { recordActivity: false }
    );

    await saveTurn("s-side", "u3", "own", "u2");
    const promoted = await store.promoteSession("s-side");
    const promotedAgain = await store.promoteSession("s-side");

    const deleted = await store.deleteSession("s-parent", new Date());
    const deletedAgain = await store.deleteSession("s-parent", new Date());

    expect({
      wrongStream,
      cleared,
      promoted,
      promotedAgain,
      deleted,
      deletedAgain,
      events,
      observed,
    }).toStrictEqual({
      wrongStream: 0,
      cleared: 1,
      promoted: 1,
      promotedAgain: 0,
      deleted: { removed: true, sessionIds: ["s-parent"] },
      deletedAgain: { removed: false, sessionIds: [] },
      events: [
        {
          type: "session.forked",
          sessionId: "s-side",
          parentSessionId: "s-parent",
          forkTurnSeq: 2,
        },
        { type: "session.idle", sessionId: "s-side" },
        { type: "session.promoted", sessionId: "s-side", forkTurnSeq: 2 },
        { type: "session.deleted", sessionId: "s-parent" },
      ],
      observed: [
        { type: "session.forked", sessionExists: true, branchTurns: 2 },
        {
          type: "session.idle",
          sessionExists: true,
          activeStreamId: null,
        },
        { type: "session.promoted", sessionExists: true, kind: "main" },
        { type: "session.deleted", sessionExists: false },
      ],
    });
  });

  test("a failing lifecycle listener does not fail the session write", async () => {
    const seen: string[] = [];
    store = new SQLiteStore(db, {
      onMemoryLifecycleEvent: (event) => {
        seen.push(event.type);
        throw new Error("memory adapter unavailable");
      },
    });

    await store.saveSession({
      id: "s-fail",
      title: "Fail",
      metadata: {},
      kind: "main",
    });
    await store.setActiveStream("s-fail", "stream-1", {
      recordActivity: false,
    });

    await expect(
      store.clearActiveStream("s-fail", "stream-1", "done", {
        recordActivity: false,
      })
    ).resolves.toBe(1);
    expect(seen).toStrictEqual(["session.idle"]);
  });
});
