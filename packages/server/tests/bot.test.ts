import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { ApiError } from "../src/errors";
import { SqliteMcpCredentialStore } from "../src/mcp/credentials";
import { parseBotMcpConfig } from "../src/mcp/effective";
import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;
let client: AppRouterClient;
let store: SQLiteStore;

describe("bot router", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-bot-router-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
  });

  test("lists Default Bot pinned first alongside created Bots", async () => {
    await client.bot.create({ name: "Alpha Bot" });
    const { bots } = await client.bot.list();

    expect(bots.length).toBeGreaterThanOrEqual(2);
    expect(bots[0]?.id).toBe(DEFAULT_BOT_ID);
    expect(bots[0]?.isDefault).toBeTruthy();
    expect(bots.some((bot) => bot.name === "Alpha Bot")).toBeTruthy();
  });

  test("masks plaintext env on get and creates Bot Home directories", async () => {
    const { bot } = await client.bot.create({
      name: "Secret Bot",
      env: { ZEBRA_KEY: "secret-z", ALPHA_KEY: "secret-a" },
    });
    const fetched = await client.bot.get({ botId: bot.id });

    expect(fetched.bot.envKeys).toStrictEqual(["ALPHA_KEY", "ZEBRA_KEY"]);
    expect("env" in fetched.bot).toBeFalsy();
    expect(existsSync(fetched.bot.homeDir)).toBeTruthy();
    expect(existsSync(fetched.bot.workspaceDir)).toBeTruthy();
    expect(existsSync(fetched.bot.skillsDir)).toBeTruthy();
  });

  test("applies envPatch to add, overwrite, and delete keys", async () => {
    const { bot } = await client.bot.create({
      name: "Patch Bot",
      env: { KEEP_ME: "old", DROP_ME: "bye" },
    });

    const { bot: updated } = await client.bot.update({
      botId: bot.id,
      envPatch: {
        KEEP_ME: "new",
        ADD_ME: "added",
        DROP_ME: null,
      },
    });

    const row = await server.runtime.botRepo.findById(bot.id);

    expect(updated.envKeys).toStrictEqual(["ADD_ME", "KEEP_ME"]);
    expect(row?.env).toStrictEqual({ KEEP_ME: "new", ADD_ME: "added" });
  });

  test("forces jobs off when shell tool group is disabled", async () => {
    const { bot } = await client.bot.create({
      name: "No Shell Bot",
      toolGroups: {
        files: true,
        shell: false,
        web: true,
        jobs: true,
        timers: true,
        subagent: true,
      },
    });

    expect(bot.toolGroups.shell).toBeFalsy();
    expect(bot.toolGroups.jobs).toBeFalsy();
  });

  test("accepts an explicit bots group on the HTTP create call", async () => {
    const { bot } = await client.bot.create({
      name: "Allowed API Bot",
      toolGroups: {
        files: true,
        shell: true,
        web: true,
        jobs: true,
        timers: true,
        subagent: true,
        bots: true,
      },
    });

    expect(bot.toolGroups.bots).toBeTruthy();
  });

  test("rejects duplicate MCP server IDs across global settings and Bots", async () => {
    await client.setting.update({
      mcpServers: [
        {
          id: "global-mcp-1",
          name: "sharedname",
          enabled: true,
          autoApprove: false,
          transport: {
            type: "http",
            url: "https://example.com/a",
            headers: {},
          },
        },
      ],
    });

    await expect(
      client.bot.create({
        name: "Dup Id Bot",
        mcp: {
          globalMode: "selected",
          globalServerIds: [],
          servers: [
            {
              id: "global-mcp-1",
              name: "othername",
              enabled: true,
              autoApprove: false,
              transport: {
                type: "http",
                url: "https://example.com/b",
                headers: {},
              },
            },
          ],
        },
      })
    ).rejects.toMatchObject({ code: "MCP_SERVER_DUPLICATE" });

    const { bot: validBot } = await client.bot.create({
      name: "Unique Private MCP Bot",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "bot-priv-1",
            name: "privserver",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/p",
              headers: {},
            },
          },
        ],
      },
    });

    await expect(
      client.setting.update({
        mcpServers: [
          {
            id: validBot.mcp.servers[0]!.id,
            name: "collidingid",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/c",
              headers: {},
            },
          },
        ],
      })
    ).rejects.toMatchObject({ code: "MCP_SERVER_DUPLICATE" });
  });

  test("rejects duplicate MCP names in a Bot effective set but allows shared private names across distinct Bots", async () => {
    await expect(
      client.bot.create({
        name: "Effective Dup Name",
        mcp: {
          globalMode: "selected",
          globalServerIds: ["global-mcp-1"],
          servers: [
            {
              id: "priv-dup-name",
              name: "sharedname",
              enabled: true,
              autoApprove: false,
              transport: {
                type: "http",
                url: "https://example.com/d",
                headers: {},
              },
            },
          ],
        },
      })
    ).rejects.toMatchObject({ code: "MCP_SERVER_DUPLICATE" });

    const first = await client.bot.create({
      name: "Shared Priv Name A",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "priv-a-1",
            name: "github",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/gh1",
              headers: {},
            },
          },
        ],
      },
    });

    const second = await client.bot.create({
      name: "Shared Priv Name B",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "priv-b-1",
            name: "github",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/gh2",
              headers: {},
            },
          },
        ],
      },
    });

    expect(first.bot.mcp.servers[0]?.name).toBe("github");
    expect(second.bot.mcp.servers[0]?.name).toBe("github");
  });

  test("drops a private MCP server's tokens when a Bot update removes it", async () => {
    const credentials = new SqliteMcpCredentialStore(server.db);
    const { bot } = await client.bot.create({
      name: "MCP Update Bot",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "bot-update-mcp",
            name: "updatemcp",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/update",
              headers: {},
            },
          },
        ],
      },
    });
    await credentials.write("bot-update-mcp", "tokens", {
      access_token: "secret",
    });

    await client.bot.update({
      botId: bot.id,
      mcp: { globalMode: "selected", globalServerIds: [], servers: [] },
    });

    await expect(credentials.hasTokens("bot-update-mcp")).resolves.toBeFalsy();
  });

  test("a failed Bot update still drops the removed server's tokens first", async () => {
    const credentials = new SqliteMcpCredentialStore(server.db);
    const { bot } = await client.bot.create({
      name: "MCP Failed Update Bot",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "bot-failed-mcp",
            name: "failedmcp",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/failed",
              headers: {},
            },
          },
        ],
      },
    });
    await credentials.write("bot-failed-mcp", "tokens", {
      access_token: "secret",
    });

    const updateRow = vi
      .spyOn(server.runtime.botRepo, "updateRow")
      .mockRejectedValueOnce(new Error("store failed"));

    try {
      await expect(
        client.bot.update({
          botId: bot.id,
          mcp: { globalMode: "selected", globalServerIds: [], servers: [] },
        })
      ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    } finally {
      updateRow.mockRestore();
    }

    // The safe direction holds: no token addresses the removed server, and the
    // stored row still names it until the next successful save.
    await expect(credentials.hasTokens("bot-failed-mcp")).resolves.toBeFalsy();
    const stored = await server.runtime.botRepo.findById(bot.id);
    expect(
      parseBotMcpConfig(stored?.mcp).servers.map((entry) => entry.id)
    ).toStrictEqual(["bot-failed-mcp"]);
  });

  test("keeps a private MCP server's tokens on an unrelated Bot update", async () => {
    const credentials = new SqliteMcpCredentialStore(server.db);
    const { bot } = await client.bot.create({
      name: "MCP Keep Bot",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "bot-keep-mcp",
            name: "keepmcp",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/keep",
              headers: {},
            },
          },
        ],
      },
    });
    await credentials.write("bot-keep-mcp", "tokens", {
      access_token: "secret",
    });

    await client.bot.update({ botId: bot.id, name: "MCP Keep Bot Renamed" });

    await expect(credentials.hasTokens("bot-keep-mcp")).resolves.toBeTruthy();
  });

  test("forbids deleting Default Bot", async () => {
    await expect(
      client.bot.delete({ botId: DEFAULT_BOT_ID })
    ).rejects.toMatchObject({ code: "CANNOT_DELETE_DEFAULT_BOT" });
  });

  test("rejects deleting a Bot when any of its sessions is running or waiting review", async () => {
    const { bot } = await client.bot.create({ name: "Busy Bot" });
    await store.saveSession({
      id: "busy-bot-s1",
      botId: bot.id,
      title: "Waiting review",
      metadata: {},
      status: "wait_review",
    });

    await expect(client.bot.delete({ botId: bot.id })).rejects.toMatchObject({
      code: "BOT_BUSY",
    });

    const fetched = await client.bot.get({ botId: bot.id });
    expect(fetched.bot.id).toBe(bot.id);
    const sessionRow = await store.getSessionById("busy-bot-s1");
    expect(sessionRow?.id).toBe("busy-bot-s1");
  });

  test("reports the Bot busy when a session turns busy after the pre-check", async () => {
    const { bot } = await client.bot.create({ name: "Race Bot" });
    await store.saveSession({
      id: "race-bot-s1",
      botId: bot.id,
      title: "Idle at the pre-check",
      metadata: {},
      status: "done",
    });

    // The row is idle when the pre-check runs; the delete then loses the race.
    const deleteSession = vi
      .spyOn(server.runtime.sessionHost, "deleteSession")
      .mockRejectedValueOnce(
        new ApiError("SESSION_BUSY", {
          data: { sessionId: "race-bot-s1", reason: "running" },
        })
      );

    try {
      await expect(client.bot.delete({ botId: bot.id })).rejects.toMatchObject({
        code: "BOT_BUSY",
        data: { botId: bot.id, sessionId: "race-bot-s1" },
      });
    } finally {
      deleteSession.mockRestore();
    }
  });

  test("cascades soft-deletion, clears MCP credentials, and preserves files unless deleteFiles is true", async () => {
    const { bot: keepFilesBot } = await client.bot.create({
      name: "Keep Files Bot",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "keep-bot-mcp",
            name: "keepmcp",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/keep",
              headers: {},
            },
          },
        ],
      },
    });
    const credentials = new SqliteMcpCredentialStore(server.db);
    await credentials.write("keep-bot-mcp", "tokens", {
      access_token: "secret",
    });
    await store.saveSession({
      id: "keep-bot-s1",
      botId: keepFilesBot.id,
      title: "Done session",
      metadata: {},
      status: "done",
    });
    writeFileSync(
      path.join(keepFilesBot.workspaceDir, "note.txt"),
      "preserve me"
    );

    await client.bot.delete({ botId: keepFilesBot.id });

    expect(existsSync(keepFilesBot.homeDir)).toBeTruthy();
    await expect(credentials.hasTokens("keep-bot-mcp")).resolves.toBeFalsy();
    await expect(store.getSessionById("keep-bot-s1")).resolves.toBeNull();

    const { bot: wipeFilesBot } = await client.bot.create({
      name: "Wipe Files Bot",
    });
    mkdirSync(wipeFilesBot.workspaceDir, { recursive: true });
    await client.bot.delete({ botId: wipeFilesBot.id, deleteFiles: true });

    expect(existsSync(wipeFilesBot.homeDir)).toBeFalsy();
  });

  test("listSkills deduplicates global skills across multiple global directories", async () => {
    const aifySkillDir = path.join(
      server.dir,
      ".aify-studio",
      "skills",
      "dup-skill"
    );
    const agentsSkillDir = path.join(
      server.dir,
      ".agents",
      "skills",
      "dup-skill"
    );
    mkdirSync(aifySkillDir, { recursive: true });
    mkdirSync(agentsSkillDir, { recursive: true });
    writeFileSync(
      path.join(aifySkillDir, "SKILL.md"),
      "---\nname: dup-skill\ndescription: studio wins\n---\nbody\n"
    );
    writeFileSync(
      path.join(agentsSkillDir, "SKILL.md"),
      "---\nname: dup-skill\ndescription: agents loses\n---\nbody\n"
    );

    const { globalSkills } = await client.bot.listSkills({
      botId: DEFAULT_BOT_ID,
    });
    const matches = globalSkills.filter((skill) => skill.name === "dup-skill");

    expect(matches).toHaveLength(1);
    expect(matches[0]?.description).toBe("studio wins");
  });
});
