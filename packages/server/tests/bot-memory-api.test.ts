import { existsSync } from "node:fs";
import path from "node:path";

import { AgentSession, createSessionAgent } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;
let client: AppRouterClient;

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };

describe("Bot Memory", () => {
  beforeEach(async () => {
    server = await createTestServer("aify-bot-memory-");
    ({ client } = server);
    await server.runtime.botService.ensureDefaultBot();
    await client.setting.update({
      providers: [
        {
          id: TEST_MODEL.providerId,
          name: "Test",
          protocol: "openai-chat",
          baseURL: "http://127.0.0.1:1/v1",
          apiKey: "test",
          active: true,
          models: [{ id: TEST_MODEL.modelId, name: "Test", active: true }],
        },
      ],
    });
  });

  afterEach(async () => {
    await server.close();
  });

  describe("the Bot Memory API", () => {
    test("creates, reads, lists, and deletes a file", async () => {
      const empty = await client.bot.memoryState({ botId: DEFAULT_BOT_ID });
      expect(empty.files).toStrictEqual([]);

      await client.bot.writeMemoryFile({
        botId: DEFAULT_BOT_ID,
        path: "MEMORY.md",
        content: "# Memory\n\n- Use tabs.",
      });
      await client.bot.writeMemoryFile({
        botId: DEFAULT_BOT_ID,
        path: "topics/style.md",
        content: "Tabs, not spaces.",
      });

      const state = await client.bot.memoryState({ botId: DEFAULT_BOT_ID });
      expect(state.files.map((file) => file.path)).toStrictEqual([
        "MEMORY.md",
        "topics/style.md",
      ]);

      const file = await client.bot.memoryFile({
        botId: DEFAULT_BOT_ID,
        path: "topics/style.md",
      });
      expect(file.content).toBe("Tabs, not spaces.");

      await client.bot.deleteMemoryFile({
        botId: DEFAULT_BOT_ID,
        path: "topics/style.md",
      });
      const after = await client.bot.memoryState({ botId: DEFAULT_BOT_ID });
      expect(after.files.map((entry) => entry.path)).toStrictEqual([
        "MEMORY.md",
      ]);
    });

    test("reads a long file without cutting it", async () => {
      const body = Array.from(
        { length: 600 },
        (_, index) => `- line ${index}`
      ).join("\n");
      await client.bot.writeMemoryFile({
        botId: DEFAULT_BOT_ID,
        path: "long.md",
        content: body,
      });

      const file = await client.bot.memoryFile({
        botId: DEFAULT_BOT_ID,
        path: "long.md",
      });

      expect(file.content).toBe(body);
    });

    test("refuses a path outside the Memory Directory", async () => {
      await expect(
        client.bot.writeMemoryFile({
          botId: DEFAULT_BOT_ID,
          path: "../escape.md",
          content: "no",
        })
      ).rejects.toMatchObject({ code: "MEMORY_FILE_INVALID" });

      await expect(
        client.bot.writeMemoryFile({
          botId: DEFAULT_BOT_ID,
          path: "notes.txt",
          content: "no",
        })
      ).rejects.toMatchObject({ code: "MEMORY_FILE_INVALID" });
    });

    test("keeps memory files when a Bot is deleted without file deletion", async () => {
      const { bot } = await client.bot.create({ name: "Keep Bot" });
      await client.bot.writeMemoryFile({
        botId: bot.id,
        path: "MEMORY.md",
        content: "# Memory",
      });
      const memoryFile = path.join(bot.homeDir, "memory", "MEMORY.md");
      expect(existsSync(memoryFile)).toBeTruthy();

      await client.bot.delete({ botId: bot.id });
      expect(existsSync(memoryFile)).toBeTruthy();

      const { bot: second } = await client.bot.create({ name: "Drop Bot" });
      await client.bot.writeMemoryFile({
        botId: second.id,
        path: "MEMORY.md",
        content: "# Memory",
      });
      const secondFile = path.join(second.homeDir, "memory", "MEMORY.md");

      await client.bot.delete({ botId: second.id, deleteFiles: true });
      expect(existsSync(secondFile)).toBeFalsy();
    });
  });

  describe("the Bot Memory prompt", () => {
    test("injects the index snapshot at the prompt tail", async () => {
      await client.bot.writeMemoryFile({
        botId: DEFAULT_BOT_ID,
        path: "MEMORY.md",
        content: "# Memory\n\n- The Operator prefers tabs.",
      });

      const host = await server.runtime.resolveSessionHost({
        sessionId: "memory-prompt-session",
        model: TEST_MODEL,
      });
      const agent = await createSessionAgent({
        ...host,
        sessionId: "memory-prompt-session",
        store: server.runtime.store,
        session: new AgentSession({ turns: [] }),
        model: host.model ?? { ref: TEST_MODEL },
        enabledToolGroups: { ...host.enabledToolGroups, subagent: false },
        approvalPolicy: "edit",
      });

      expect(agent.instructions).not.toContain("The Operator prefers tabs");
      const rendered = [
        agent.instructions ?? "",
        ...agent.context.instructionsSections.map((section) =>
          section.render()
        ),
      ].join("\n\n");

      expect(rendered).toContain("The Operator prefers tabs.");
      expect(rendered.indexOf("## This session")).toBeLessThan(
        rendered.indexOf("## Bot Memory")
      );
    });

    test("a Side Session reads memory and does not write it", async () => {
      await server.runtime.store.saveSession({
        id: "side-memory-session",
        title: "Side",
        botId: DEFAULT_BOT_ID,
        kind: "side",
      });

      const host = await server.runtime.resolveSessionHost({
        sessionId: "side-memory-session",
        model: TEST_MODEL,
      });
      const agent = await createSessionAgent({
        ...host,
        sessionId: "side-memory-session",
        store: server.runtime.store,
        session: new AgentSession({ turns: [] }),
        model: host.model ?? { ref: TEST_MODEL },
        enabledToolGroups: { ...host.enabledToolGroups, subagent: false },
        approvalPolicy: "edit",
      });

      expect(agent.tools["memory-read"]).toBeDefined();
      expect(agent.tools["memory-write"]).toBeUndefined();
    });

    test("a readonly session still gets the memory tools", async () => {
      await server.runtime.store.saveSession({
        id: "memory-readonly-session",
        title: "Readonly",
        botId: DEFAULT_BOT_ID,
        kind: "main",
      });

      const host = await server.runtime.resolveSessionHost({
        sessionId: "memory-readonly-session",
        model: TEST_MODEL,
      });
      const agent = await createSessionAgent({
        ...host,
        sessionId: "memory-readonly-session",
        store: server.runtime.store,
        session: new AgentSession({ turns: [] }),
        model: host.model ?? { ref: TEST_MODEL },
        enabledToolGroups: { ...host.enabledToolGroups, subagent: false },
        approvalPolicy: "readonly",
      });

      expect(agent.tools["memory-write"]).toBeDefined();
      expect(agent.tools["write-file"]).toBeDefined();
    });
  });
});
