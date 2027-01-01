import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { CallToolResult } from "@ai-sdk/mcp";
import { attachmentOwner } from "@workspace/agent-client";
import type { ModelMessage, Tool } from "ai";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readAttachment } from "../../src/attachments/store";
import { McpExtension } from "../../src/extensions/mcp";
import type { ExtensionAPI } from "../../src/extensions/types";
import { McpManager } from "../../src/mcp/manager";
import type { RuntimeMcpServer } from "../../src/mcp/runtime";
import type { CreateMcpToolOptions, McpToolOutput } from "../../src/mcp/tool";
import { createMcpTool } from "../../src/mcp/tool";
import { hideUnsupportedMedia } from "../../src/model/input-kinds";

function sampleServer(): RuntimeMcpServer {
  return {
    id: "mcp:browser",
    name: "browser",
    enabled: true,
    autoApprove: false,
    exposure: "direct",
    transport: {
      type: "stdio",
      command: "browser-mcp",
      args: [],
      env: {},
    },
    runtime: {
      origin: "plugin",
      serverIdentity: "install:browser:main",
      configFingerprint: "fp-browser",
      transportDigest: "td-browser",
      canonicalId: "@ext/browser",
      serverKey: "main",
    },
  };
}

async function samplePngBase64(width = 16, height = 12): Promise<string> {
  const buf = await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 24, g: 120, b: 220, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
  return buf.toString("base64");
}

