/**
 * The Operator-facing side of Bot Memory: the files, and the pass that cleans them.
 *
 * The settings page reads the files here and writes them here. Every write goes
 * through the same `MemoryStore` the tools use, so a person and a session share
 * one queue and one path check.
 *
 * @module
 */

import type {
  BotMemoryState,
  MemoryConsolidationRun,
  MemoryFileBody,
  MemoryFileEntry,
} from "@workspace/agent-client";
import { MEMORY_INDEX_FILE } from "@workspace/agent-client";

import type { DataPaths } from "../config";
import { ApiError } from "../errors";
import type { BotRepository } from "../routers/bot/bot.repository";
import { resolveBotForRun } from "../routers/bot/bot.service";
import type { MemoryConsolidationService } from "./consolidation.service";
import { getMemoryStore, MemoryFileNotFoundError } from "./memory-store";

export interface BotMemoryServiceDeps {
  readonly bots: BotRepository;
  readonly paths: Pick<DataPaths, "getBotMemoryDir" | "ensureBotDirs">;
  readonly consolidation: Pick<
    MemoryConsolidationService,
    "trigger" | "latest" | "history"
  >;
}

/** Map a store error to the error the API promises. */
function toApiError(error: unknown, path: string): never {
  if (error instanceof ApiError) {
    throw error;
  }

  if (error instanceof MemoryFileNotFoundError) {
    throw new ApiError("MEMORY_FILE_NOT_FOUND", { data: { path } });
  }
  const message = error instanceof Error ? error.message : String(error);

  throw new ApiError("MEMORY_FILE_INVALID", {
    data: { path, reason: message },
  });
}

/** Create the Bot Memory service bound to one runtime's dependencies. */
export function createBotMemoryService(deps: BotMemoryServiceDeps) {
  const storeOf = async (botId: string) => {
    const bot = await resolveBotForRun(deps.bots, botId);
    const dirs = deps.paths.ensureBotDirs(bot.id, {
      isolateHome: bot.sandbox.isolateHome,
    });

    return {
      bot,
      store: getMemoryStore({ botId: bot.id, dir: dirs.memoryDir }),
    };
  };

  /** The files of one Bot and its newest consolidation pass. */
  const state = async (botId: string): Promise<BotMemoryState> => {
    const { store } = await storeOf(botId);
    const files: MemoryFileEntry[] = store.list();
    const [latestConsolidation, consolidations] = await Promise.all([
      deps.consolidation.latest(botId),
      deps.consolidation.history(botId, 10),
    ]);

    return { files, latestConsolidation, consolidations };
  };

  /** Read one memory file. */
  const readFile = async (
    botId: string,
    path: string
  ): Promise<MemoryFileBody> => {
    const { store } = await storeOf(botId);

    try {
      const view = store.readWhole(path);

      return {
        path: view.path,
        content: view.content,
        truncated: view.truncated,
        totalLines: view.totalLines,
        bytes: view.bytes,
      };
    } catch (error) {
      toApiError(error, path);
    }
  };

  /** Create or replace one memory file. */
  const writeFile = async (
    botId: string,
    path: string,
    content: string
  ): Promise<MemoryFileBody> => {
    const { store } = await storeOf(botId);

    try {
      await store.write({ path, content });
      return await readFile(botId, path);
    } catch (error) {
      toApiError(error, path);
    }
  };

  /** Delete one memory file. */
  const deleteFile = async (
    botId: string,
    path: string
  ): Promise<{ path: string; removed: boolean }> => {
    const { store } = await storeOf(botId);

    try {
      const result = await store.remove({ path });
      return { path, removed: result.removed };
    } catch (error) {
      toApiError(error, path);
    }
  };

  /** The Memory Index path, exported so the page can pin it. */
  const indexPath = MEMORY_INDEX_FILE;

  return {
    indexPath,
    state,
    readFile,
    writeFile,
    deleteFile,
    triggerConsolidation: async (
      botId: string
    ): Promise<MemoryConsolidationRun> => {
      await storeOf(botId);
      return await deps.consolidation.trigger(botId);
    },
    listConsolidations: async (
      botId: string,
      limit: number
    ): Promise<MemoryConsolidationRun[]> => {
      await storeOf(botId);
      return await deps.consolidation.history(botId, limit);
    },
  };
}

export type BotMemoryService = ReturnType<typeof createBotMemoryService>;
