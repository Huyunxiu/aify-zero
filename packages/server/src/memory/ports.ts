/**
 * The Bot Memory ports for one session.
 *
 * The agent package owns the tools and knows only these two views. This module
 * binds them to the Bot's Memory Directory and to the recall index, and it
 * scopes recall to the Bot and excludes the session that asks.
 *
 * @module
 */

import type { MemoryPort, TranscriptRecallPort } from "@workspace/agent";
import { TRANSCRIPT_READ_MAX_TURNS } from "@workspace/agent-client";

import type { DataPaths } from "../config";
import type { SQLiteStore } from "../storage/sqlite-store";
import { getMemoryStore } from "./memory-store";

/** The default number of search hits one recall returns. */
const DEFAULT_SEARCH_LIMIT = 10;
/** The default number of turns one transcript page returns. */
const DEFAULT_READ_LIMIT = 6;

export interface BotMemoryPorts {
  readonly memory: MemoryPort;
  readonly recall: TranscriptRecallPort;
}

/**
 * Bind Bot Memory to one session.
 *
 * @param input.paths - the data paths that name the Bot Home.
 * @param input.transcripts - the recall index.
 * @param input.botId - the Bot that owns the memory.
 * @param input.sessionId - the session that asks; recall never returns it.
 * @returns the two ports the extension and its tools read.
 */
export function createBotMemoryPorts(input: {
  paths: Pick<DataPaths, "getBotMemoryDir">;
  transcripts: SQLiteStore["transcripts"];
  botId: string;
  sessionId: string;
}): BotMemoryPorts {
  const store = getMemoryStore({
    botId: input.botId,
    dir: input.paths.getBotMemoryDir(input.botId),
  });

  return {
    memory: {
      list: () => Promise.resolve(store.list()),
      read: (page) => Promise.resolve(store.read(page)),
      snapshotIndex: () => Promise.resolve(store.snapshotIndex()),
      write: async ({ path, content }) => await store.write({ path, content }),
      edit: async ({ path, oldText, newText }) =>
        await store.edit({ path, oldText, newText }),
      remove: async ({ path }) => await store.remove({ path }),
    },
    recall: {
      search: async ({ query, from, to, projectId, limit }) => {
        const page = await input.transcripts.search({
          botId: input.botId,
          currentSessionId: input.sessionId,
          query,
          ...(from === undefined ? {} : { from }),
          ...(to === undefined ? {} : { to }),
          ...(projectId === undefined ? {} : { projectId }),
          limit: Math.min(50, Math.max(1, limit ?? DEFAULT_SEARCH_LIMIT)),
        });

        return page;
      },
      read: async ({ sessionId, offset, limit }) => {
        const safeOffset = Math.max(0, offset ?? 0);
        const safeLimit = Math.min(
          TRANSCRIPT_READ_MAX_TURNS,
          Math.max(1, limit ?? DEFAULT_READ_LIMIT)
        );
        const page = await input.transcripts.read({
          botId: input.botId,
          currentSessionId: input.sessionId,
          sessionId,
          offset: safeOffset,
          limit: safeLimit,
        });

        if (page === null) {
          throw new Error(
            "The session is not a settled main session of this Bot."
          );
        }

        const nextOffset = safeOffset + page.turns.length;

        return {
          title: page.title,
          turns: page.turns,
          total: page.total,
          nextOffset: nextOffset < page.total ? nextOffset : null,
        };
      },
    },
  };
}
