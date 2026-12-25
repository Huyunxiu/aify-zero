import {
  AuthorizationServerMismatchError,
  UnauthorizedError,
} from "@ai-sdk/mcp";
import type { CallToolResult } from "@ai-sdk/mcp";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createMcpApprovalAdapter } from "../../src/mcp/approval.js";
import type { McpServerConfig } from "../../src/mcp/config.js";
import type { McpToolDefinition } from "../../src/mcp/connection.js";
import { McpManager } from "../../src/mcp/manager.js";
import type { McpConnectionHandle } from "../../src/mcp/manager.js";
import type { RuntimeMcpServer } from "../../src/mcp/runtime.js";

const server: McpServerConfig = {
  id: "linear",
  name: "linear",
  enabled: true,
  autoApprove: false,
  transport: { type: "http", url: "https://example.com/mcp", headers: {} },
};

const oauthServer: McpServerConfig = { ...server, auth: { type: "oauth" } };

const tools: McpToolDefinition[] = [
  {
    name: "create_issue",
    description: "Create an issue.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: false },
  },
  {
    name: "list_issues",
    description: "List issues.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
];

type Spies = ReturnType<typeof createSpies>;

/** 内存连接：每个测试自己拿得到 spy，方便断言，也不会引用未绑定的方法。 */
function createSpies() {
  const listTools = vi.fn<() => Promise<readonly McpToolDefinition[]>>(() =>
    Promise.resolve(tools)
  );
  const callTool = vi.fn<McpConnectionHandle["callTool"]>(() =>
    Promise.resolve({
      content: [{ type: "text", text: "ok" }],
    } as CallToolResult)
  );
  const close = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const connection: McpConnectionHandle = { listTools, callTool, close };

  return { connection, listTools, callTool, close };
}

function createManager(
  spies: Spies,
  options: { idleTimeoutMs?: number; failureRetryMs?: number } = {}
) {
  const factory = vi.fn<(server: McpServerConfig) => McpConnectionHandle>(
    () => spies.connection
  );
  const manager = new McpManager({
    createConnection: factory,
    idleTimeoutMs: options.idleTimeoutMs ?? 1000,
    failureRetryMs: options.failureRetryMs ?? 60_000,
  });
  return { manager, factory };
}

function makePluginServer(
  fingerprint: string,
  token: string
): RuntimeMcpServer {
  return {
    id: "plugin:inst-1:linear",
    name: "linear-plugin",
    enabled: true,
    autoApprove: false,
    exposure: "deferred",
    transport: {
      type: "http",
      url: "https://mcp.linear.app/mcp",
      headers: { authorization: `Bearer ${token}` },
    },
    runtime: {
      origin: "plugin",
      serverIdentity: "install:inst-1:linear",
      configFingerprint: fingerprint,
      transportDigest: "td-linear",
      canonicalId: "@official/linear",
      installId: "inst-1",
      serverKey: "linear",
    },
  };
}

describe(McpManager, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("reuses one connection across acquires", async () => {
    const spies = createSpies();
    const { manager, factory } = createManager(spies);

    const first = await manager.acquire(server);
    const second = await manager.acquire(server);
    first.release();
    second.release();

    expect(factory).toHaveBeenCalledOnce();
    expect(spies.listTools).toHaveBeenCalledOnce();
  });

  test("shares one handshake between concurrent acquires", async () => {
    const spies = createSpies();
    const { manager, factory } = createManager(spies);

    const leases = await Promise.all([
      manager.acquire(server),
      manager.acquire(server),
    ]);

    expect(factory).toHaveBeenCalledOnce();
    expect(spies.listTools).toHaveBeenCalledOnce();
    for (const lease of leases) {
      lease.release();
    }
  });

  test("keeps the connection while the idle window has not elapsed", async () => {
    vi.useFakeTimers();
    const spies = createSpies();
    const { manager } = createManager(spies, { idleTimeoutMs: 1000 });

    const lease = await manager.acquire(server);
    lease.release();
    await vi.advanceTimersByTimeAsync(500);

    expect(spies.close).not.toHaveBeenCalled();
  });

  test("closes the connection after the idle window", async () => {
    vi.useFakeTimers();
    const spies = createSpies();
    const { manager } = createManager(spies, { idleTimeoutMs: 1000 });

    const lease = await manager.acquire(server);
    lease.release();
    await vi.advanceTimersByTimeAsync(1500);

    expect(spies.close).toHaveBeenCalledOnce();
  });

  test("does not close while a session still holds the server", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);

    const first = await manager.acquire(server);
    const second = await manager.acquire(server);
    first.release();

    expect(spies.close).not.toHaveBeenCalled();
    second.release();
  });

  test("reports a failed server instead of throwing", async () => {
    const spies = createSpies();
    spies.listTools.mockRejectedValue(new Error("command not found"));
    const { manager } = createManager(spies);

    const lease = await manager.acquire(server);

    expect(lease.status).toBe("failed");
    expect(lease.error).toContain("command not found");
    lease.release();
  });

  test("turns a 401 into needs-auth without an English error", async () => {
    const spies = createSpies();
    spies.listTools.mockRejectedValueOnce(new UnauthorizedError());
    const { manager } = createManager(spies);

    const lease = await manager.acquire(oauthServer);

    expect(lease.status).toBe("needs-auth");
    expect(lease.error).toBeUndefined();
    lease.release();
  });

  test("drops credentials and asks for authorization when the issuer changed", async () => {
    const spies = createSpies();
    spies.listTools.mockRejectedValueOnce(
      new AuthorizationServerMismatchError({ message: "issuer changed" })
    );
    const onMismatch = vi.fn<(serverId: string) => void>();
    const manager = new McpManager({
      createConnection: () => spies.connection,
      idleTimeoutMs: 1000,
      onAuthorizationServerMismatch: onMismatch,
    });

    const lease = await manager.acquire(oauthServer);

    expect(lease.status).toBe("needs-auth");
    expect(onMismatch).toHaveBeenCalledWith(oauthServer.id, oauthServer);
    expect(lease.error).toBeUndefined();
    lease.release();
  });

  test("caches a failure for the retry window", async () => {
    const spies = createSpies();
    spies.listTools.mockRejectedValue(new Error("boom"));
    const { manager } = createManager(spies);

    const first = await manager.acquire(server);
    const second = await manager.acquire(server);
    first.release();
    second.release();

    expect(spies.listTools).toHaveBeenCalledOnce();
  });

  test("returns the reference count after concurrent failures", async () => {
    vi.useFakeTimers();
    const spies = createSpies();
    spies.listTools.mockRejectedValue(new Error("boom"));
    const { manager } = createManager(spies, { idleTimeoutMs: 1000 });

    const leases = await Promise.all([
      manager.acquire(server),
      manager.acquire(server),
    ]);
    for (const lease of leases) {
      lease.release();
    }
    // 失败时连接已经收过一次；引用归零后空闲计时器还会再收一次。
    await vi.advanceTimersByTimeAsync(1500);

    expect(spies.close).toHaveBeenCalledTimes(2);
  });

  test("reconnects when the config changes", async () => {
    const spies = createSpies();
    const { manager, factory } = createManager(spies);

    const first = await manager.acquire(server);
    const second = await manager.acquire({ ...server, autoApprove: true });

    expect(factory).toHaveBeenCalledTimes(2);
    // 旧的一代还有人拿着，不能中途断开。
    expect(spies.close).not.toHaveBeenCalled();

    first.release();
    expect(spies.close).toHaveBeenCalledOnce();
    second.release();
  });

  test("reconnects after invalidateServer, but not before the next acquire", async () => {
    const spies = createSpies();
    const { manager, factory } = createManager(spies);

    const first = await manager.acquire(server);
    manager.invalidateServer(server.id);

    expect(spies.close).not.toHaveBeenCalled();

    const second = await manager.acquire(server);
    expect(factory).toHaveBeenCalledTimes(2);

    first.release();
    second.release();
  });

  test("keeps a running turn working after invalidateServer", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);
    const lease = await manager.acquire(server);

    manager.invalidateServer(server.id);

    await expect(lease.callTool("list_issues", {})).resolves.toMatchObject({
      content: [{ type: "text", text: "ok" }],
    });
    // 审批靠旧工具表认注解，失效后也必须查得到。
    expect(manager.resolveTool("linear__list_issues")).toMatchObject({
      definition: { annotations: { readOnlyHint: true } },
    });
    lease.release();
  });

  test("resolves a prefixed tool name back to its server and annotations", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);
    const lease = await manager.acquire(server);

    expect(manager.resolveTool("linear__list_issues")).toMatchObject({
      server: { name: "linear" },
      definition: { name: "list_issues", annotations: { readOnlyHint: true } },
    });
    expect(manager.resolveTool("read-file")).toBeUndefined();
    lease.release();
  });

  test("knows its own server prefixes", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);
    const lease = await manager.acquire(server);

    expect(manager.hasServer("linear")).toBeTruthy();
    expect(manager.hasServer("other")).toBeFalsy();
    lease.release();
  });

  test("calls a tool through the live connection", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);
    const lease = await manager.acquire(server);

    const result = await lease.callTool("list_issues", {});

    expect(spies.callTool).toHaveBeenCalledWith("list_issues", {}, undefined);
    expect(result).toMatchObject({ content: [{ type: "text" }] });
    lease.release();
  });

  test("refuses to call a tool while the server is not connected", async () => {
    const spies = createSpies();
    spies.listTools.mockRejectedValue(new Error("nope"));
    const { manager } = createManager(spies);
    const lease = await manager.acquire(server);

    await expect(lease.callTool("list_issues", {})).rejects.toThrow(
      "not connected"
    );
    lease.release();
  });

  test("tests a server on a throwaway connection", async () => {
    const spies = createSpies();
    const { manager, factory } = createManager(spies);

    const result = await manager.test(server);

    expect(result).toStrictEqual({ ok: true, toolCount: 2 });
    expect(factory).toHaveBeenCalledOnce();
    expect(spies.close).toHaveBeenCalledOnce();
    // 试连不占用正式连接：管理器里仍然没有这个服务器。
    expect(manager.statuses([server])[0]?.status).toBe("idle");
  });

  test("reports configuration state per server", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);
    const lease = await manager.acquire(server);

    expect(manager.statuses([server])).toStrictEqual([
      {
        id: "linear",
        name: "linear",
        status: "ready",
        toolCount: 2,
        error: undefined,
      },
    ]);
    lease.release();
  });

  test("closes every connection on shutdown", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);
    await manager.acquire(server);

    await manager.close();

    expect(spies.close).toHaveBeenCalledOnce();
    expect(manager.statuses([server])[0]?.status).toBe("idle");
  });

  test("removeServer closes an idle server immediately and forgets it", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);
    const lease = await manager.acquire(server);
    lease.release();

    await manager.removeServer(server.id);

    expect(spies.close).toHaveBeenCalledOnce();
    expect(manager.hasServer(server.name)).toBeFalsy();
  });

  test("removeServer closes a leased server after its active lease releases", async () => {
    const spies = createSpies();
    const { manager } = createManager(spies);
    const lease = await manager.acquire(server);

    await manager.removeServer(server.id);

    expect(spies.close).not.toHaveBeenCalled();
    expect(manager.hasServer(server.name)).toBeTruthy();

    lease.release();

    expect(spies.close).toHaveBeenCalledOnce();
    expect(manager.hasServer(server.name)).toBeFalsy();
  });

  describe("fingerprint isolation and circuit breaker", () => {
    test("shares connections on matching (serverId, fingerprint) and isolates distinct fingerprints", async () => {
      const created: RuntimeMcpServer[] = [];
      const closeSpies: ReturnType<typeof vi.fn<() => Promise<void>>>[] = [];
      const manager = new McpManager({
        createConnection: (srv) => {
          created.push(srv);
          const close = vi.fn<() => Promise<void>>(() => Promise.resolve());
          closeSpies.push(close);
          return {
            listTools: () => Promise.resolve(tools),
            callTool: () =>
              Promise.resolve({
                content: [
                  {
                    type: "text",
                    text: srv.runtime?.configFingerprint ?? "",
                  },
                ],
              } as CallToolResult),
            close,
          };
        },
      });

      const projA = makePluginServer("fp-project-a", "token-a");
      const projB = makePluginServer("fp-project-b", "token-b");

      const leaseA1 = await manager.acquire(projA);
      const leaseA2 = await manager.acquire(projA);
      const leaseB = await manager.acquire(projB);
      const resA = await leaseA1.callTool("list_issues", {});
      const resB = await leaseB.callTool("list_issues", {});
      const adapterA = createMcpApprovalAdapter(manager, [projA]);

      expect({
        connectionCount: created.length,
        firstClosed: closeSpies[0]?.mock.calls.length ?? 0,
        statusA: leaseA1.status,
        statusB: leaseB.status,
      }).toStrictEqual({
        connectionCount: 2,
        firstClosed: 0,
        statusA: "ready",
        statusB: "ready",
      });
      expect(resA).toMatchObject({ content: [{ text: "fp-project-a" }] });
      expect(resB).toMatchObject({ content: [{ text: "fp-project-b" }] });
      expect(adapterA.serverInfo("linear-plugin__list_issues")).toStrictEqual({
        name: "linear-plugin",
        identity: "install:inst-1:linear",
        origin: "plugin",
        transportDigest: "td-linear",
      });

      leaseA1.release();
      leaseA2.release();
      leaseB.release();
      await manager.close();
    });

    test("marks transient timeouts as degraded and retries next turn without tripping breaker", async () => {
      let attempts = 0;
      const manager = new McpManager({
        failureRetryMs: 60_000,
        createConnection: () => ({
          listTools: () => {
            attempts += 1;
            if (attempts <= 4) {
              const err = new Error("Request timed out");
              err.name = "TimeoutError";
              return Promise.reject(err);
            }
            return Promise.resolve(tools);
          },
          callTool: () => Promise.resolve({ content: [] } as CallToolResult),
          close: () => Promise.resolve(),
        }),
      });

      const srv = makePluginServer("fp-transient", "token-t");
      const transientStatuses: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        const lease = await manager.acquire(srv);
        transientStatuses.push(lease.status);
        lease.release();
      }
      const recovered = await manager.acquire(srv);
      recovered.release();

      expect({
        transientStatuses,
        recoveredStatus: recovered.status,
        attempts,
      }).toStrictEqual({
        transientStatuses: ["degraded", "degraded", "degraded", "degraded"],
        recoveredStatus: "ready",
        attempts: 5,
      });
      await manager.close();
    });

    test("opens per-fingerprint circuit breaker after 3 deterministic failures and resets on config edit, retry, authorize, invalidate, and restart", async () => {
      vi.useFakeTimers();
      let failA = true;
      const callsByFp = new Map<string, number>();

      const makeMgr = () =>
        new McpManager({
          failureRetryMs: 1000,
          createConnection: (srv) => {
            const fp = srv.runtime?.configFingerprint ?? "default";
            return {
              listTools: () => {
                callsByFp.set(fp, (callsByFp.get(fp) ?? 0) + 1);
                if (fp === "fp-a" && failA) {
                  return Promise.reject(new Error("spawn ENOENT bad-cmd"));
                }
                return Promise.resolve(tools);
              },
              callTool: () =>
                Promise.resolve({ content: [] } as CallToolResult),
              close: () => Promise.resolve(),
            };
          },
        });

      const manager = makeMgr();
      const projA = makePluginServer("fp-a", "bad-token");
      const projB = makePluginServer("fp-b", "good-token");

      const f1 = await manager.acquire(projA);
      f1.release();
      await vi.advanceTimersByTimeAsync(1500);
      const f2 = await manager.acquire(projA);
      f2.release();
      await vi.advanceTimersByTimeAsync(1500);
      const f3 = await manager.acquire(projA);
      f3.release();
      await vi.advanceTimersByTimeAsync(10_000);
      const f4 = await manager.acquire(projA);
      f4.release();
      const leaseB = await manager.acquire(projB);
      leaseB.release();

      expect({
        sequence: [f1.status, f2.status, f3.status, f4.status],
        callsOnA: callsByFp.get("fp-a"),
        statusA: manager.statuses([projA])[0]?.status,
        statusB: leaseB.status,
      }).toStrictEqual({
        sequence: ["failed", "failed", "circuit-open", "circuit-open"],
        callsOnA: 3,
        statusA: "circuit-open",
        statusB: "ready",
      });

      // Reset 1: config edit -> new fingerprint; Reset 2: manual retryServer.
      const projAEdited = makePluginServer("fp-a-v2", "fixed-token");
      const editedLease = await manager.acquire(projAEdited);
      editedLease.release();

      failA = false;
      manager.retryServer(projA.id, "fp-a");
      const retried = await manager.acquire(projA);
      retried.release();

      // Trip again -> Reset 3: OAuth re-authorize.
      failA = true;
      manager.invalidateServer(projA.id, { configFingerprint: "fp-a" });
      for (let i = 0; i < 3; i += 1) {
        const l = await manager.acquire(projA);
        l.release();
        await vi.advanceTimersByTimeAsync(1500);
      }
      const trippedBeforeAuth = manager.statuses([projA])[0]?.status;
      failA = false;
      const authRes = await manager.authorize(projA);

      // Trip again -> Reset 4: invalidateServer; Reset 5: host restart (fresh manager).
      failA = true;
      manager.invalidateServer(projA.id);
      for (let i = 0; i < 3; i += 1) {
        const l = await manager.acquire(projA);
        l.release();
        await vi.advanceTimersByTimeAsync(1500);
      }
      const trippedBeforeInvalidate = manager.statuses([projA])[0]?.status;
      failA = false;
      manager.invalidateServer(projA.id);
      const afterInvalidate = await manager.acquire(projA);
      afterInvalidate.release();
      await manager.close();

      const restarted = makeMgr();
      const afterRestart = await restarted.acquire(projA);
      afterRestart.release();
      await restarted.close();

      expect({
        editedStatus: editedLease.status,
        retriedStatus: retried.status,
        trippedBeforeAuth,
        authStatus: authRes.status,
        trippedBeforeInvalidate,
        afterInvalidateStatus: afterInvalidate.status,
        afterRestartStatus: afterRestart.status,
      }).toStrictEqual({
        editedStatus: "ready",
        retriedStatus: "ready",
        trippedBeforeAuth: "circuit-open",
        authStatus: "ready",
        trippedBeforeInvalidate: "circuit-open",
        afterInvalidateStatus: "ready",
        afterRestartStatus: "ready",
      });
    });
  });
});
