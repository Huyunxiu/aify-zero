/**
 * The Bot Memory calls the settings panel makes, with their payloads.
 *
 * The panel owns the state and this module owns the shape of each request, so a
 * test can assert the Bot id, the path, and the body without a browser.
 *
 * @module
 */

/** The client calls the Memory panel uses. */
export type BotMemoryClient = {
  writeMemoryFile(input: {
    botId: string;
    path: string;
    content: string;
  }): Promise<{ path: string }>;
  deleteMemoryFile(input: {
    botId: string;
    path: string;
  }): Promise<{ path: string; removed: boolean }>;
  consolidateMemory(input: { botId: string }): Promise<{ run: unknown }>;
};

/** One Bot's memory calls, bound to the Bot they belong to. */
export function createMemoryActions(botId: string, client: BotMemoryClient) {
  return {
    /** Create or replace one file. */
    save: (path: string, content: string) =>
      client.writeMemoryFile({ botId, path, content }),
    /** Create an empty file at one path. */
    create: (path: string) =>
      client.writeMemoryFile({ botId, path, content: "" }),
    /** Delete one file. */
    remove: (path: string) => client.deleteMemoryFile({ botId, path }),
    /** Start one consolidation pass. */
    consolidate: () => client.consolidateMemory({ botId }),
  };
}

export type MemoryActions = ReturnType<typeof createMemoryActions>;
