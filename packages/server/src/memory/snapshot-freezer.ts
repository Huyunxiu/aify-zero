/**
 * Host-level Memory Snapshot freezer over `session_memory_state`.
 *
 * Freezing only the priority-110 tail block preserves the provider prefix cache
 * across consecutive Runs in one session while allowing earlier sections
 * (such as Approval Policy at -5) to render live. When an upstream prefix
 * change already invalidates the cache, or after an idle timeout, the freezer
 * refreshes the snapshot at zero extra cache penalty.
 *
 * @module
 */

import { MEMORY_SNAPSHOT_IDLE_REFRESH_MS } from "@workspace/agent-client";
import type { MemorySnapshotBreakdown } from "@workspace/agent-client";
import type { Database } from "@workspace/db";
import { session_memory_state_table } from "@workspace/db";
import { eq } from "drizzle-orm";

export interface BuiltMemorySnapshot {
  readonly text: string | null;
  readonly breakdown: MemorySnapshotBreakdown;
}

export interface ResolveFrozenSnapshotInput {
  readonly sessionId: string;
  readonly parentSessionId?: string;
  readonly inheritParent?: boolean;
  readonly prefixDigest: string;
  readonly buildFresh: () => Promise<BuiltMemorySnapshot> | BuiltMemorySnapshot;
  readonly idleRefreshMs?: number;
}

export interface FrozenSnapshotResult {
  readonly text: string | null;
  readonly breakdown: MemorySnapshotBreakdown;
  readonly reused: boolean;
}

const EMPTY_BREAKDOWN: MemorySnapshotBreakdown = {
  operatorTokens: 0,
  botTokens: 0,
  projectTokens: 0,
};

