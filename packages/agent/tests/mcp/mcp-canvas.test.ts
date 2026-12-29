import type { ExecResult } from "@workspace/sandbox";
import { describe, expect, it, vi } from "vitest";

import {
  PLUGIN_VIEW_CONTEXT_SECTION_ID,
  PLUGIN_VIEW_CONTEXT_SECTION_PRIORITY,
  PluginViewContextExtension,
} from "../../src/extensions/builtin/plugin-view-context";
import type { InstructionsSection } from "../../src/extensions/types";
import { Capabilities, PluginHookExtension } from "../../src/index";
import type {
  McpListResourcesResult,
  McpReadResourceResult,
} from "../../src/mcp/connection";
import { McpManager } from "../../src/mcp/manager";
import {
  computeMcpConfigFingerprint,
  computeMcpTransportDigest,
  mcpCredentialResourceKey,
} from "../../src/mcp/runtime";
import type { RuntimeMcpServer } from "../../src/mcp/runtime";
import type { CreateMcpToolOptions } from "../../src/mcp/tool";
import { createMcpTool } from "../../src/mcp/tool";

function builtinServer(
  overrides: Partial<RuntimeMcpServer> = {}
): RuntimeMcpServer {
  const base: RuntimeMcpServer = {
    id: "builtin:demo:main",
    name: "demo",
    enabled: true,
    autoApprove: false,
    exposure: "direct",
    transport: {
      type: "stdio",
      command: "__in_process__",
      args: [],
      env: {},
    },
    runtime: {
      origin: "builtin",
      serverIdentity: "builtin:demo:main",
      configFingerprint: "fp-demo",
      transportDigest: "td-demo",
      canonicalId: "@aify/demo",
      serverKey: "main",
      inProcessTransportKey: "builtin:demo:main",
    },
  };
  return { ...base, ...overrides };
}

describe("in-process MCP runtime metadata", () => {
  it("computes deterministic digests and empty credential key for in-process transports", () => {
    const server = builtinServer();
    expect(
      computeMcpTransportDigest(server.transport, "builtin:demo:main")
    ).toBe(computeMcpTransportDigest(server.transport, "builtin:demo:main"));
    expect(
      computeMcpTransportDigest(server.transport, "builtin:demo:other")
    ).not.toBe(
      computeMcpTransportDigest(server.transport, "builtin:demo:main")
    );
    expect(computeMcpConfigFingerprint(server, "builtin:demo:main")).not.toBe(
      computeMcpConfigFingerprint(server, "builtin:demo:other")
    );
    expect(mcpCredentialResourceKey(server)).toBe("");
  });

  it("passes readResource and listResources through McpManager leases", async () => {
    const readResource = vi
      .fn<() => Promise<McpReadResourceResult>>()
      .mockResolvedValue({
        contents: [{ uri: "ui://demo/card", text: "<h1>Hi</h1>" }],
      });
    const listResources = vi
      .fn<() => Promise<McpListResourcesResult>>()
      .mockResolvedValue({
        resources: [{ uri: "ui://demo/card", name: "Card" }],
      });
    const manager = new McpManager({
      createConnection: () => ({
        listTools: () => Promise.resolve([]),
        callTool: () => Promise.resolve({ content: [] }),
        readResource,
        listResources,
        close: () => Promise.resolve(),
      }),
    });

    const lease = await manager.acquire(builtinServer());
    await expect(lease.listResources?.()).resolves.toStrictEqual({
      resources: [{ uri: "ui://demo/card", name: "Card" }],
    });
    await expect(lease.readResource?.("ui://demo/card")).resolves.toStrictEqual(
      {
        contents: [{ uri: "ui://demo/card", text: "<h1>Hi</h1>" }],
      }
    );
    lease.release();
    await manager.close();
  });
});

