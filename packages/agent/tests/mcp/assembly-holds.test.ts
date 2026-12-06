import type { CallToolResult } from "@ai-sdk/mcp";
import { describe, expect, test, vi } from "vitest";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { Agent } from "../../src/agents.js";
import { McpExtension } from "../../src/extensions/mcp.js";
import type { McpServerConfig } from "../../src/mcp/config.js";
import type { McpConnectionHandle } from "../../src/mcp/manager.js";
import { McpManager } from "../../src/mcp/manager.js";
import type { AgentStore } from "../../src/storage/index.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";

const server: McpServerConfig = {
  id: "linear",
  name: "linear",
  enabled: true,
  autoApprove: false,
  transport: { type: "http", url: "https://example.com/mcp", headers: {} },
};

const asStore = (): AgentStore => ({}) as unknown as AgentStore;

/** A connection that only records when it is closed. */
const connection = (close: () => void): McpConnectionHandle => ({
  listTools: () =>
    Promise.resolve([
      {
        name: "list_issues",
        description: "List issues.",
        inputSchema: { type: "object", properties: {} },
      },
    ]),
  callTool: () => Promise.resolve({ content: [] } as CallToolResult),
  close: () => {
    close();
    return Promise.resolve();
  },
});

/** A parent agent that mounts one MCP extension. */
const agentWithMcp = async (manager: McpManager): Promise<Agent> => {
  const agent = new Agent({
    approvalPolicy: "edit",
    name: "main",
    sessionId: "parent-session",
    session: new AgentSession({ turns: [] }),
    store: asStore(),
    context: new AgentContext({
      sandbox: testSandbox("/tmp", "/tmp/sessions/parent-session"),
      sessionId: "parent-session",
      projectDirs: ["/tmp"],
      sessionDir: "/tmp/sessions/parent-session",
      model: testModel(),
    }),
    model: testModel(),
    resolveModel: testResolveModel,
  });
  await agent.registerExtension(
    new McpExtension({ id: "mcp", manager, servers: [server] })
  );

  return agent;
};

/** Wait for a real timer; the idle timeout is not a mocked clock here. */
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

describe("an MCP connection held by an assembly", () => {
  test("outlives the idle timeout while a child holds it", async () => {
    const close = vi.fn<() => void>();
    const manager = new McpManager({
      createConnection: () => connection(close),
      idleTimeoutMs: 10,
    });
    const agent = await agentWithMcp(manager);
    const childLease = agent.retain();

    await agent.dispose();
    await sleep(40);

    // The child still works, so the idle clock has not started.
    expect(close).not.toHaveBeenCalled();

    await childLease.release();

    // The connection is retired from the conversation, so it closes when idle.
    await vi.waitFor(() => {
      expect(close).toHaveBeenCalledOnce();
    });
  });

  test("closes only when the last holder releases", async () => {
    const close = vi.fn<() => void>();
    const manager = new McpManager({
      createConnection: () => connection(close),
      idleTimeoutMs: 60_000,
    });
    const agent = await agentWithMcp(manager);

    // A child run takes a hold, and the server is removed while it works.
    const childLease = agent.retain();
    await manager.removeServer("linear");
    expect(close).not.toHaveBeenCalled();

    // The parent run ends. The child still uses the connection.
    await agent.dispose();
    expect(agent.isDisposed).toBeFalsy();
    expect(close).not.toHaveBeenCalled();

    await childLease.release();

    expect(agent.isDisposed).toBeTruthy();
    expect(close).toHaveBeenCalledOnce();
  });
});
