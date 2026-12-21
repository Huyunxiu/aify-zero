import { session_memory_state_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";

import { createTestServer } from "../helpers";
import type { TestServer } from "../helpers";
import { userTurn } from "../helpers/compaction-fixtures";

let server: TestServer | undefined;

const watermarkOf = async (
  opened: TestServer,
  sessionId: string
): Promise<number> => {
  const [row] = await opened.db
    .select({ watermark: session_memory_state_table.dreamedUntilTurnSeq })
    .from(session_memory_state_table)
    .where(eq(session_memory_state_table.sessionId, sessionId));
  return row?.watermark ?? 0;
};

describe("runtime memory lifecycle wiring", () => {
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  test("initializes Dreaming watermarks through the runtime store for fork and promote", async () => {
    const opened = await createTestServer("aify-runtime-lifecycle-");
    server = opened;
    const { store } = opened.runtime;
    await store.saveSession({
      id: "s-parent",
      title: "Parent",
      metadata: {},
      kind: "main",
      activeHeadId: "u2",
    });
    await store.saveTurn({
      id: "u1",
      sessionId: "s-parent",
      type: "user",
      parentId: null,
      createdAt: new Date(1),
      content: userTurn("u1", "first"),
    });
    await store.saveTurn({
      id: "u2",
      sessionId: "s-parent",
      type: "user",
      parentId: "u1",
      createdAt: new Date(2),
      content: userTurn("u2", "second"),
    });

    await store.saveSession({
      id: "s-fork",
      title: "Fork",
      metadata: {},
      kind: "side",
      parentSessionId: "s-parent",
      forkedFromSessionId: "s-parent",
      activeHeadId: "u2",
    });
    await store.saveSession({
      id: "s-side",
      title: "Side",
      metadata: {},
      kind: "side",
      parentSessionId: "s-parent",
      forkedFromSessionId: "s-parent",
      activeHeadId: "u2",
    });
    await store.saveTurn({
      id: "u3",
      sessionId: "s-side",
      type: "user",
      parentId: "u2",
      createdAt: new Date(3),
      content: userTurn("u3", "own"),
    });
    const promoted = await store.promoteSession("s-side");

    expect({
      promoted,
      forkWatermark: await watermarkOf(opened, "s-fork"),
      promotedWatermark: await watermarkOf(opened, "s-side"),
    }).toStrictEqual({
      promoted: 1,
      forkWatermark: 2,
      promotedWatermark: 2,
    });
  });
});
