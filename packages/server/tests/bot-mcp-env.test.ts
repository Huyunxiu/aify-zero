import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { resolveBotStdioServer } from "../src/mcp/effective";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

type CallToolResult = Awaited<ReturnType<McpConnectionHandle["callTool"]>>;

interface FakeConnection extends McpConnectionHandle {
  closed: boolean;
}

const privateServer: McpServerConfig = {
  id: "env-mcp",
  name: "envmcp",
  enabled: true,
  autoApprove: false,
  transport: {
    type: "stdio",
    command: "node",
    args: [],
    env: {},
  },
};

describe("Bot environment change and MCP connections", () => {
  let server: TestServer;
  let connections: FakeConnection[];

  beforeAll(async () => {
    connections = [];
    server = await createTestServer("aify-bot-mcp-env-", {
      createMcpConnection: () => {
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
  });

  afterAll(async () => {
    await server.close();
  });

  test("replaces a Bot's stdio connection when only its environment changes", async () => {
    const { bot } = await server.client.bot.create({
      name: "Env Bot",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [privateServer],
      },
    });

    const afterUpdate = resolveBotStdioServer(privateServer, {
      env: { TOKEN: "new" },
      workspaceDir: bot.workspaceDir,
    });

    // Seed the manager with the post-update configuration. The manager replaces a
    // generation on its own when the configuration differs, so this seed makes the
    // host's invalidation the only thing that can force a new generation here.
    const seeded = await server.runtime.mcpHost.manager.acquire(afterUpdate);
    seeded.release();

    await server.client.bot.update({
      botId: bot.id,
      envPatch: { TOKEN: "new" },
    });

    const next = await server.runtime.mcpHost.manager.acquire(afterUpdate);
    next.release();

    await vi.waitFor(() => {
      expect(connections[0]?.closed).toBeTruthy();
    });
    expect(connections).toHaveLength(2);
  });

  test("keeps the private connection when only the global selection changes", async () => {
    const globalOnlyServer: McpServerConfig = {
      ...privateServer,
      id: "env-mcp-global",
      name: "envmcpg",
    };
    const { bot } = await server.client.bot.create({
      name: "Global Selection Bot",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [globalOnlyServer],
      },
    });
    const resolved = resolveBotStdioServer(globalOnlyServer, {
      env: {},
      workspaceDir: bot.workspaceDir,
    });

    const seeded = await server.runtime.mcpHost.manager.acquire(resolved);
    seeded.release();
    const before = connections.length;

    await server.client.bot.update({
      botId: bot.id,
      mcp: {
        globalMode: "all",
        globalServerIds: [],
        servers: [globalOnlyServer],
      },
    });

    const next = await server.runtime.mcpHost.manager.acquire(resolved);
    next.release();

    expect(connections).toHaveLength(before);
  });
});