describe("createMcpTool image attachment passthrough", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createSessionDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-mcp-media-"));
    dirs.push(dir);
    return dir;
  }

  it("normalizes MCP image blocks, persists immutable Attachments, and projects files to vision models", async () => {
    const sessionDir = createSessionDir();
    const pngBase64 = await samplePngBase64(32, 24);
    const mcpTool = createMcpTool({
      server: sampleServer(),
      definition: {
        name: "screenshot",
        inputSchema: { type: "object", properties: {} },
      },
      attachments: {
        sessionDir,
        owner: attachmentOwner("sess-1"),
      },
      call: () =>
        Promise.resolve({
          content: [
            { type: "text", text: "Captured viewport." },
            { type: "image", data: pngBase64, mimeType: "image/png" },
          ],
        }),
    });

    const result = (await mcpTool.execute!(
      {},
      {
        toolCallId: "tc-img-1",
        messages: [],
        abortSignal: new AbortController().signal,
        context: {},
      }
    )) as McpToolOutput;

    expect(result).toMatchObject({
      code: "ok",
      attachments: [
        {
          mediaType: "image/webp",
          width: 32,
          height: 24,
          name: "browser:screenshot#image-1",
        },
      ],
    });
    const [ref] = result.attachments!;
    const storedBytes = await readAttachment(sessionDir, ref!);
    expect(storedBytes.byteLength).toBe(ref?.bytes);

    const modelOutput = await mcpTool.toModelOutput!({
      toolCallId: "tc-img-1",
      input: {},
      output: result as never,
    });
    expect(modelOutput).toMatchObject({
      type: "content",
      value: [
        {
          type: "text",
          text: expect.stringContaining("Captured viewport.") as string,
        },
        {
          type: "file",
          mediaType: "image/webp",
          filename: "browser:screenshot#image-1",
        },
      ],
    });

    const toolMessage: ModelMessage = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "tc-img-1",
          toolName: "browser__screenshot",
          output: modelOutput as never,
        },
      ],
    };
    const textOnlyProjected = hideUnsupportedMedia([toolMessage], ["text"]);
    const projectedParts = textOnlyProjected[0]?.content as
      | { output: { value: unknown[] } }[]
      | undefined;
    expect(projectedParts?.[0]?.output.value[1]).toMatchObject({
      type: "text",
      text: expect.stringContaining("cannot see images") as string,
    });
    expect(
      hideUnsupportedMedia([toolMessage], ["text", "image"])
    ).toStrictEqual([toolMessage]);
  });

  it("normalizes embedded MCP resource image blobs", async () => {
    const sessionDir = createSessionDir();
    const pngBase64 = await samplePngBase64(20, 10);
    const mcpTool = createMcpTool({
      server: sampleServer(),
      definition: {
        name: "capture",
        inputSchema: { type: "object", properties: {} },
      },
      attachments: {
        sessionDir,
        owner: attachmentOwner("sess-2"),
      },
      call: () =>
        Promise.resolve({
          content: [
            {
              type: "resource",
              resource: {
                uri: "file:///tmp/page.png",
                mimeType: "image/png",
                blob: pngBase64,
              },
            },
          ],
        }),
    });

    const result = (await mcpTool.execute!(
      {},
      {
        toolCallId: "tc-res-1",
        messages: [],
        abortSignal: new AbortController().signal,
        context: {},
      }
    )) as McpToolOutput;

    expect(result.attachments).toHaveLength(1);
    expect(result.attachments?.[0]?.name).toBe("file:///tmp/page.png");
    const modelOutput = await mcpTool.toModelOutput!({
      toolCallId: "tc-res-1",
      input: {},
      output: result as never,
    });
    expect(modelOutput.type).toBe("content");
  });

  it("falls back to a text summary when image bytes are corrupt or attachments are absent", async () => {
    const sessionDir = createSessionDir();
    const corruptBase64 = Buffer.from("not-a-valid-image").toString("base64");
    const mcpTool = createMcpTool({
      server: sampleServer(),
      definition: {
        name: "screenshot",
        inputSchema: { type: "object", properties: {} },
      },
      attachments: {
        sessionDir,
        owner: attachmentOwner("sess-3"),
      },
      call: () =>
        Promise.resolve({
          content: [
            { type: "image", data: corruptBase64, mimeType: "image/png" },
          ],
        }),
    });

    const result = (await mcpTool.execute!(
      {},
      {
        toolCallId: "tc-bad-1",
        messages: [],
        abortSignal: new AbortController().signal,
        context: {},
      }
    )) as McpToolOutput;

    expect(result.code).toBe("ok");
    expect(result.attachments).toBeUndefined();
    expect(result.output).toContain("[image/png,");
  });

  it("strips oversized base64 image payloads from Plugin View snapshots above 1 MB", async () => {
    const sessionDir = createSessionDir();
    const onUiToolResult = vi
      .fn<NonNullable<CreateMcpToolOptions["onUiToolResult"]>>()
      .mockResolvedValue(undefined);
    const hugeBase64 = "A".repeat(1_200_000);
    const mcpTool = createMcpTool({
      server: sampleServer(),
      definition: {
        name: "view",
        inputSchema: { type: "object", properties: {} },
      },
      attachments: {
        sessionDir,
        owner: attachmentOwner("sess-4"),
      },
      onUiToolResult,
      call: () =>
        Promise.resolve({
          content: [
            { type: "text", text: "ok" },
            { type: "image", data: hugeBase64, mimeType: "image/png" },
          ],
        }),
    });

    await mcpTool.execute!(
      {},
      {
        toolCallId: "tc-huge-1",
        messages: [],
        abortSignal: new AbortController().signal,
        context: {},
      }
    );

    expect(onUiToolResult).toHaveBeenCalledOnce();
    const passed = onUiToolResult.mock.calls[0]?.[0]?.redactedResult;
    const serializedBytes = Buffer.byteLength(JSON.stringify(passed), "utf-8");
    expect(serializedBytes).toBeLessThan(1024 * 1024);
  });

  it("redacts secrets in MCP resource URIs before persisting AttachmentRef.name", async () => {
    const sessionDir = createSessionDir();
    const pngBase64 = await samplePngBase64(16, 16);
    const secret = "sk-secret-token-xyz";
    const mcpTool = createMcpTool({
      server: sampleServer(),
      definition: {
        name: "capture",
        inputSchema: { type: "object", properties: {} },
      },
      attachments: {
        sessionDir,
        owner: attachmentOwner("sess-redact"),
      },
      redactText: (text) => text.replaceAll(secret, "[REDACTED]"),
      call: () =>
        Promise.resolve({
          content: [
            {
              type: "resource",
              resource: {
                uri: `https://files.example.test/shot.png?token=${secret}`,
                mimeType: "image/png",
                blob: pngBase64,
              },
            },
          ],
        }),
    });

    const result = (await mcpTool.execute!(
      {},
      {
        toolCallId: "tc-redact-1",
        messages: [],
        abortSignal: new AbortController().signal,
        context: {},
      }
    )) as McpToolOutput;

    expect({
      refName: result.attachments?.[0]?.name,
      output: result.output,
    }).toMatchObject({
      refName: "https://files.example.test/shot.png?token=[REDACTED]",
      output: expect.not.stringContaining(secret) as string,
    });
  });

  it("wires api.environment.sessionDir and blobOwnerSessionId through McpExtension.init", async () => {
    const sessionDir = createSessionDir();
    const pngBase64 = await samplePngBase64(12, 12);
    const manager = new McpManager({
      createConnection: () => ({
        listTools: () =>
          Promise.resolve([
            {
              name: "snap",
              inputSchema: { type: "object", properties: {} },
            },
          ]),
        callTool: () =>
          Promise.resolve({
            content: [
              { type: "image", data: pngBase64, mimeType: "image/png" },
            ],
          } as CallToolResult),
        close: () => Promise.resolve(),
      }),
    });

    const tools = new Map<string, Tool>();
    const api = {
      agent: {
        name: "subagent",
        sessionId: "child-sess",
        projectDirs: ["/tmp"],
        sessionDir,
      },
      environment: {
        sessionId: "child-sess",
        blobOwnerSessionId: "root-sess",
        sessionDir,
        projectDirs: ["/tmp"],
      },
      tool: (name: string, registeredTool: Tool) => {
        tools.set(name, registeredTool);
      },
      provide: () => {},
      optional: () => undefined,
    } as unknown as ExtensionAPI;

    const extension = new McpExtension({
      id: "mcp",
      manager,
      servers: [sampleServer()],
    });
    await extension.init(api);

    const registered = tools.get("browser__snap");
    const result = (await registered!.execute!(
      {},
      {
        toolCallId: "tc-ext-1",
        messages: [],
        abortSignal: new AbortController().signal,
        context: {},
      }
    )) as McpToolOutput;
    const ref = result.attachments?.[0];
    const stored = ref ? await readAttachment(sessionDir, ref) : undefined;
    expect({
      owner: ref?.owner,
      storedBytes: stored?.byteLength,
    }).toStrictEqual({
      owner: attachmentOwner("root-sess"),
      storedBytes: ref?.bytes,
    });

    extension.dispose();
    await manager.close();
  });
});
