import { describe, expect, test } from "vitest";

import { createMemoryActions } from "../src/blocks/bots/bot-memory-actions";
import type { BotMemoryClient } from "../src/blocks/bots/bot-memory-actions";

/** A client that records each call's input. */
const client = (): { calls: unknown[]; client: BotMemoryClient } => {
  const calls: unknown[] = [];

  return {
    calls,
    client: {
      writeMemoryFile: (input) => {
        calls.push(["write", input]);
        return Promise.resolve({ path: input.path });
      },
      deleteMemoryFile: (input) => {
        calls.push(["delete", input]);
        return Promise.resolve({ path: input.path, removed: true });
      },
      consolidateMemory: (input) => {
        calls.push(["consolidate", input]);
        return Promise.resolve({ run: input.botId });
      },
    },
  };
};

describe("the Bot Memory actions", () => {
  test("sends the Bot, the path, and the body for a save", async () => {
    const { calls, client: fake } = client();
    const actions = createMemoryActions("bot-1", fake);

    await actions.save("topics/style.md", "Tabs.");

    expect(calls).toStrictEqual([
      ["write", { botId: "bot-1", path: "topics/style.md", content: "Tabs." }],
    ]);
  });

  test("creates an empty file at the new path", async () => {
    const { calls, client: fake } = client();
    const actions = createMemoryActions("bot-1", fake);

    await actions.create("MEMORY.md");

    expect(calls).toStrictEqual([
      ["write", { botId: "bot-1", path: "MEMORY.md", content: "" }],
    ]);
  });

  test("deletes and consolidates for the Bot", async () => {
    const { calls, client: fake } = client();
    const actions = createMemoryActions("bot-1", fake);

    await actions.remove("old.md");
    await actions.consolidate();

    expect(calls).toStrictEqual([
      ["delete", { botId: "bot-1", path: "old.md" }],
      ["consolidate", { botId: "bot-1" }],
    ]);
  });
});
