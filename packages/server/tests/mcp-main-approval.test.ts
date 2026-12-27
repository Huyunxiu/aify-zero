/**
 * MCP Tools in a main session reach the approval seam through the server's
 * `createMcpApprovalAdapter`. The fake MCP server records every call, so a
 * refusal is proven by the missing call as well as by the refusal sentence.
 */
import { buildPromptTurn } from "@workspace/agent";
import type { McpServerConfig, McpToolDefinition } from "@workspace/agent";
import { startFakeProvider } from "@workspace/agent/testing";
import type { Rule } from "@workspace/agent/testing";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import { createTestServer } from "./helpers";

const MODEL = { providerId: "test-provider", modelId: "test-model" };

const guardedServer: McpServerConfig = {
  autoApprove: false,
  enabled: true,
  exposure: "direct",
  id: "main-approval-guard",
  name: "guard",
  transport: { args: [], command: "node", env: {}, type: "stdio" },
};

const TOOLS: McpToolDefinition[] = [
  {
    description: "Delete the record.",
    inputSchema: { type: "object" },
    name: "destroy",
    annotations: { destructiveHint: true },
  },
  {
    description: "List the records.",
    inputSchema: { type: "object" },
    name: "list_records",
    annotations: { readOnlyHint: true },
  },
];

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function waitForSettled(
  client: AppRouterClient,
  sessionId: string
): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await client.session.getSession({ sessionId });
    if (result.session?.status === "done") {
      return;
    }
    await sleep(25);
  }
  throw new Error(`session "${sessionId}" did not settle`);
}

function textOfRole(body: Record<string, unknown>, role: string): string {
  const messages = body.messages as
    | { role?: string; content?: unknown }[]
    | undefined;

  return (messages ?? [])
    .filter((message) => message.role === role)
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : JSON.stringify(message.content)
    )
    .join("\n");
}

const cleanups: (() => Promise<void>)[] = [];

async function startScene(rules: Rule[]) {
  const calls: string[] = [];
  const server = await createTestServer("aify-main-approval-", {
    createMcpConnection: () => ({
      callTool: (name: string) => {
        calls.push(name);
        return Promise.resolve({ content: [] });
      },
      close: () => Promise.resolve(),
      listTools: () => Promise.resolve(TOOLS),
    }),
  });
  cleanups.push(async () => await server.close());
  vi.stubEnv("HOME", server.dir);

  const provider = await startFakeProvider({
    scenario: { name: "main-mcp-approval", rules },
  });
  cleanups.push(async () => await provider.close());

  await server.client.setting.update({
    providers: [
      {
        active: true,
        apiKey: "test",
        baseURL: provider.baseURL,
        id: MODEL.providerId,
        models: [{ active: true, id: MODEL.modelId, name: "Test" }],
        name: "Test",
        protocol: "chat-completions",
      },
    ],
  });
  const { bot } = await server.client.bot.create({
    mcp: {
      globalMode: "selected",
      globalServerIds: [],
      servers: [guardedServer],
    },
    name: "Main Approval Bot",
  });

  return { botId: bot.id, calls, client: server.client, provider };
}

describe("main-session MCP approval", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  test("readonly refuses a destructive annotated Tool before calling the server", async () => {
    const scene = await startScene([
      { when: { stream: false }, answer: "Title" },
      {
        when: { stream: true },
        toolCall: { args: {}, name: "guard__destroy" },
      },
      {
        when: { stream: true, bodyContains: "refuses writes to disk" },
        answer: "Refused.",
      },
      { when: { stream: true }, answer: "Stopped." },
    ]);
    await scene.client.session.createSession({
      approvalPolicy: "readonly",
      botId: scene.botId,
      model: MODEL,
      sessionId: "s-main-mcp-readonly",
      turns: [buildPromptTurn("Delete the record.")],
    });

    await waitForSettled(scene.client, "s-main-mcp-readonly");

    const latest = scene.provider.requests.at(-1)?.body as Record<
      string,
      unknown
    >;
    expect(textOfRole(latest, "tool")).toContain(
      "This session's approval policy refuses writes to disk."
    );
    expect(scene.calls).toStrictEqual([]);
  });

  test("readonly runs an explicitly read-only annotated Tool without a card", async () => {
    const scene = await startScene([
      { when: { stream: false }, answer: "Title" },
      {
        when: { stream: true },
        toolCall: { args: {}, name: "guard__list_records" },
      },
      { when: { stream: true }, answer: "Listed." },
    ]);
    await scene.client.session.createSession({
      approvalPolicy: "readonly",
      botId: scene.botId,
      model: MODEL,
      sessionId: "s-main-mcp-readonly-read",
      turns: [buildPromptTurn("List the records.")],
    });

    await waitForSettled(scene.client, "s-main-mcp-readonly-read");

    expect(scene.calls).toStrictEqual(["list_records"]);
  });
});