/** Create a reusable snapshot freezer and watermark store bound to one DB. */
export function createMemorySnapshotFreezer(
  db: Database,
  options?: { now?: () => number }
) {
  const now = options?.now ?? Date.now;

  const getRow = async (sessionId: string) => {
    const [row] = await db
      .select()
      .from(session_memory_state_table)
      .where(eq(session_memory_state_table.sessionId, sessionId))
      .limit(1);
    return row ?? null;
  };

  /** Resolve or refresh the frozen priority-110 snapshot for one session. */
  const resolveFrozenSnapshot = async (
    input: ResolveFrozenSnapshotInput
  ): Promise<FrozenSnapshotResult> => {
    const currentMs = now();
    const idleRefreshMs =
      input.idleRefreshMs ?? MEMORY_SNAPSHOT_IDLE_REFRESH_MS;

    const existing = await getRow(input.sessionId);
    const isReusable = (row: Awaited<ReturnType<typeof getRow>>): boolean =>
      row !== null &&
      row.snapshotFrozenAt !== null &&
      currentMs -
        (row.snapshotLastUsedAt?.getTime() ?? row.snapshotFrozenAt.getTime()) <
        idleRefreshMs &&
      row.snapshotPrefixDigest === input.prefixDigest;

    if (existing !== null && isReusable(existing)) {
      await db
        .update(session_memory_state_table)
        .set({ snapshotLastUsedAt: new Date(currentMs) })
        .where(eq(session_memory_state_table.sessionId, input.sessionId));

      return {
        text: existing.snapshotText ?? null,
        breakdown: existing.snapshotBreakdown ?? EMPTY_BREAKDOWN,
        reused: true,
      };
    }

    // Side Sessions and built-in Subagents reuse their parent session's frozen
    // snapshot so they stay aligned and share prefix-cache bytes with the host.
    if (input.inheritParent && input.parentSessionId !== undefined) {
      const parent = await getRow(input.parentSessionId);
      if (parent !== null && isReusable(parent)) {
        const breakdown = parent.snapshotBreakdown ?? EMPTY_BREAKDOWN;
        const stamp = new Date(currentMs);
        const snapshot = {
          snapshotText: parent.snapshotText ?? null,
          snapshotBreakdown: breakdown,
          snapshotPrefixDigest: input.prefixDigest,
          snapshotFrozenAt: stamp,
          snapshotLastUsedAt: stamp,
        };
        await db
          .insert(session_memory_state_table)
          .values({
            sessionId: input.sessionId,
            ...snapshot,
          })
          .onConflictDoUpdate({
            target: session_memory_state_table.sessionId,
            set: snapshot,
          });
        return {
          text: snapshot.snapshotText,
          breakdown,
          reused: true,
        };
      }
    }

    const fresh = await input.buildFresh();
    const stamp = new Date(currentMs);

    await db
      .insert(session_memory_state_table)
      .values({
        sessionId: input.sessionId,
        snapshotText: fresh.text,
        snapshotBreakdown: fresh.breakdown,
        snapshotPrefixDigest: input.prefixDigest,
        snapshotFrozenAt: stamp,
        snapshotLastUsedAt: stamp,
      })
      .onConflictDoUpdate({
        target: session_memory_state_table.sessionId,
        set: {
          snapshotText: fresh.text,
          snapshotBreakdown: fresh.breakdown,
          snapshotPrefixDigest: input.prefixDigest,
          snapshotFrozenAt: stamp,
          snapshotLastUsedAt: stamp,
        },
      });

    return {
      text: fresh.text,
      breakdown: fresh.breakdown,
      reused: false,
    };
  };

  /** Read the stored snapshot breakdown for Context Breakdown display. */
  const getBreakdown = async (
    sessionId: string
  ): Promise<MemorySnapshotBreakdown | null> => {
    const row = await getRow(sessionId);
    return row?.snapshotBreakdown ?? null;
  };

  /** Read the Dreaming turn watermark for one session (0 when never dreamed). */
  const getDreamedWatermark = async (sessionId: string): Promise<number> => {
    const row = await getRow(sessionId);
    return row?.dreamedUntilTurnSeq ?? 0;
  };

  /**
   * Initialize a session's Dreaming watermark (e.g. on Fork or Side Session
   * promotion) without lowering an already-higher watermark.
   */
  const initializeDreamedWatermark = async (
    sessionId: string,
    turnSeq: number
  ): Promise<void> => {
    await upsertDreamedWatermark(sessionId, turnSeq, false);
  };

  /** Advance one live session's Dreaming watermark monotonically. */
  const advanceDreamedWatermark = async (
    sessionId: string,
    turnSeq: number
  ): Promise<void> => {
    await upsertDreamedWatermark(sessionId, turnSeq, true);
  };

  const upsertDreamedWatermark = async (
    sessionId: string,
    turnSeq: number,
    requireLiveSession: boolean
  ): Promise<void> => {
    const clamped = Math.max(0, Math.floor(turnSeq));
    const liveGuard = requireLiveSession
      ? `where exists (
          select 1 from session
          where id = ? and deleted_at is null
        )`
      : "";
    await db.$client.execute({
      sql: `insert into session_memory_state (session_id, dreamed_until_turn_seq)
        select ?, ?
        ${liveGuard}
        on conflict(session_id) do update set
          dreamed_until_turn_seq = max(
            session_memory_state.dreamed_until_turn_seq,
            excluded.dreamed_until_turn_seq
          )`,
      args: requireLiveSession
        ? [sessionId, clamped, sessionId]
        : [sessionId, clamped],
    });
  };

  /** Delete state row for a removed session if needed. */
  const deleteSessionState = async (sessionId: string): Promise<void> => {
    await db
      .delete(session_memory_state_table)
      .where(eq(session_memory_state_table.sessionId, sessionId));
  };

  return {
    resolveFrozenSnapshot,
    getBreakdown,
    getDreamedWatermark,
    initializeDreamedWatermark,
    advanceDreamedWatermark,
    deleteSessionState,
  };
}

export type MemorySnapshotFreezer = ReturnType<
  typeof createMemorySnapshotFreezer
>;
