import type { CallToolResult } from "@ai-sdk/mcp";
import { describe, expect, test } from "vitest";

import type { ApprovalAdapter } from "../../src/approval/index.js";
import type { ToolCallHookEvent } from "../../src/hooks-manager.js";
import { createMcpApprovalAdapter } from "../../src/mcp/approval.js";
import type { McpServerConfig } from "../../src/mcp/config.js";
import type { McpToolDefinition } from "../../src/mcp/connection.js";
import { McpManager } from "../../src/mcp/manager.js";
import type { McpConnectionHandle } from "../../src/mcp/manager.js";

const server: McpServerConfig = {
  id: "linear",
  name: "linear",
  enabled: true,
  autoApprove: false,
  transport: { type: "http", url: "https://example.com/mcp", headers: {} },
};

const definitions: McpToolDefinition[] = [
  {
    name: "list_issues",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
  },
  {
    name: "delete_issue",
    inputSchema: { type: "object" },
    annotations: { destructiveHint: true },
  },
  {
    name: "update_issue",
    inputSchema: { type: "object" },
  },
  {
    name: "ambiguous_issue",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true, destructiveHint: true },
  },
];

function request(toolName: string): ToolCallHookEvent {
  return { toolName } as ToolCallHookEvent;
}

async function adapter(
  overrides: Partial<McpServerConfig> = {}
): Promise<Required<ApprovalAdapter>> {
  const connection: McpConnectionHandle = {
    listTools: () => Promise.resolve(definitions),
    callTool: () => Promise.resolve({ content: [] } as CallToolResult),
    close: () => Promise.resolve(),
  };
  const manager = new McpManager({ createConnection: () => connection });
  await manager.acquire({ ...server, ...overrides });
  return createMcpApprovalAdapter(manager);
}

describe(createMcpApprovalAdapter, () => {
  test("gives no class and abstains for Tools it does not own", async () => {
    const mcp = await adapter();

    expect(mcp.classifyTool("read-file")).toBeUndefined();
    expect(mcp.serverInfo("read-file")).toBeUndefined();
    expect(mcp.decide(request("read-file"))).toBeUndefined();
  });

  test("abstains for a prefix that is not one of its servers", async () => {
    const mcp = await adapter();

    expect(mcp.classifyTool("other__list_issues")).toBeUndefined();
    expect(mcp.serverInfo("other__list_issues")).toBeUndefined();
    expect(mcp.decide(request("other__list_issues"))).toBeUndefined();
  });

  test("classifies the server's Tools by annotation and names the server", async () => {
    const mcp = await adapter();

    expect(mcp.classifyTool("linear__list_issues")).toBe("read");
    expect(mcp.classifyTool("linear__delete_issue")).toBe("mutate");
    expect(mcp.classifyTool("linear__update_issue")).toBe("unknown");
    expect(mcp.serverInfo("linear__list_issues")).toMatchObject({
      name: "linear",
      identity: "host:linear",
      origin: "host",
    });
  });

  test("allows a read-only Tool and asks for an unannotated Tool", async () => {
    const mcp = await adapter();

    expect(mcp.decide(request("linear__list_issues"))).toStrictEqual({
      decision: "allow",
    });
    expect(mcp.decide(request("linear__update_issue"))).toStrictEqual({
      decision: "ask",
    });
  });

  test("a destructive hint wins over a read-only hint", async () => {
    const mcp = await adapter({ autoApprove: true });

    expect(mcp.classifyTool("linear__ambiguous_issue")).toBe("mutate");
    expect(mcp.decide(request("linear__ambiguous_issue"))).toStrictEqual({
      decision: "ask",
    });
  });

  test("asks for a known server with no such Tool, even when the server opts in", async () => {
    // A Tool from an earlier Turn or a replaced generation: no annotation means untrusted.
    const mcp = await adapter({ autoApprove: true });

    expect(mcp.classifyTool("linear__forgotten_tool")).toBe("unknown");
    expect(mcp.decide(request("linear__forgotten_tool"))).toStrictEqual({
      decision: "ask",
    });
  });

  test("never auto-approves a destructive Tool, and auto-approves an unannotated one only on opt-in", async () => {
    const mcp = await adapter({ autoApprove: true });

    expect(mcp.decide(request("linear__delete_issue"))).toStrictEqual({
      decision: "ask",
    });
    expect(mcp.decide(request("linear__update_issue"))).toStrictEqual({
      decision: "allow",
    });
  });

  test("scopes classification and answers to the session's server IDs", async () => {
    const serverA: McpServerConfig = {
      ...server,
      id: "bot-a-shared",
      name: "shared",
      autoApprove: true,
    };
    const serverB: McpServerConfig = {
      ...server,
      id: "bot-b-shared",
      name: "shared",
      autoApprove: false,
    };
    const toolsA: McpToolDefinition[] = [
      {
        name: "run_action",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true },
      },
    ];
    const toolsB: McpToolDefinition[] = [
      {
        name: "run_action",
        inputSchema: { type: "object" },
        annotations: { destructiveHint: true },
      },
    ];

    const manager = new McpManager({
      createConnection: (cfg) => ({
        listTools: () =>
          Promise.resolve(cfg.id === serverA.id ? toolsA : toolsB),
        callTool: () => Promise.resolve({ content: [] } as CallToolResult),
        close: () => Promise.resolve(),
      }),
    });
    await manager.acquire(serverA);
    await manager.acquire(serverB);

    const scopedIds = new Set([serverB.id]);
    const mcp = createMcpApprovalAdapter(manager, scopedIds);

    expect(mcp.classifyTool("shared__run_action")).toBe("mutate");
    expect(mcp.serverInfo("shared__run_action")?.name).toBe("shared");
    expect(mcp.decide(request("shared__run_action"))).toStrictEqual({
      decision: "ask",
    });
  });
});
