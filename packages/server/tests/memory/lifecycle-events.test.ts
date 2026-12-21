import { afterEach, describe, expect, test } from "vitest";

import type { MemoryLifecycleEvent } from "../../src/memory/adapter";
import type { SQLiteStore } from "../../src/storage/sqlite-store";
import { openTestStore } from "../helpers";
import type { TestStore } from "../helpers";
import { userTurn } from "../helpers/compaction-fixtures";

let opened: TestStore | undefined;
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
  afterEach(() => {
    opened?.close();
    opened = undefined;
  });

  test("reports fork, idle, promote, and delete writes and skips no-op writes", async () => {
    const events: MemoryLifecycleEvent[] = [];
    // Every listener reads the row back at event time, so the assertion fails
    // if an event is emitted before its write lands.
    const observed: unknown[] = [];
    opened = await openTestStore("aify-lifecycle-events-", {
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
    ({ store } = opened);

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

  test("a failing lifecycle listener does not fail any session write", async () => {
    const seen: string[] = [];
    opened = await openTestStore("aify-lifecycle-events-", {
      onMemoryLifecycleEvent: (event) => {
        seen.push(event.type);
        throw new Error("memory adapter unavailable");
      },
    });
    ({ store } = opened);

    await store.saveSession({
      id: "s-parent",
      title: "Parent",
      metadata: {},
      kind: "main",
    });
    await saveTurn("s-parent", "u1", "first");
    const forked = await store.saveSession({
      id: "s-fork",
      title: "Fork",
      metadata: {},
      kind: "side",
      parentSessionId: "s-parent",
      forkedFromSessionId: "s-parent",
      activeHeadId: "u1",
    });
    const promoted = await store.promoteSession("s-fork");
    await store.setActiveStream("s-fork", "stream-1", {
      recordActivity: false,
    });
    const cleared = await store.clearActiveStream(
      "s-fork",
      "stream-1",
      "done",
      { recordActivity: false }
    );
    const deleted = await store.deleteSession("s-fork", new Date());

    expect({ forked, promoted, cleared, deleted, seen }).toStrictEqual({
      forked: true,
      promoted: 1,
      cleared: 1,
      deleted: { removed: true, sessionIds: ["s-fork"] },
      seen: [
        "session.forked",
        "session.promoted",
        "session.idle",
        "session.deleted",
      ],
    });
  });
});
