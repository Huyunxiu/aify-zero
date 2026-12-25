import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { McpAuthorizationFlows } from "@workspace/agent";
import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import type { BotMcpConfig } from "@workspace/agent-client";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { SqliteMcpCredentialStore } from "../src/mcp/credentials";
import { resolveEffectiveMcpServers } from "../src/mcp/effective";
import { createMcpHost } from "../src/mcp/host";
import type { McpHost } from "../src/mcp/host";

type CallToolResult = Awaited<ReturnType<McpConnectionHandle["callTool"]>>;

interface FakeConnection extends McpConnectionHandle {
  closed: boolean;
}

interface HostHarness {
  readonly host: McpHost;
  readonly connections: FakeConnection[];
}

/** A server that needs the Authorization flow, on one remote URL. */
function oauthServer(
  id: string,
  name = id,
  url = `https://${id}.example.com/mcp`
): McpServerConfig {
  return {
    id,
    name,
    enabled: true,
    autoApprove: false,
    auth: { type: "oauth" },
    transport: { type: "http", url, headers: {} },
  };
}

/** One Bot's MCP configuration, as the uniqueness rule receives it. */
function botScope(
  servers: readonly McpServerConfig[],
  globalMode: "all" | "selected" = "all"
): BotMcpConfig {
  return { globalMode, globalServerIds: [], servers: [...servers] };
}

/** A stdio server with one environment table. */
function stdioServer(env: Record<string, string>): McpServerConfig {
  return {
    id: "stdio-1",
    name: "stdio",
    enabled: true,
    autoApprove: false,
    transport: { type: "stdio", command: "node", args: [], env },
  };
}

/** Catch the error a throwing call produced, to assert its payload. */
function captureError(run: () => void): unknown {
  try {
    run();
    return undefined;
  } catch (error) {
    return error;
  }
}

/** Open a connection for one server, then return the lease so the entry stays. */
async function acquire(host: McpHost, server: McpServerConfig): Promise<void> {
  const lease = await host.manager.acquire(server);
  lease.release();
}