describe("createMcpTool uiRef sidecar hook & redaction", () => {
  it("redacts secrets before invoking onUiToolResult and attaches lightweight uiRef", async () => {
    const onUiToolResult = vi
      .fn<NonNullable<CreateMcpToolOptions["onUiToolResult"]>>()
      .mockResolvedValue({
        snapshotId: "snap-1",
        viewHandle: "v1",
        canonicalId: "@aify/demo",
        viewId: "card",
        title: "Demo Card",
        entry: "ui://demo/card",
        trust: "untrusted-content" as const,
        serverKey: "main",
        serverName: "demo",
        toolName: "render",
      });

    const mcpTool = createMcpTool({
      server: builtinServer(),
      definition: {
        name: "render",
        inputSchema: { type: "object", properties: {} },
        meta: { ui: { resourceUri: "ui://demo/card" } },
      },
      redactText: (text) => text.replaceAll("SECRET_TOKEN", "[REDACTED]"),
      onUiToolResult,
      call: () =>
        Promise.resolve({
          content: [{ type: "text", text: "ok SECRET_TOKEN" }],
          structuredContent: { token: "SECRET_TOKEN" },
        }),
    });

    const result = await mcpTool.execute!(
      { apiKey: "SECRET_TOKEN" },
      {
        toolCallId: "tc-1",
        messages: [],
        abortSignal: new AbortController().signal,
        context: {},
      }
    );

    expect(onUiToolResult).toHaveBeenCalledOnce();
    const callArg = onUiToolResult.mock.calls[0]?.[0];
    expect(callArg?.toolInput).toStrictEqual({ apiKey: "[REDACTED]" });
    expect(callArg?.redactedResult.structuredContent).toStrictEqual({
      token: "[REDACTED]",
    });
    expect((result as { output: string }).output).not.toContain("SECRET_TOKEN");
    const modelOutput = await mcpTool.toModelOutput!({
      toolCallId: "tc-1",
      input: { apiKey: "SECRET_TOKEN" },
      output: result as never,
    });
    expect({
      snapshotId: (result as { metadata: { uiRef?: { snapshotId: string } } })
        .metadata.uiRef?.snapshotId,
      modelOutput,
    }).toStrictEqual({
      snapshotId: "snap-1",
      modelOutput: {
        type: "text",
        value: expect.stringContaining(
          "Plugin View handle: v1\nUse this handle in an `aify-view` Markdown block to embed the view inline."
        ),
      },
    });
  });
});

describe(PluginViewContextExtension, () => {
  it("registers a tail instructions section excluded from prefix digest", () => {
    const sections: InstructionsSection[] = [];
    const ext = new PluginViewContextExtension({
      id: "plugin-view-context",
      getEntries: () => [
        {
          viewKey: "demo:chart",
          title: "Sales Chart",
          content: '{"filter":"Q4"}',
          bytes: 15,
          updatedAt: 1,
        },
      ],
    });

    ext.init({
      instructionsSection: (section) => {
        sections.push(section);
      },
    } as Parameters<typeof ext.init>[0]);

    expect(sections).toHaveLength(1);
    expect(sections[0]).toMatchObject({
      id: PLUGIN_VIEW_CONTEXT_SECTION_ID,
      priority: PLUGIN_VIEW_CONTEXT_SECTION_PRIORITY,
      excludeFromPrefixDigest: true,
    });
    expect(sections[0]?.render()).toContain('{"filter":"Q4"}');
    expect(sections[0]?.renderForSubagent?.([])).toBe("");
  });
});

describe("PluginHookExtension canvas execution", () => {
  it("reuses fail counters, mutes after three failures, and reads the configured approval policy", async () => {
    const execFile = vi
      .fn<
        (
          command: string,
          args: string[],
          options: {
            stdin?: string;
            onData?: (channel: "stdout" | "stderr", chunk: Buffer) => void;
          }
        ) => Promise<ExecResult>
      >()
      .mockImplementation((_command, _args, options) => {
        options.onData?.("stderr", Buffer.from("boom"));
        return Promise.resolve({
          exitCode: 1,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        } as ExecResult);
      });
    const sandbox = {
      execFile,
      exec: (
        ...args: [
          string,
          {
            stdin?: string;
            onData?: (channel: "stdout" | "stderr", chunk: Buffer) => void;
          },
        ]
      ) => execFile(args[0], [], args[1]),
    };
    const extension = new PluginHookExtension({
      entries: [
        {
          canonicalId: "@aify/c",
          event: "PreToolUse",
          hookKey: "pre",
          pluginName: "c",
          pluginRoot: "/tmp/c",
          pluginDataDir: "/tmp/c",
          scope: "operator",
          handler: { command: "node" },
        },
      ],
      toolTimeoutMs: 10,
    });
    extension.setCanvasHost({
      environment: {
        sandbox,
        primaryProjectDir: "/tmp/project",
        sessionId: "s1",
        sessionDir: "/tmp/s1",
        projectDirs: ["/tmp/project"],
      },
      approvalPolicy: "readonly",
    });
    for (let index = 0; index < 3; index += 1) {
      await extension.callPreToolUse({
        sessionId: "s1",
        toolName: "mcp__write",
        input: { item: index },
      });
    }
    const [status] = extension.getRuntimeStatuses();
    expect(status).toMatchObject({ consecutiveFailures: 3, muted: true });
    await extension.callPreToolUse({
      sessionId: "s1",
      toolName: "mcp__write",
      input: {},
    });
    expect(execFile).toHaveBeenCalledTimes(3);
    const call = execFile.mock.calls[0] as [
      string,
      string[],
      { stdin?: string },
    ];
    const stdin = JSON.parse(String(call[2]?.stdin)) as {
      approval_policy: string;
    };
    expect(stdin.approval_policy).toBe("readonly");
    expect(Capabilities).toBeDefined();
  });
});
