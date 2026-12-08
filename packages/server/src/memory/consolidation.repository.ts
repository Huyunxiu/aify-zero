/**
 * The stored history of Memory Consolidation passes.
 *
 * One row is one pass. A reader shows the newest rows of one Bot; the watermark
 * of the next pass is the newest `done` row's `watermarkAfter`.
 *
 * @module
 */

import { randomUUID } from "node:crypto";

import type {
  MemoryConsolidationRun,
  MemoryConsolidationStatus,
  MemoryConsolidationTrigger,
  MemoryConsolidationUsage,
} from "@workspace/agent-client";
import type { BotMemoryConsolidationModel, Database } from "@workspace/db";
import { bot_memory_consolidation_table } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";

/** Map a stored row to the value the API reports. */
export function toConsolidationRun(
  row: BotMemoryConsolidationModel
): MemoryConsolidationRun {
  return {
    id: row.id,
    botId: row.botId,
    trigger: row.trigger as MemoryConsolidationTrigger,
    status: row.status as MemoryConsolidationStatus,
    watermarkBefore: row.watermarkBefore?.getTime() ?? null,
    watermarkAfter: row.watermarkAfter?.getTime() ?? null,
    changedFiles: row.changedFiles ?? [],
    summary: row.summary,
    usage: row.usage ?? null,
    error: row.error,
    startedAt: row.startedAt.getTime(),
    finishedAt: row.finishedAt?.getTime() ?? null,
  };
}

/** The fields one pass writes when it starts. */
export type ConsolidationStart = {
  botId: string;
  trigger: MemoryConsolidationTrigger;
  watermarkBefore: number | null;
  startedAt: number;
};

/** The fields one pass writes when it ends. */
export type ConsolidationEnd = {
  status: Exclude<MemoryConsolidationStatus, "running">;
  watermarkAfter: number | null;
  changedFiles: string[];
  summary: string | null;
  usage: MemoryConsolidationUsage | null;
  error: string | null;
  finishedAt: number;
};

/** Create the repository over one database handle. */
export function createConsolidationRepository(db: Database) {
  return {
    async start(input: ConsolidationStart): Promise<MemoryConsolidationRun> {
      const [row] = await db
        .insert(bot_memory_consolidation_table)
        .values({
          id: randomUUID(),
          botId: input.botId,
          trigger: input.trigger,
          status: "running",
          watermarkBefore:
            input.watermarkBefore === null
              ? null
              : new Date(input.watermarkBefore),
          changedFiles: [],
          startedAt: new Date(input.startedAt),
        })
        .returning();

      if (row === undefined) {
        throw new Error("The consolidation row was not written.");
      }

      return toConsolidationRun(row);
    },

    async finish(id: string, input: ConsolidationEnd): Promise<void> {
      await db
        .update(bot_memory_consolidation_table)
        .set({
          status: input.status,
          watermarkAfter:
            input.watermarkAfter === null
              ? null
              : new Date(input.watermarkAfter),
          changedFiles: input.changedFiles,
          summary: input.summary,
          usage: input.usage,
          error: input.error,
          finishedAt: new Date(input.finishedAt),
        })
        .where(eq(bot_memory_consolidation_table.id, id));
    },

    async latest(botId: string): Promise<MemoryConsolidationRun | null> {
      const [row] = await db
        .select()
        .from(bot_memory_consolidation_table)
        .where(eq(bot_memory_consolidation_table.botId, botId))
        .orderBy(desc(bot_memory_consolidation_table.startedAt))
        .limit(1);

      return row === undefined ? null : toConsolidationRun(row);
    },

    async latestDone(botId: string): Promise<MemoryConsolidationRun | null> {
      const [row] = await db
        .select()
        .from(bot_memory_consolidation_table)
        .where(
          and(
            eq(bot_memory_consolidation_table.botId, botId),
            eq(bot_memory_consolidation_table.status, "done")
          )
        )
        .orderBy(desc(bot_memory_consolidation_table.startedAt))
        .limit(1);

      return row === undefined ? null : toConsolidationRun(row);
    },

    async recent(
      botId: string,
      limit: number
    ): Promise<MemoryConsolidationRun[]> {
      const rows = await db
        .select()
        .from(bot_memory_consolidation_table)
        .where(eq(bot_memory_consolidation_table.botId, botId))
        .orderBy(desc(bot_memory_consolidation_table.startedAt))
        .limit(limit);

      return rows.map(toConsolidationRun);
    },
  };
}

export type ConsolidationRepository = ReturnType<
  typeof createConsolidationRepository
>;
