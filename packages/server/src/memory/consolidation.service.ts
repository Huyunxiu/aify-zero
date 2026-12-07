/**
 * The offline Memory Consolidation pass.
 *
 * The pass reads the main sessions of one Bot that changed since the last
 * successful pass, checks the Memory Notes against them, and rewrites the
 * memory. It runs in the background with no session in the sidebar, and one
 * Bot has at most one pass at a time.
 *
 * It mounts only the Bot Memory extension, so it cannot run a command, change a
 * workspace file, reach the web, or start a subagent. The watermark advances
 * only when the pass ends `done`; a failed pass keeps the old one so the next
 * pass reads the same sessions again.
 *
 * @module
 */

import type { MemoryConsolidationOutcome } from "@workspace/agent";
import type { MemoryConsolidationRun } from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import { logger as defaultLogger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";

import type { DataPaths } from "../config";
import { ApiError } from "../errors";
import type { BotRepository } from "../routers/bot/bot.repository";
import { resolveBotForRun } from "../routers/bot/bot.service";
import type { NormalizedBot } from "../routers/bot/bot.service";
import type { SettingsService } from "../routers/settings/settings.service";
import type { SQLiteStore } from "../storage/sqlite-store";
import type { ConsolidationRepository } from "./consolidation.repository";
import { getMemoryStore } from "./memory-store";

/** The most sessions one manifest lists; a longer list is cut, not refused. */
const MANIFEST_LIMIT = 200;

export interface MemoryConsolidationDeps {
  readonly bots: BotRepository;
  readonly settings: Pick<SettingsService, "getUserSettings">;
  readonly store: Pick<SQLiteStore, "listSessionsByBotOrDelegateBotId">;
  readonly paths: Pick<DataPaths, "getBotMemoryDir">;
  readonly runner: {
    consolidateMemory(input: {
      botId: string;
      model: ModelRef;
      effort?: ModelEffort;
      prompt: string;
      signal?: AbortSignal;
    }): Promise<MemoryConsolidationOutcome>;
  };
  readonly repo: ConsolidationRepository;
  readonly logger?: { warn(message: string, error?: unknown): void };
}

/** The paths that differ between two content-hash snapshots. */
export function changedFiles(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>
): string[] {
  const changed = new Set<string>();

  for (const [path, hash] of after) {
    if (before.get(path) !== hash) {
      changed.add(path);
    }
  }
  for (const path of before.keys()) {
    if (!after.has(path)) {
      changed.add(path);
    }
  }

  return [...changed].toSorted();
}

/** Build the task the pass reads. */
export function consolidationPrompt(input: {
  bot: NormalizedBot;
  sessions: readonly { id: string; title: string; updatedAt: Date }[];
  watermarkBefore: number | null;
}): string {
  const since =
    input.watermarkBefore === null
      ? "No pass has succeeded yet."
      : `The last successful pass read up to ${new Date(input.watermarkBefore).toISOString()}.`;
  const lines = input.sessions
    .slice(0, MANIFEST_LIMIT)
    .map(
      (session) =>
        `- "${session.title}" | session ${session.id} | last activity ${session.updatedAt.toISOString()}`
    );

  return [
    `You are the Memory Consolidation pass for the Bot "${input.bot.name}".`,
    "",
    since,
    "Review the sessions with new activity, then make the Bot Memory short and correct.",
    "",
    "Rules:",
    "- Read MEMORY.md and every Memory Note that a session touches. Use memory-read and read-transcript.",
    "- Check each Memory Note against the transcripts. Remove an item that is stale or wrong.",
    "- Merge duplicate notes into one clear topic file.",
    "- Keep MEMORY.md a short map of the notes. Keep it within 200 lines and 25 KB.",
    "- Write a durable preference, a verified fact, a recurring decision, or a lesson. Do not copy source code, command output, or the state of one task.",
    "- Use only these sessions. Do not invent a fact.",
    "",
    "Sessions with new activity:",
    ...(lines.length === 0
      ? ["- None. Check the memory for stale items only."]
      : lines),
    "",
    "When you finish, answer with a short summary of what you changed.",
  ].join("\n");
}

/** What one Bot's pass reports while it runs. */
type ActivePass = {
  controller: AbortController;
  promise: Promise<void>;
};

/** Create the consolidation service over one runtime's dependencies. */
export function createMemoryConsolidationService(
  deps: MemoryConsolidationDeps
) {
  const active = new Map<string, ActivePass>();
  /** Bots whose pass is being prepared; the map is set after the first await. */
  const starting = new Set<string>();
  const logger = deps.logger ?? defaultLogger;

  const resolveModel = async (
    bot: NormalizedBot
  ): Promise<{ model: ModelRef; effort?: ModelEffort }> => {
    const settings = await deps.settings.getUserSettings();
    const model = bot.defaultModel ?? settings.defaultModel;

    if (model === null) {
      throw new ApiError("MODEL_NOT_FOUND", {
        data: { providerId: "", modelId: "" },
      });
    }

    return {
      model,
      ...(bot.defaultEffort === null ? {} : { effort: bot.defaultEffort }),
    };
  };

  const busySessionIdOf = async (botId: string): Promise<string | null> => {
    const sessions = await deps.store.listSessionsByBotOrDelegateBotId(botId);

    for (const session of sessions) {
      // Any live Session of this Bot blocks the pass: a main run, a Side
      // Session, or a Delegated Bot run can all use the memory tools.
      if (session.botId !== botId) {
        continue;
      }
      if (
        session.activeStreamId !== null ||
        session.status === "running" ||
        session.status === "wait_review"
      ) {
        return session.id;
      }
    }

    return null;
  };

  const finish = async (
    id: string,
    outcome: MemoryConsolidationOutcome,
    input: {
      cutoff: number;
      changedFiles: string[];
    }
  ): Promise<void> => {
    const { usage } = outcome;

    if (outcome.status === "done") {
      await deps.repo.finish(id, {
        status: "done",
        watermarkAfter: input.cutoff,
        changedFiles: input.changedFiles,
        summary: outcome.text.length === 0 ? null : outcome.text,
        usage,
        error: null,
        finishedAt: Date.now(),
      });
      return;
    }

    await deps.repo.finish(id, {
      status: "failed",
      watermarkAfter: null,
      changedFiles: input.changedFiles,
      summary: null,
      usage,
      error: outcome.error ?? "The pass did not finish.",
      finishedAt: Date.now(),
    });
  };

  const runPass = async (
    run: MemoryConsolidationRun,
    bot: NormalizedBot,
    input: {
      cutoff: number;
      watermarkBefore: number | null;
      signal: AbortSignal;
    }
  ): Promise<void> => {
    const memory = getMemoryStore({
      botId: bot.id,
      dir: deps.paths.getBotMemoryDir(bot.id),
    });
    const before = memory.snapshotHashes();

    try {
      const { model, effort } = await resolveModel(bot);
      const sessions = await deps.store.listSessionsByBotOrDelegateBotId(
        bot.id
      );
      const candidates = sessions
        .filter(
          (session) =>
            session.botId === bot.id &&
            session.kind === "main" &&
            session.updatedAt.getTime() > (input.watermarkBefore ?? 0) &&
            session.updatedAt.getTime() <= input.cutoff
        )
        .toSorted(
          (left, right) => left.updatedAt.getTime() - right.updatedAt.getTime()
        );

      const outcome = await deps.runner.consolidateMemory({
        botId: bot.id,
        model,
        ...(effort === undefined ? {} : { effort }),
        prompt: consolidationPrompt({
          bot,
          sessions: candidates.map((session) => ({
            id: session.id,
            title: session.title,
            updatedAt: session.updatedAt,
          })),
          watermarkBefore: input.watermarkBefore,
        }),
        signal: input.signal,
      });

      await finish(run.id, outcome, {
        cutoff: input.cutoff,
        changedFiles: changedFiles(before, memory.snapshotHashes()),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn("[memory] consolidation pass failed", error);
      await deps.repo.finish(run.id, {
        status: "failed",
        watermarkAfter: null,
        changedFiles: changedFiles(before, memory.snapshotHashes()),
        summary: null,
        usage: null,
        error: message,
        finishedAt: Date.now(),
      });
    }
  };

  /**
   * Start one pass and return its running row.
   *
   * A Bot with a live session or another pass refuses the request, so a pass
   * and a session never edit the memory at the same time.
   */
  const trigger = async (botId: string): Promise<MemoryConsolidationRun> => {
    const bot = await resolveBotForRun(deps.bots, botId);

    if (active.has(bot.id) || starting.has(bot.id)) {
      throw new ApiError("MEMORY_CONSOLIDATION_BUSY", {
        data: { botId: bot.id, reason: "consolidating" },
      });
    }
    // Claim the Bot before the first await, so two requests cannot both
    // prepare a pass while neither is visible in `active` yet.
    starting.add(bot.id);

    try {
      return await startPass(bot);
    } catch (error) {
      starting.delete(bot.id);
      throw error;
    }
  };

  const startPass = async (
    bot: NormalizedBot
  ): Promise<MemoryConsolidationRun> => {
    if ((await busySessionIdOf(bot.id)) !== null) {
      starting.delete(bot.id);
      throw new ApiError("MEMORY_CONSOLIDATION_BUSY", {
        data: { botId: bot.id, reason: "session-running" },
      });
    }

    const latest = await deps.repo.latestDone(bot.id);
    const watermarkBefore = latest?.watermarkAfter ?? null;
    const cutoff = Date.now();
    const run = await deps.repo.start({
      botId: bot.id,
      trigger: "manual",
      watermarkBefore,
      startedAt: cutoff,
    });

    const controller = new AbortController();
    const promise = runPass(run, bot, {
      cutoff,
      watermarkBefore,
      signal: controller.signal,
    }).finally(() => {
      active.delete(bot.id);
      starting.delete(bot.id);
    });
    active.set(bot.id, { controller, promise });
    starting.delete(bot.id);

    return run;
  };

  /** The newest pass of one Bot, running or settled. */
  const latest = async (botId: string) => await deps.repo.latest(botId);

  /** The newest passes of one Bot, newest first. */
  const history = async (
    botId: string,
    limit: number
  ): Promise<MemoryConsolidationRun[]> => await deps.repo.recent(botId, limit);

  /** Cancel every pass and wait for it to record its ending. */
  const stop = async (): Promise<void> => {
    const running = [...active.values()];
    for (const pass of running) {
      pass.controller.abort();
    }
    await Promise.allSettled(running.map((pass) => pass.promise));
  };

  return {
    trigger,
    latest,
    history,
    stop,
  };
}

export type MemoryConsolidationService = ReturnType<
  typeof createMemoryConsolidationService
>;