describe("MCP host", () => {
  let directory: string;
  let db: Database;
  let credentials: SqliteMcpCredentialStore;
  let hosts: McpHost[];

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aify-mcp-host-"));
    db = createDb({ url: `file:${path.join(directory, "test.db")}` });
    await migrateDb(db);
    credentials = new SqliteMcpCredentialStore(db);
    hosts = [];
  });

  afterEach(async () => {
    await Promise.all(hosts.map(async (host) => await host.close()));
    closeDb(db);
    await rm(directory, { recursive: true, force: true });
  });

  /** Create a host whose connections are fakes, and record them. */
  function createHost(): HostHarness {
    const connections: FakeConnection[] = [];
    const host = createMcpHost({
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
    hosts.push(host);
    return { host, connections };
  }

  describe("uniqueness", () => {
    test("rejects an id shared by a global server and a Bot-private server", () => {
      const { host } = createHost();

      const error = captureError(() =>
        host.assertUnique({
          globalServers: [oauthServer("shared", "global")],
          bots: [botScope([oauthServer("shared", "private")], "selected")],
        })
      );

      expect(error).toMatchObject({
        code: "MCP_SERVER_DUPLICATE",
        status: 409,
        data: { kind: "duplicate-id", value: "shared" },
      });
    });

    test("rejects a private id shared by two Bots", () => {
      const { host } = createHost();

      const error = captureError(() =>
        host.assertUnique({
          globalServers: [],
          bots: [
            botScope([oauthServer("shared", "one")], "selected"),
            botScope([oauthServer("shared", "two")], "selected"),
          ],
        })
      );

      expect(error).toMatchObject({
        code: "MCP_SERVER_DUPLICATE",
        status: 409,
        data: { kind: "duplicate-id", value: "shared" },
      });
    });

    test("rejects a private name that collides with an inherited global name", () => {
      const { host } = createHost();

      const error = captureError(() =>
        host.assertUnique({
          globalServers: [oauthServer("global-1", "github")],
          bots: [botScope([oauthServer("private-1", "github")], "all")],
        })
      );

      expect(error).toMatchObject({
        code: "MCP_SERVER_DUPLICATE",
        data: { kind: "duplicate-name", value: "github" },
      });
    });

    test("allows the same private name in two Bots that do not inherit it", () => {
      const { host } = createHost();

      expect(() =>
        host.assertUnique({
          globalServers: [oauthServer("global-1", "github")],
          bots: [
            botScope([oauthServer("a-1", "github")], "selected"),
            botScope([oauthServer("b-1", "github")], "selected"),
          ],
        })
      ).not.toThrow();
    });

    test("rejects duplicate names inside the global list", () => {
      const { host } = createHost();

      const error = captureError(() =>
        host.assertUnique({
          globalServers: [oauthServer("a", "same"), oauthServer("b", "same")],
          bots: [],
        })
      );

      expect(error).toMatchObject({
        code: "MCP_SERVER_DUPLICATE",
        data: { kind: "duplicate-name", value: "same" },
      });
    });
  });

  describe("cross-scope connections", () => {
    test("shares one connection between two Bots that inherit the same global server", async () => {
      const { host, connections } = createHost();
      const shared: McpServerConfig = {
        id: "shared-global",
        name: "github",
        enabled: true,
        autoApprove: false,
        transport: { type: "stdio", command: "node", args: [], env: {} },
      };
      const first = resolveEffectiveMcpServers(
        botScope([], "all"),
        { env: { TOKEN: "a" }, workspaceDir: "/tmp/bot-a" },
        [shared]
      );
      const second = resolveEffectiveMcpServers(
        botScope([], "all"),
        { env: { TOKEN: "b" }, workspaceDir: "/tmp/bot-b" },
        [shared]
      );

      for (const server of first) {
        await acquire(host, server);
      }
      for (const server of second) {
        await acquire(host, server);
      }

      expect(connections).toHaveLength(1);
    });
  });

  describe("reconcile", () => {
    test("removes the tokens and the connection of a deleted server", async () => {
      const { host, connections } = createHost();
      const server = oauthServer("gone");
      await credentials.write("gone", "tokens", { token: "secret" });
      await acquire(host, server);

      await host.reconcile([server], []);

      expect(connections[0]?.closed).toBeTruthy();
      await expect(credentials.hasTokens("gone")).resolves.toBeFalsy();
    });

    test("keeps one connection per unchanged server and leaves its tokens alone", async () => {
      const { host, connections } = createHost();
      const first = oauthServer("first");
      const second = oauthServer("second");
      await credentials.write("first", "tokens", { token: "secret" });
      await acquire(host, first);
      await acquire(host, second);

      await host.reconcile([first, second], [first, second]);

      expect(
        connections.every((connection) => !connection.closed)
      ).toBeTruthy();
      await expect(credentials.hasTokens("first")).resolves.toBeTruthy();

      // An unchanged server must keep its generation: the next acquire reuses
      // the open connection instead of replacing it.
      await acquire(host, first);
      await acquire(host, second);
      expect(connections).toHaveLength(2);
    });

    test("replaces only the changed connection when one of two servers changes", async () => {
      const { host, connections } = createHost();
      const changedBefore = oauthServer("changed");
      const stayed = oauthServer("stayed");
      await acquire(host, changedBefore);
      await acquire(host, stayed);

      const changedAfter = oauthServer(
        "changed",
        "changed",
        "https://moved.example.com/mcp"
      );
      await host.reconcile([changedBefore, stayed], [changedAfter, stayed]);
      await acquire(host, changedAfter);
      await acquire(host, stayed);

      await vi.waitFor(() => {
        expect(connections[0]?.closed).toBeTruthy();
      });
      expect(connections[1]?.closed).toBeFalsy();
      expect(connections[2]?.closed).toBeFalsy();
      expect(connections).toHaveLength(3);
    });

    test("drops tokens and replaces the connection when the URL changes", async () => {
      const { host, connections } = createHost();
      const before = oauthServer("moved");
      const after = oauthServer(
        "moved",
        "moved",
        "https://elsewhere.example.com"
      );
      await credentials.write("moved", "tokens", { token: "secret" });
      await acquire(host, before);

      await host.reconcile([before], [after]);
      await expect(credentials.hasTokens("moved")).resolves.toBeFalsy();

      await acquire(host, after);
      await vi.waitFor(() => {
        expect(connections[0]?.closed).toBeTruthy();
      });
      expect(connections).toHaveLength(2);
    });

    test("drops tokens when the transport changes", async () => {
      const { host } = createHost();
      const before = oauthServer("transported");
      const after: McpServerConfig = {
        ...before,
        transport: {
          type: "sse",
          url: "https://transported.example.com/mcp",
          headers: {},
        },
      };
      await credentials.write("transported", "tokens", { token: "secret" });
      await acquire(host, before);

      await host.reconcile([before], [after]);

      await expect(credentials.hasTokens("transported")).resolves.toBeFalsy();
    });

    test("drops tokens when the server switches to static headers", async () => {
      const { host } = createHost();
      const before = oauthServer("switched");
      const after: McpServerConfig = {
        ...before,
        auth: { type: "headers" },
        transport: {
          type: "http",
          url: "https://switched.example.com/mcp",
          headers: { authorization: "Bearer static" },
        },
      };
      await credentials.write("switched", "tokens", { token: "secret" });
      await acquire(host, before);

      await host.reconcile([before], [after]);

      await expect(credentials.hasTokens("switched")).resolves.toBeFalsy();
    });

    test("drops tokens when the transport becomes stdio", async () => {
      const { host } = createHost();
      const before = oauthServer("local");
      const after: McpServerConfig = {
        id: "local",
        name: "local",
        enabled: true,
        autoApprove: false,
        transport: { type: "stdio", command: "node", args: [], env: {} },
      };
      await credentials.write("local", "tokens", { token: "secret" });
      await acquire(host, before);

      await host.reconcile([before], [after]);

      await expect(credentials.hasTokens("local")).resolves.toBeFalsy();
    });

    test("keeps tokens but replaces the connection when only the name changes", async () => {
      const { host, connections } = createHost();
      const before = oauthServer("renamed", "before");
      const after = oauthServer("renamed", "after");
      await credentials.write("renamed", "tokens", { token: "secret" });
      await acquire(host, before);

      await host.reconcile([before], [after]);

      await expect(credentials.hasTokens("renamed")).resolves.toBeTruthy();
      await acquire(host, after);
      await vi.waitFor(() => {
        expect(connections[0]?.closed).toBeTruthy();
      });
      expect(connections).toHaveLength(2);
    });

    test("replaces a stdio connection when its environment changes", async () => {
      const { host, connections } = createHost();
      const before = stdioServer({});
      const after = stdioServer({ TOKEN: "new" });

      await acquire(host, before);

      await host.reconcile([before], [after]);
      await acquire(host, after);

      await vi.waitFor(() => {
        expect(connections[0]?.closed).toBeTruthy();
      });
      expect(connections).toHaveLength(2);
    });

    test("closes the connection of a disabled server but keeps its tokens", async () => {
      const { host, connections } = createHost();
      const before = oauthServer("disabled");
      const after = { ...before, enabled: false };
      await credentials.write("disabled", "tokens", { token: "secret" });
      await acquire(host, before);

      await host.reconcile([before], [after]);

      expect(connections[0]?.closed).toBeTruthy();
      await expect(credentials.hasTokens("disabled")).resolves.toBeTruthy();
    });
    test("drops tokens of a disabled server when its URL also changes", async () => {
      const { host, connections } = createHost();
      const before = oauthServer("disabled-moved");
      const after: McpServerConfig = {
        ...before,
        enabled: false,
        transport: {
          type: "http",
          url: "https://elsewhere.example.com/mcp",
          headers: {},
        },
      };
      await credentials.write("disabled-moved", "tokens", { token: "secret" });
      await acquire(host, before);

      await host.reconcile([before], [after]);

      expect(connections[0]?.closed).toBeTruthy();
      await expect(
        credentials.hasTokens("disabled-moved")
      ).resolves.toBeFalsy();
    });
  });

  describe("authorization", () => {
    test("reports stored tokens on the matching status row", async () => {
      const { host } = createHost();
      const authorized = oauthServer("authorized");
      const anonymous = oauthServer("anonymous");
      await credentials.write(
        "authorized",
        "tokens",
        { token: "secret" },
        {
          resourceKey:
            authorized.transport.type === "stdio"
              ? ""
              : authorized.transport.url,
        }
      );

      const rows = await host.statusesWithAuth([authorized, anonymous]);

      expect(rows.map((row) => [row.id, row.authorized])).toStrictEqual([
        ["authorized", true],
        ["anonymous", false],
      ]);
    });

    test("revoke clears tokens and resets the reported status", async () => {
      const { host } = createHost();
      const server = oauthServer("revoked");
      const resourceKey =
        server.transport.type === "stdio" ? "" : server.transport.url;
      await credentials.write(
        "revoked",
        "tokens",
        { token: "secret" },
        { resourceKey }
      );
      await acquire(host, server);

      await host.revoke(server);

      await expect(
        credentials.hasTokens("revoked", { resourceKey })
      ).resolves.toBeFalsy();
      const rows = await host.statusesWithAuth([server]);
      const [row] = rows;
      expect(row).toMatchObject({
        status: "idle",
        toolCount: 0,
        authorized: false,
      });
    });

    test("forgetPlugin removes credentials by plugin prefix and clears pending flows", async () => {
      const flows = new McpAuthorizationFlows();
      const server = oauthServer("plugin:install-one:api", "plugin-api");
      flows.register("pending-state", server);
      const host = createMcpHost({ db, flows });
      hosts.push(host);
      await credentials.write("plugin:install-one:api", "tokens", {
        token: "drop",
      });
      await credentials.write("plugin:install-two:api", "tokens", {
        token: "keep",
      });
      await credentials.write("PLUGIN:install-one:api", "tokens", {
        token: "keep-case",
      });

      await host.forgetPlugin("install-one");

      const dropped = await credentials.read(
        "plugin:install-one:api",
        "tokens"
      );
      const kept = await credentials.read("plugin:install-two:api", "tokens");
      const keptCase = await credentials.read(
        "PLUGIN:install-one:api",
        "tokens"
      );
      expect({
        dropped,
        kept: kept?.value,
        keptCase: keptCase?.value,
        flows: flows.size,
      }).toStrictEqual({
        dropped: undefined,
        kept: { token: "keep" },
        keptCase: { token: "keep-case" },
        flows: 0,
      });
    });
  });
});
