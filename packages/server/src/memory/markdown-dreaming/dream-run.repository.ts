/**
 * Persistence queries for Dreaming audit runs and idle session discovery.
 *
 * @module
 */

import type {
  MemoryDreamRun,
  MemoryDreamRunScope,
  MemoryDreamStatus,
  MemoryDreamTrigger,
  MemoryDreamUsage,
  MemoryScope,
} from "@workspace/agent-client";
import type { Database, MemoryDreamRunModel } from "@workspace/db";
import { memory_dream_run_table, session_table } from "@workspace/db";
import { and, asc, desc, eq, isNull, lte, notInArray } from "drizzle-orm";

function toDreamRun(row: MemoryDreamRunModel): MemoryDreamRun {
  return {
    id: row.id,
    scope: row.scope,
    scopeId: row.scopeId,
    trigger: row.trigger,
    status: row.status,
    sessionIds: row.sessionIds,
    changedFiles: row.changedFiles,
    modelProviderId: row.modelProviderId,
    modelId: row.modelId,
    summary: row.summary,
    usage: row.usage,
    error: row.error,
    startedAt: row.startedAt.getTime(),
    finishedAt: row.finishedAt?.getTime() ?? null,
  };
}

export interface DreamCandidateSession {
  readonly id: string;
  readonly botId: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly updatedAt: Date;
}

/** Create the Dreaming run repository bound to an explicit database handle. */
export function createDreamRunRepository(db: Database) {
  const create = async (input: {
    scope: MemoryDreamRunScope;
    scopeId: string;
    trigger: MemoryDreamTrigger;
    sessionIds: string[];
    modelProviderId?: string | null;
    modelId?: string | null;
    startedAt?: Date;
  }): Promise<MemoryDreamRun> => {
    const [row] = await db
      .insert(memory_dream_run_table)
      .values({
        scope: input.scope,
        scopeId: input.scopeId,
        trigger: input.trigger,
        status: "running",
        sessionIds: input.sessionIds,
        modelProviderId: input.modelProviderId ?? null,
        modelId: input.modelId ?? null,
        startedAt: input.startedAt ?? new Date(),
      })
      .returning();

    if (row === undefined) {
      throw new Error("Failed to insert memory_dream_run row.");
    }
    return toDreamRun(row);
  };

  const finish = async (
    id: string,
    patch: {
      status: Exclude<MemoryDreamStatus, "running">;
      changedFiles?: string[];
      modelProviderId?: string | null;
      modelId?: string | null;
      usage?: MemoryDreamUsage | null;
      summary?: string | null;
      error?: string | null;
      finishedAt?: Date;
    }
  ): Promise<MemoryDreamRun | null> => {
    const [row] = await db
      .update(memory_dream_run_table)
      .set({
        status: patch.status,
        ...(patch.changedFiles === undefined
          ? {}
          : { changedFiles: patch.changedFiles }),
        ...(patch.modelProviderId === undefined
          ? {}
          : { modelProviderId: patch.modelProviderId }),
        ...(patch.modelId === undefined ? {} : { modelId: patch.modelId }),
        ...(patch.usage === undefined ? {} : { usage: patch.usage }),
        ...(patch.summary === undefined ? {} : { summary: patch.summary }),
        ...(patch.error === undefined ? {} : { error: patch.error }),
        finishedAt: patch.finishedAt ?? new Date(),
      })
      .where(eq(memory_dream_run_table.id, id))
      .returning();

    return row === undefined ? null : toDreamRun(row);
  };

  const list = async (input?: {
    scope?: MemoryScope;
    scopeId?: string;
    limit?: number;
  }): Promise<MemoryDreamRun[]> => {
    const conditions = [];
    if (input?.scope !== undefined) {
      conditions.push(eq(memory_dream_run_table.scope, input.scope));
    }
    if (input?.scopeId !== undefined) {
      conditions.push(eq(memory_dream_run_table.scopeId, input.scopeId));
    }

    const query = db
      .select()
      .from(memory_dream_run_table)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(memory_dream_run_table.startedAt))
      .limit(input?.limit ?? 20);

    const rows = await query;
    return rows.map(toDreamRun);
  };

  /** Close runs left `running` by a process that stopped before finishing. */
  const failRunning = async (finishedAt: Date): Promise<number> => {
    const rows = await db
      .update(memory_dream_run_table)
      .set({
        status: "failed",
        error: "Dreaming was interrupted.",
        finishedAt,
      })
      .where(eq(memory_dream_run_table.status, "running"))
      .returning({ id: memory_dream_run_table.id });
    return rows.length;
  };

  const listIdleMainSessions = async (input: {
    idleBeforeMs: number;
    limit?: number;
  }): Promise<DreamCandidateSession[]> =>
    await db
      .select({
        id: session_table.id,
        botId: session_table.botId,
        projectId: session_table.projectId,
        title: session_table.title,
        updatedAt: session_table.updatedAt,
      })
      .from(session_table)
      .where(
        and(
          eq(session_table.kind, "main"),
          isNull(session_table.deletedAt),
          isNull(session_table.activeStreamId),
          notInArray(session_table.status, ["running", "wait_review"]),
          lte(session_table.updatedAt, new Date(input.idleBeforeMs))
        )
      )
      .orderBy(asc(session_table.updatedAt))
      .limit(input.limit ?? 200);

  const listManualMainSessions = async (input?: {
    scope?: MemoryScope;
    scopeId?: string;
    limit?: number;
  }): Promise<DreamCandidateSession[]> => {
    const conditions = [
      eq(session_table.kind, "main"),
      isNull(session_table.deletedAt),
      isNull(session_table.activeStreamId),
      notInArray(session_table.status, ["running", "wait_review"]),
    ];

    if (input?.scope === "bot" && input.scopeId !== undefined) {
      conditions.push(eq(session_table.botId, input.scopeId));
    }
    if (input?.scope === "project" && input.scopeId !== undefined) {
      conditions.push(eq(session_table.projectId, input.scopeId));
    }

    return await db
      .select({
        id: session_table.id,
        botId: session_table.botId,
        projectId: session_table.projectId,
        title: session_table.title,
        updatedAt: session_table.updatedAt,
      })
      .from(session_table)
      .where(and(...conditions))
      .orderBy(desc(session_table.updatedAt))
      .limit(input?.limit ?? 50);
  };

  return {
    create,
    finish,
    failRunning,
    list,
    listIdleMainSessions,
    listManualMainSessions,
  };
}

export type DreamRunRepository = ReturnType<typeof createDreamRunRepository>;
