import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { closeDb, createDb, migrateDb, session_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createMemorySnapshotFreezer } from "../../src/memory/snapshot-freezer";

let tempDir: string;
let db: ReturnType<typeof createDb>;
let clockMs = 1_700_000_000_000;

describe("MemorySnapshotFreezer", () => {
  beforeEach(async () => {
    clockMs = 1_700_000_000_000;
    tempDir = mkdtempSync(path.join(tmpdir(), "aify-snapshot-freezer-"));
    db = createDb({ dataDir: tempDir });
    await migrateDb(db);
  });

  afterEach(() => {
    closeDb(db);
    rmSync(tempDir, { force: true, recursive: true });
  });

  test("freezes priority-110 snapshot across consecutive Runs within idle TTL", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    let version = 1;

    const first = await freezer.resolveFrozenSnapshot({
      sessionId: "sess-1",
      prefixDigest: "policy:edit|model:gpt",
      buildFresh: () => ({
        text: `snapshot-v${version}`,
        breakdown: { operatorTokens: 10, botTokens: 20, projectTokens: 30 },
      }),
    });
    expect(first.reused).toBeFalsy();
    expect(first.text).toBe("snapshot-v1");

    // Memory files evolve in the background; active session keeps frozen snapshot.
    version = 2;
    clockMs += 10 * 60 * 1000;

    const second = await freezer.resolveFrozenSnapshot({
      sessionId: "sess-1",
      prefixDigest: "policy:edit|model:gpt",
      buildFresh: () => ({
        text: `snapshot-v${version}`,
        breakdown: { operatorTokens: 40, botTokens: 50, projectTokens: 60 },
      }),
    });
    expect(second.reused).toBeTruthy();
    expect(second.text).toBe("snapshot-v1");
    await expect(freezer.getBreakdown("sess-1")).resolves.toStrictEqual({
      operatorTokens: 10,
      botTokens: 20,
      projectTokens: 30,
    });
  });

  test("free-rides a snapshot refresh when upstream prefixDigest changes (e.g. Approval Policy switch)", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    let version = 1;

    await freezer.resolveFrozenSnapshot({
      sessionId: "sess-1",
      prefixDigest: "policy:edit|model:gpt",
      buildFresh: () => ({
        text: `snapshot-v${version}`,
        breakdown: { operatorTokens: 10, botTokens: 0, projectTokens: 0 },
      }),
    });

    version = 2;
    clockMs += 30_000;

    const refreshed = await freezer.resolveFrozenSnapshot({
      sessionId: "sess-1",
      prefixDigest: "policy:auto|model:gpt",
      buildFresh: () => ({
        text: `snapshot-v${version}`,
        breakdown: { operatorTokens: 99, botTokens: 0, projectTokens: 0 },
      }),
    });
    expect(refreshed.reused).toBeFalsy();
    expect(refreshed.text).toBe("snapshot-v2");
  });

  test("refreshes frozen snapshot after idle TTL expires", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    let version = 1;

    await freezer.resolveFrozenSnapshot({
      sessionId: "sess-1",
      prefixDigest: "policy:edit",
      buildFresh: () => ({
        text: `snapshot-v${version}`,
        breakdown: { operatorTokens: 5, botTokens: 5, projectTokens: 0 },
      }),
    });

    version = 2;
    clockMs += 61 * 60 * 1000;

    const refreshed = await freezer.resolveFrozenSnapshot({
      sessionId: "sess-1",
      prefixDigest: "policy:edit",
      buildFresh: () => ({
        text: `snapshot-v${version}`,
        breakdown: { operatorTokens: 15, botTokens: 15, projectTokens: 0 },
      }),
    });
    expect(refreshed.reused).toBeFalsy();
    expect(refreshed.text).toBe("snapshot-v2");
  });

  test("inherits parent frozen snapshot for Side Sessions and built-in Subagents", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });

    await freezer.resolveFrozenSnapshot({
      sessionId: "host-1",
      prefixDigest: "policy:edit",
      buildFresh: () => ({
        text: "host-frozen-snapshot",
        breakdown: { operatorTokens: 12, botTokens: 8, projectTokens: 4 },
      }),
    });

    const child = await freezer.resolveFrozenSnapshot({
      sessionId: "side-1",
      parentSessionId: "host-1",
      inheritParent: true,
      prefixDigest: "policy:edit",
      buildFresh: () => ({
        text: "should-not-rebuild",
        breakdown: { operatorTokens: 999, botTokens: 0, projectTokens: 0 },
      }),
    });
    expect(child.reused).toBeTruthy();
    expect(child.text).toBe("host-frozen-snapshot");
    expect(child.breakdown).toStrictEqual({
      operatorTokens: 12,
      botTokens: 8,
      projectTokens: 4,
    });
    await expect(freezer.getBreakdown("side-1")).resolves.toStrictEqual({
      operatorTokens: 12,
      botTokens: 8,
      projectTokens: 4,
    });
  });

  test("keeps an inherited snapshot frozen until the child's own idle TTL expires", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    let version = 1;
    const build = () => ({
      text: `snapshot-v${version}`,
      breakdown: { operatorTokens: 1, botTokens: 1, projectTokens: 1 },
    });

    await freezer.resolveFrozenSnapshot({
      sessionId: "host-inherited",
      prefixDigest: "policy:edit",
      buildFresh: build,
    });
    clockMs += 10 * 60 * 1000;
    const first = await freezer.resolveFrozenSnapshot({
      sessionId: "side-inherited",
      parentSessionId: "host-inherited",
      inheritParent: true,
      prefixDigest: "policy:edit",
      buildFresh: build,
    });

    clockMs += 51 * 60 * 1000;
    version = 2;
    await freezer.resolveFrozenSnapshot({
      sessionId: "host-inherited",
      prefixDigest: "policy:edit",
      buildFresh: build,
    });
    clockMs += 60 * 1000;
    const active = await freezer.resolveFrozenSnapshot({
      sessionId: "side-inherited",
      parentSessionId: "host-inherited",
      inheritParent: true,
      prefixDigest: "policy:edit",
      buildFresh: build,
    });

    expect([first, active]).toMatchObject([
      { reused: true, text: "snapshot-v1" },
      { reused: true, text: "snapshot-v1" },
    ]);

    clockMs += 61 * 60 * 1000;
    const refreshed = await freezer.resolveFrozenSnapshot({
      sessionId: "side-inherited",
      parentSessionId: "host-inherited",
      inheritParent: true,
      prefixDigest: "policy:edit",
      buildFresh: build,
    });
    expect(refreshed).toMatchObject({
      reused: false,
      text: "snapshot-v2",
    });
  });

  test("does not inherit an expired parent snapshot", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });

    await freezer.resolveFrozenSnapshot({
      sessionId: "host-expired",
      prefixDigest: "policy:edit",
      buildFresh: () => ({
        text: "old",
        breakdown: { operatorTokens: 1, botTokens: 1, projectTokens: 1 },
      }),
    });
    clockMs += 61 * 60 * 1000;

    const child = await freezer.resolveFrozenSnapshot({
      sessionId: "side-expired",
      parentSessionId: "host-expired",
      inheritParent: true,
      prefixDigest: "policy:edit",
      buildFresh: () => ({
        text: "fresh",
        breakdown: { operatorTokens: 2, botTokens: 2, projectTokens: 2 },
      }),
    });

    expect(child.reused).toBeFalsy();
    expect(child.text).toBe("fresh");
  });

  test("does not inherit a snapshot whose upstream prefix changed", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });

    await freezer.resolveFrozenSnapshot({
      sessionId: "host-digest",
      prefixDigest: "policy:edit",
      buildFresh: () => ({
        text: "old",
        breakdown: { operatorTokens: 1, botTokens: 1, projectTokens: 1 },
      }),
    });

    const child = await freezer.resolveFrozenSnapshot({
      sessionId: "side-digest",
      parentSessionId: "host-digest",
      inheritParent: true,
      prefixDigest: "policy:auto",
      buildFresh: () => ({
        text: "fresh",
        breakdown: { operatorTokens: 2, botTokens: 2, projectTokens: 2 },
      }),
    });

    expect(child.reused).toBeFalsy();
    expect(child.text).toBe("fresh");
  });

  test("initializes and advances dreamed watermark monotonically", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });

    const before = await freezer.getDreamedWatermark("fork-1");
    await freezer.initializeDreamedWatermark("fork-1", 12);
    const initialized = await freezer.getDreamedWatermark("fork-1");

    // Lower initialization cannot regress an existing watermark.
    await freezer.initializeDreamedWatermark("fork-1", 5);
    const afterLower = await freezer.getDreamedWatermark("fork-1");
    expect([before, initialized, afterLower]).toStrictEqual([0, 12, 12]);

    await db.insert(session_table).values({ id: "fork-1", title: "Fork" });
    const [fork] = await db
      .select({ id: session_table.id })
      .from(session_table)
      .where(eq(session_table.id, "fork-1"));
    expect(fork).toStrictEqual({ id: "fork-1" });
    await freezer.advanceDreamedWatermark("fork-1", 19);
    await expect(freezer.getDreamedWatermark("fork-1")).resolves.toBe(19);

    await Promise.all([
      freezer.advanceDreamedWatermark("fork-1", 7),
      freezer.advanceDreamedWatermark("fork-1", 24),
    ]);
    await expect(freezer.getDreamedWatermark("fork-1")).resolves.toBe(24);
  });

  test("does not recreate state for a deleted session", async () => {
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    await db.insert(session_table).values({
      id: "gone-1",
      title: "Gone",
      deletedAt: new Date(clockMs),
    });

    await freezer.advanceDreamedWatermark("gone-1", 7);

    await expect(freezer.getDreamedWatermark("gone-1")).resolves.toBe(0);
  });
});
