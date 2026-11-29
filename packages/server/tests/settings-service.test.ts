import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { SqliteMcpCredentialStore } from "../src/mcp/credentials";
import { createMcpHost } from "../src/mcp/host";
import type { McpHost } from "../src/mcp/host";
import { createDictRepository } from "../src/routers/dict/dict.repository";
import { createSettingsService } from "../src/routers/settings/settings.service";

type CallToolResult = Awaited<ReturnType<McpConnectionHandle["callTool"]>>;

interface FakeConnection extends McpConnectionHandle {
  closed: boolean;
}

const globalServer: McpServerConfig = {
  id: "global-1",
  name: "global",
  enabled: true,
  autoApprove: false,
  auth: { type: "oauth" },
  transport: {
    type: "http",
    url: "https://global.example.com/mcp",
    headers: {},
  },
};

describe("settings service MCP host wiring", () => {
  let directory: string;
  let db: Database;
  let host: McpHost;
  let credentials: SqliteMcpCredentialStore;
  let dict: ReturnType<typeof createDictRepository>;
  let settings: ReturnType<typeof createSettingsService>;
  let connections: FakeConnection[];

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aify-settings-mcp-"));
    db = createDb({ url: `file:${path.join(directory, "test.db")}` });
    await migrateDb(db);
    connections = [];
    host = createMcpHost({
      db,
      createConnection: () => {
        const connection: FakeConnection = {
          closed: false,
          listTools: () => Promise.resolve([]),
          callTool: () => Promise.resolve({ content: [] } as CallToolResult),
          close: () => {
            connection.closed = true;
            return Promise.resolve();
          },
        };
        connections.push(connection);
        return connection;
      },
    });
    credentials = new SqliteMcpCredentialStore(db);
    dict = createDictRepository(db);
    settings = createSettingsService({
      dict,
      listBotMcpScopes: () => Promise.resolve([]),
      mcpHost: host,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await host.close();
    closeDb(db);
    await rm(directory, { recursive: true, force: true });
  });

  test("deleting a global MCP server drops its tokens and closes its connection", async () => {
    await settings.updateUserSettings({ mcpServers: [globalServer] });
    await credentials.write(globalServer.id, "tokens", { token: "secret" });
    const lease = await host.manager.acquire(globalServer);
    lease.release();

    await settings.updateUserSettings({ mcpServers: [] });

    expect(connections[0]?.closed).toBeTruthy();
    await expect(credentials.hasTokens(globalServer.id)).resolves.toBeFalsy();
  });

  test("a failed settings write still drops the tokens first", async () => {
    await settings.updateUserSettings({ mcpServers: [globalServer] });
    await credentials.write(globalServer.id, "tokens", { token: "secret" });
    const lease = await host.manager.acquire(globalServer);
    lease.release();

    vi.spyOn(dict, "update").mockRejectedValueOnce(new Error("store failed"));

    await expect(
      settings.updateUserSettings({ mcpServers: [] })
    ).rejects.toThrow("store failed");

    // The safe direction holds: no token addresses the removed server, and the
    // stored settings still name it until the next successful save.
    await expect(credentials.hasTokens(globalServer.id)).resolves.toBeFalsy();
    const stored = await settings.getUserSettings();
    expect(stored.mcpServers.map((entry) => entry.id)).toStrictEqual([
      globalServer.id,
    ]);
  });
});
