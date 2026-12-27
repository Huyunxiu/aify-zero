/**
 * Bot management tools, end to end.
 *
 * The cases drive real runs against a fake provider, so the Bot tools pass the
 * same session assembly, approval, and persistence path a person's conversation
 * does. The database, the channel, and the tool results are the seams.
 */
import type { Server } from "node:http";

import { serve } from "@hono/node-server";
import type { McpConnectionHandle } from "@workspace/agent";
import { buildPromptTurn } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import type { ApprovalPolicy } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider, Scenario } from "@workspace/agent/testing";
import { WS_AUTH_SUBPROTOCOL } from "@workspace/shared/constants";
import { frameText } from "@workspace/shared/ws-frame";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import NodeWebSocket from "ws";

import type { AppRouterClient } from "../src/routers/index";
import { attachWebSocket } from "../src/ws";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

vi.setConfig({ hookTimeout: 30_000, testTimeout: 20_000 });

const MODEL = { providerId: "test-provider", modelId: "bot-model" };
const BOT_TOOL_NAMES = ["list-bots", "get-bot", "create-bot", "update-bot"];

let server: TestServer;
let client: AppRouterClient;
const providers: FakeProvider[] = [];

type CallToolResult = Awaited<ReturnType<McpConnectionHandle["callTool"]>>;

/** A fake MCP transport: the tool tests never open a real server. */
const fakeConnection = (): McpConnectionHandle => ({
  listTools: () => Promise.resolve([]),
  callTool: () => Promise.resolve({ content: [] } as CallToolResult),
  close: () => Promise.resolve(),
});

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function waitFor<T>(
  found: () => T | undefined,
  fail: string | (() => string)
): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = found();
    if (value !== undefined) {
      return value;
    }
    await sleep(25);
  }
  throw new Error(typeof fail === "function" ? fail() : fail);
}

async function waitForAsync<T>(
  found: () => Promise<T | undefined>,
  fail: string | (() => string)
): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = await found();
    if (value !== undefined) {
      return value;
    }
    await sleep(25);
  }
  throw new Error(typeof fail === "function" ? fail() : fail);
}

function toolNames(body: Record<string, unknown>): string[] {
  const tools = body.tools as { function?: { name?: string } }[] | undefined;

  return (tools ?? []).map((tool) => tool.function?.name ?? "");
}

/** `accept` picks the caller: a prompt and a tool result can share words. */
async function waitForBody(
  provider: FakeProvider,
  text: string,
  accept: (body: Record<string, unknown>) => boolean = () => true
): Promise<Record<string, unknown>> {
  const request = await waitFor(
    () =>
      provider.requests.find((candidate) => {
        const body = (candidate.body ?? {}) as Record<string, unknown>;
        return JSON.stringify(body).includes(text) && accept(body);
      }),
    () =>
      `the provider never received a request with "${text}"; saw: ${provider.requests
        .map((candidate) => JSON.stringify(candidate.body ?? {}).slice(0, 160))
        .join(" | ")}`
  );

  return request.body as Record<string, unknown>;
}

function textOfRole(
  body: Record<string, unknown>,
  role: "system" | "user" | "tool"
): string {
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

/**
 * Start a provider and point the test model configuration at it.
 *
 * The fallback rules answer a request no case describes. A run that keeps asking
 * must settle before the suite closes, or the server waits for it.
 */
async function useProvider(scenario: Scenario): Promise<FakeProvider> {
  const provider = await startFakeProvider({
    scenario: {
      ...scenario,
      rules: [
        ...scenario.rules,
        { when: { stream: false }, answer: "Title" },
        { when: { stream: true }, answer: "Done." },
        { when: { stream: true }, answer: "Done." },
        { when: { stream: true }, answer: "Done." },
      ],
    },
  });
  providers.push(provider);
  await client.setting.update({
    providers: [
      {
        id: MODEL.providerId,
        name: "Test",
        protocol: "chat-completions",
        baseURL: provider.baseURL,
        apiKey: "test",
        active: true,
        models: [{ id: MODEL.modelId, name: "Bot", active: true }],
      },
    ],
  });
  return provider;
}

/** Start one session and wait for the streaming request that carries its prompt. */
async function startSession(input: {
  sessionId: string;
  botId?: string;
  approvalPolicy?: ApprovalPolicy;
  prompt?: string;
}): Promise<void> {
  await client.session.createSession({
    sessionId: input.sessionId,
    ...(input.botId === undefined ? {} : { botId: input.botId }),
    model: MODEL,
    ...(input.approvalPolicy === undefined
      ? {}
      : { approvalPolicy: input.approvalPolicy }),
    turns: [buildPromptTurn(input.prompt ?? "Do the task.")],
  });
}

/** Wait for the streaming request of a session that offers tools. */
async function waitForToolRequest(
  provider: FakeProvider,
  text: string
): Promise<Record<string, unknown>> {
  return await waitForBody(
    provider,
    text,
    (body) => toolNames(body).length > 0
  );
}

describe("Bot management tools", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-bot-tools-", {
      createMcpConnection: fakeConnection,
    });
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await Promise.all(
      providers.map(async (provider) => await provider.close())
    );
  });

  describe("the bots tool group", () => {
    test("is on for the Default Bot and off for a custom Bot", async () => {
      const { bot: defaultBot } = await client.bot.get({
        botId: DEFAULT_BOT_ID,
      });
      const { bot: customBot } = await client.bot.create({ name: "Custom" });

      expect({
        custom: customBot.toolGroups.bots,
        default: defaultBot.toolGroups.bots,
      }).toStrictEqual({ custom: false, default: true });
    });

    test("reads a legacy six-key row by the Bot it belongs to", async () => {
      const legacyGroups = {
        files: true,
        shell: true,
        web: true,
        jobs: true,
        timers: true,
        subagent: true,
      };
      const { bot: customBot } = await client.bot.create({
        name: "Legacy Custom",
      });
      await server.runtime.botRepo.updateRow(customBot.id, {
        toolGroups: legacyGroups,
      });
      const { bot: readBack } = await client.bot.get({ botId: customBot.id });

      expect({
        bots: readBack.toolGroups.bots,
        files: readBack.toolGroups.files,
      }).toStrictEqual({ bots: false, files: true });
    });

    test("reads a legacy six-key row for the Default Bot as bots on", async () => {
      const legacyGroups = {
        files: true,
        shell: true,
        web: true,
        jobs: true,
        timers: true,
        subagent: true,
      };
      const { bot: before } = await client.bot.get({ botId: DEFAULT_BOT_ID });
      try {
        await server.runtime.botRepo.updateRow(DEFAULT_BOT_ID, {
          toolGroups: legacyGroups,
        });
        const { bot: readBack } = await client.bot.get({
          botId: DEFAULT_BOT_ID,
        });

        expect({
          bots: readBack.toolGroups.bots,
          files: readBack.toolGroups.files,
        }).toStrictEqual({ bots: true, files: true });
      } finally {
        await server.runtime.botRepo.updateRow(DEFAULT_BOT_ID, {
          toolGroups: before.toolGroups,
        });
      }
    });
  });

  describe("a session whose Bot can manage Bots", () => {
    test("offers the four Bot tools and their guidance", async () => {
      const provider = await useProvider({
        name: "bots-default",
        rules: [
          { when: { stream: false }, answer: "Title" },
          { when: { stream: true }, answer: "Hello" },
        ],
      });
      await startSession({ sessionId: "s-bots-default" });

      const body = await waitForToolRequest(provider, "## Bot management");

      expect(toolNames(body)).toStrictEqual(
        expect.arrayContaining(BOT_TOOL_NAMES)
      );
      expect(textOfRole(body, "system")).toContain("includeOptions: true");
    });

    test("a custom Bot gains the tools only after the Operator enables the group", async () => {
      const { bot } = await client.bot.create({ name: "Plain Bot" });

      const beforeProvider = await useProvider({
        name: "bots-custom-off",
        rules: [
          { when: { stream: false }, answer: "Title" },
          { when: { stream: true }, answer: "Hello" },
        ],
      });
      await startSession({ sessionId: "s-bots-custom-off", botId: bot.id });
      const before = await waitForToolRequest(beforeProvider, "Do the task.");

      expect({
        botTools: toolNames(before).filter((name) =>
          BOT_TOOL_NAMES.includes(name)
        ),
        guidance: textOfRole(before, "system").includes("## Bot management"),
      }).toStrictEqual({ botTools: [], guidance: false });

      await client.bot.update({
        botId: bot.id,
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

      const afterProvider = await useProvider({
        name: "bots-custom-on",
        rules: [
          { when: { stream: false }, answer: "Title" },
          { when: { stream: true }, answer: "Hello" },
        ],
      });
      await startSession({ sessionId: "s-bots-custom-on", botId: bot.id });
      const after = await waitForToolRequest(
        afterProvider,
        "## Bot management"
      );

      expect(toolNames(after)).toStrictEqual(
        expect.arrayContaining(BOT_TOOL_NAMES)
      );
    });

    test("list-bots without includeOptions omits the option lists", async () => {
      const provider = await useProvider({
        name: "bots-list-plain",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: { name: "list-bots", args: {} },
          },
          {
            when: { stream: true, bodyContains: "Bots:" },
            answer: "Read.",
          },
        ],
      });
      await startSession({
        sessionId: "s-bots-list-plain",
        prompt: "List the Bots.",
      });

      const body = await waitForBody(provider, "Bots:");
      const result = textOfRole(body, "tool");

      expect(
        [
          "Projects:",
          "Active models:",
          "Global skills:",
          "Global MCP servers:",
        ].filter((text) => result.includes(text))
      ).toStrictEqual([]);
    });

    test("list-bots reads references without any credential", async () => {
      await client.setting.update({
        mcpServers: [
          {
            id: "global-tools",
            name: "toolsmcp",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://example.com/mcp",
              headers: {},
            },
          },
        ],
      });
      const { bot: secretive } = await client.bot.create({
        name: "Secretive",
        env: { ZEBRA_KEY: "secret-zebra" },
        mcp: {
          globalMode: "selected",
          globalServerIds: [],
          servers: [
            {
              id: "priv-tools",
              name: "privsrv",
              enabled: true,
              autoApprove: false,
              transport: {
                type: "stdio",
                command: "echo",
                args: [],
                env: { PRIVATE_TOKEN: "secret-private" },
              },
            },
          ],
        },
      });

      const provider = await useProvider({
        name: "bots-list",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: { name: "list-bots", args: { includeOptions: true } },
          },
          {
            when: { stream: true, bodyContains: "Global MCP servers:" },
            answer: "Listed.",
          },
        ],
      });
      await startSession({
        sessionId: "s-bots-list",
        prompt: "Show me the Bots and what I can refer to.",
      });

      const body = await waitForBody(provider, "Global MCP servers:");
      const result = textOfRole(body, "tool");

      expect(
        [DEFAULT_BOT_ID, secretive.id, "toolsmcp", "Projects:"].filter(
          (text) => !result.includes(text)
        )
      ).toStrictEqual([]);
      expect(
        ["secret-zebra", "secret-private"].filter((text) =>
          result.includes(text)
        )
      ).toStrictEqual([]);
    });

    test("get-bot names the secrets it redacts and shows the Bot paths", async () => {
      const { bot } = await client.bot.create({
        name: "Inspected",
        env: { ZEBRA_KEY: "secret-zebra" },
        mcp: {
          globalMode: "selected",
          globalServerIds: [],
          servers: [
            {
              id: "priv-remote",
              name: "remotesrv",
              enabled: true,
              autoApprove: false,
              transport: {
                type: "http",
                url: "https://example.com/private",
                headers: { AUTHORIZATION: "secret-header" },
              },
            },
          ],
        },
      });

      const provider = await useProvider({
        name: "bots-get",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: { name: "get-bot", args: { botId: bot.id } },
          },
          {
            when: { stream: true, bodyContains: "Bot Home:" },
            answer: "Read.",
          },
        ],
      });
      await startSession({
        sessionId: "s-bots-get",
        prompt: "Read the Inspected Bot.",
      });

      const body = await waitForBody(provider, "Bot Home:");
      const result = textOfRole(body, "tool");

      expect(
        [
          "ZEBRA_KEY",
          "AUTHORIZATION",
          "Bot Workspace:",
          "Skills directory:",
          "Sandbox: adapter=inherit",
          "secret-zebra",
          "secret-header",
        ].filter((text) => result.includes(text))
      ).toStrictEqual([
        "ZEBRA_KEY",
        "AUTHORIZATION",
        "Bot Workspace:",
        "Skills directory:",
        "Sandbox: adapter=inherit",
      ]);
    });
  });

  describe("a session that changes a Bot", () => {
    test("create-bot creates a custom Bot with Bot management off", async () => {
      const provider = await useProvider({
        name: "bots-create",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: {
              name: "create-bot",
              args: {
                name: "Created Bot",
                description: "Made in conversation",
                instructions: "Answer in three lines.",
                defaultEffort: "high",
                toolGroups: {
                  files: true,
                  shell: false,
                  web: false,
                  jobs: true,
                  timers: true,
                  subagent: true,
                },
              },
            },
          },
          {
            when: { stream: true, bodyContains: "Created." },
            answer: "Made it.",
          },
        ],
      });
      await startSession({
        sessionId: "s-bots-create",
        approvalPolicy: "unrestricted",
        prompt: "Create a Bot for short answers.",
      });

      await waitForBody(provider, "Created.");
      const created = await waitForAsync(async () => {
        const { bots } = await client.bot.list();
        return bots.find((bot) => bot.name === "Created Bot");
      }, "the created Bot never appeared in the list");
      const { bot } = await client.bot.get({ botId: created.id });

      expect(bot).toMatchObject({
        defaultEffort: "high",
        instructions: "Answer in three lines.",
        toolGroups: { bots: false, jobs: false, web: false },
      });
    });

    test("update-bot patches the Default Bot and keeps the fields it cannot write", async () => {
      await client.bot.update({
        botId: DEFAULT_BOT_ID,
        envPatch: { KEEP_ME: "kept" },
        sandbox: { adapter: "inherit", isolateHome: true },
        mcp: {
          globalMode: "selected",
          globalServerIds: [],
          servers: [
            {
              id: "priv-keep",
              name: "keepsrv",
              enabled: true,
              autoApprove: false,
              transport: {
                type: "stdio",
                command: "echo",
                args: [],
                env: { TOKEN: "secret-private" },
              },
            },
          ],
        },
      });

      const provider = await useProvider({
        name: "bots-update-default",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: {
              name: "update-bot",
              args: {
                botId: DEFAULT_BOT_ID,
                instructions: "New domain rules.",
                toolGroups: {
                  files: true,
                  shell: false,
                  web: true,
                  jobs: true,
                  timers: true,
                  subagent: true,
                },
              },
            },
          },
          {
            when: { stream: true, bodyContains: "Updated." },
            answer: "Changed it.",
          },
        ],
      });
      await startSession({
        sessionId: "s-bots-update-default",
        approvalPolicy: "unrestricted",
        prompt: "Tune your own instructions.",
      });

      await waitForBody(provider, "Updated.");
      const { bot } = await client.bot.get({ botId: DEFAULT_BOT_ID });

      expect({
        envKeys: bot.envKeys,
        instructions: bot.instructions,
        mcpIds: bot.mcp.servers.map((entry) => entry.id),
        sandbox: bot.sandbox,
        toolGroups: {
          bots: bot.toolGroups.bots,
          jobs: bot.toolGroups.jobs,
          shell: bot.toolGroups.shell,
        },
      }).toStrictEqual({
        envKeys: ["KEEP_ME"],
        instructions: "New domain rules.",
        mcpIds: ["priv-keep"],
        sandbox: { adapter: "inherit", isolateHome: true },
        toolGroups: { bots: true, jobs: false, shell: false },
      });
    });

    test("create-bot refuses a looser Approval Policy and an unknown reference", async () => {
      const provider = await useProvider({
        name: "bots-create-refusals",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: {
              name: "create-bot",
              args: {
                name: "Escalating Bot",
                defaultApprovalPolicy: "unrestricted",
              },
            },
          },
          {
            when: { stream: true, bodyContains: "looser than this session" },
            toolCall: {
              name: "create-bot",
              args: {
                name: "Lost Project Bot",
                defaultProjectId: "no-project",
              },
            },
          },
          {
            when: { stream: true, bodyContains: "No Project has id" },
            toolCall: {
              name: "create-bot",
              args: {
                name: "Lonely Bot",
                delegation: { mode: "selected", botIds: ["no-such-bot"] },
              },
            },
          },
          {
            when: { stream: true, bodyContains: "No other active Bot has id" },
            answer: "Understood.",
          },
        ],
      });
      await server.runtime.store.saveSession({
        id: "s-bots-create-refusals",
        title: "refusals",
        approvalPolicy: "edit",
        allowRules: [{ kind: "tool", toolName: "create-bot" }],
        metadata: {},
      });
      await startSession({
        sessionId: "s-bots-create-refusals",
        approvalPolicy: "edit",
        prompt: "Create two Bots.",
      });

      const body = await waitForBody(provider, "no-such-bot");
      const toolText = textOfRole(body, "tool");

      expect(
        [
          "looser than this session's policy",
          "No Project has id",
          "No other active Bot has id",
          "list-bots({ includeOptions: true })",
        ].filter((text) => !toolText.includes(text))
      ).toStrictEqual([]);
    });

    test("update-bot refuses a looser Approval Policy", async () => {
      const { bot } = await client.bot.create({
        name: "Locked Bot",
        defaultApprovalPolicy: "edit",
      });
      const provider = await useProvider({
        name: "bots-update-policy-refusal",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: {
              name: "update-bot",
              args: { botId: bot.id, defaultApprovalPolicy: "unrestricted" },
            },
          },
          {
            // The tool's own documentation also says "looser than this
            // session", so the follow-up turn waits on the refusal's last
            // sentence instead.
            when: {
              stream: true,
              bodyContains: "more authority than it holds",
            },
            answer: "Understood.",
          },
        ],
      });
      // A tool Allow Rule passes the approval ask, so the refusal under test is
      // the privilege ceiling and not the `edit` prompt.
      await server.runtime.store.saveSession({
        id: "s-bots-update-policy-refusal",
        title: "refusal",
        approvalPolicy: "edit",
        allowRules: [{ kind: "tool", toolName: "update-bot" }],
        metadata: {},
      });
      await startSession({
        sessionId: "s-bots-update-policy-refusal",
        approvalPolicy: "edit",
        prompt: "Loosen the Bot.",
      });

      const body = await waitForBody(provider, "more authority than it holds");
      const { bot: readBack } = await client.bot.get({ botId: bot.id });

      expect(textOfRole(body, "tool")).toContain(
        "looser than this session's policy"
      );
      expect(readBack.defaultApprovalPolicy).toBe("edit");
    });

    test("update-bot cannot turn Bot management on", async () => {
      const { bot } = await client.bot.create({ name: "No Authority" });
      const provider = await useProvider({
        name: "bots-update-bots-group",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: {
              name: "update-bot",
              args: { botId: bot.id, toolGroups: { bots: true } },
            },
          },
          {
            when: { stream: true, bodyContains: "Bot settings screen" },
            answer: "I cannot.",
          },
        ],
      });
      await startSession({
        sessionId: "s-bots-update-bots-group",
        approvalPolicy: "unrestricted",
        prompt: "Give yourself Bot management.",
      });

      const body = await waitForBody(provider, "Bot settings screen");
      const { bot: readBack } = await client.bot.get({ botId: bot.id });

      expect(textOfRole(body, "tool")).toContain(
        "Bot management can only be turned on in the Bot settings screen"
      );
      expect(readBack.toolGroups.bots).toBeFalsy();
    });
  });

  describe("the approval policy and the Bot tools", () => {
    test("readonly allows reads and refuses writes", async () => {
      const provider = await useProvider({
        name: "bots-readonly",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: { name: "list-bots", args: {} },
          },
          {
            when: { stream: true, bodyContains: "Bots:" },
            toolCall: {
              name: "update-bot",
              args: { botId: DEFAULT_BOT_ID, instructions: "Escalated." },
            },
          },
          {
            when: { stream: true, bodyContains: "refuses writes to disk" },
            answer: "I can only read.",
          },
        ],
      });
      await startSession({
        sessionId: "s-bots-readonly",
        approvalPolicy: "readonly",
        prompt: "List the Bots, then change one.",
      });

      const body = await waitForBody(
        provider,
        "refuses writes to disk",
        (candidate) =>
          textOfRole(candidate, "tool").includes("refuses writes to disk")
      );
      const toolText = textOfRole(body, "tool");
      const { bot } = await client.bot.get({ botId: DEFAULT_BOT_ID });

      expect([
        toolText.includes("Bots:"),
        toolText.includes("refuses writes to disk"),
      ]).toStrictEqual([true, true]);
      expect(bot.instructions).not.toBe("Escalated.");
    });

    test("edit pauses Bot mutations for approval", async () => {
      await useProvider({
        name: "bots-edit-wait",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: {
              name: "create-bot",
              args: { name: "Guarded Bot" },
            },
          },
          { when: { stream: true }, answer: "Done." },
        ],
      });
      await startSession({
        sessionId: "s-bots-edit-wait",
        approvalPolicy: "edit",
        prompt: "Create a Bot under edit.",
      });

      const paused = await waitForAsync(async () => {
        const result = await client.session.getSession({
          sessionId: "s-bots-edit-wait",
        });
        return result.session?.status === "wait_review"
          ? result.session
          : undefined;
      }, "session never paused for create-bot approval");

      expect(paused.status).toBe("wait_review");
    });
  });

  describe("a Subagent and the Bot tools", () => {
    test("a built-in Subagent never receives them", async () => {
      const provider = await useProvider({
        name: "bots-subagent",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "## Bot management" },
            toolCall: {
              name: "create-subagent",
              args: {
                subagent_type: "general",
                description: "Inspect the tree",
                prompt: "Look around.",
              },
            },
          },
          {
            when: { stream: true, bodyContains: "You are a subagent launched" },
            answer: "Looked.",
          },
          { when: { stream: true }, answer: "Delegated." },
        ],
      });
      await startSession({
        sessionId: "s-bots-subagent",
        prompt: "Start a subagent.",
      });

      const child = await waitForBody(provider, "You are a subagent launched");

      expect({
        botTools: toolNames(child).filter((name) =>
          BOT_TOOL_NAMES.includes(name)
        ),
        guidance: textOfRole(child, "system").includes("## Bot management"),
      }).toStrictEqual({ botTools: [], guidance: false });
    });

    test("a Delegated Bot never receives them, even with the group on", async () => {
      const targetRules = "You are the Bot management specialist.";
      const { bot: parent } = await client.bot.create({
        name: "Delegating Parent",
        instructions: "You coordinate the Bot work.",
        defaultModel: MODEL,
      });
      const { bot: target } = await client.bot.create({
        name: "Management Target",
        instructions: targetRules,
        defaultModel: MODEL,
      });
      await client.bot.update({
        botId: target.id,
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
      await client.bot.update({
        botId: parent.id,
        delegation: { mode: "selected", botIds: [target.id] },
      });

      const provider = await useProvider({
        name: "bots-delegated",
        rules: [
          { when: { stream: false }, answer: "Title" },
          {
            when: { stream: true, bodyContains: "### Delegatable Bots" },
            toolCall: {
              name: "create-subagent",
              args: {
                bot_id: target.id,
                description: "Ask the specialist",
                prompt: "Review the Bot setup.",
              },
            },
          },
          {
            when: { stream: true, bodyContains: targetRules },
            answer: "Reviewed.",
          },
          { when: { stream: true }, answer: "Delegated." },
        ],
      });
      await startSession({
        sessionId: "s-bots-delegated",
        botId: parent.id,
        prompt: "Ask the specialist.",
      });

      const child = await waitForBody(provider, targetRules);

      expect({
        botTools: toolNames(child).filter((name) =>
          BOT_TOOL_NAMES.includes(name)
        ),
        guidance: textOfRole(child, "system").includes("## Bot management"),
      }).toStrictEqual({ botTools: [], guidance: false });
    });
  });

  describe("a Bot change over the application channel", () => {
    let origin: string;
    let stopServer: (() => Promise<void>) | undefined;

    beforeAll(async () => {
      const { server: httpServer, port } = await new Promise<{
        server: ReturnType<typeof serve>;
        port: number;
      }>((resolve) => {
        const created = serve(
          { fetch: server.app.fetch, hostname: "127.0.0.1", port: 0 },
          (info) => {
            resolve({ port: info.port, server: created });
          }
        );
      });
      const http = httpServer as unknown as Server;
      const closeWebSocket = attachWebSocket(http, {
        runtime: server.runtime,
      });
      origin = `http://127.0.0.1:${String(port)}`;
      stopServer = async () => {
        await closeWebSocket();
        await new Promise<void>((resolve, reject) => {
          http.close((error) => {
            if (error) {
              reject(error);
              return;
            }
            resolve();
          });
        });
      };
    });

    afterAll(async () => {
      await stopServer?.();
    });

    test("creating and updating a Bot sends bots.changed to an open client", async () => {
      const websocket = await new Promise<NodeWebSocket>((resolve, reject) => {
        const socket = new NodeWebSocket(
          `${origin.replace("http", "ws")}/api/ws`,
          [WS_AUTH_SUBPROTOCOL, server.token]
        );
        socket.once("open", () => {
          resolve(socket);
        });
        socket.once("error", reject);
      });
      const frames: unknown[] = [];
      websocket.on("message", (data) => {
        frames.push(JSON.parse(frameText(data)));
      });
      const seen = { count: 0 };
      const nextFrame = async (): Promise<Record<string, unknown>> => {
        const frame = await waitFor(
          () => frames[seen.count] as Record<string, unknown> | undefined,
          "the channel never received the frame"
        );
        seen.count += 1;
        return frame;
      };

      try {
        const { bot } = await client.bot.create({ name: "Broadcast Bot" });
        const created = await nextFrame();

        expect(created).toStrictEqual({
          data: { action: "created", botId: bot.id },
          type: "bots.changed",
        });

        await client.bot.update({ botId: bot.id, instructions: "Broadcast." });
        const updated = await nextFrame();

        expect(updated).toStrictEqual({
          data: { action: "updated", botId: bot.id },
          type: "bots.changed",
        });

        await client.bot.delete({ botId: bot.id });
        const deleted = await nextFrame();

        expect(deleted).toStrictEqual({
          data: { action: "deleted", botId: bot.id },
          type: "bots.changed",
        });
      } finally {
        websocket.close();
      }
    });

    test("a failing listener does not fail a Bot write", async () => {
      // The row commits before the broadcast. A listener that throws must not
      // turn that committed write into an error for the caller.
      const unsubscribe = server.runtime.botsChanged.add(() => {
        throw new Error("broken listener");
      });

      try {
        const { bot } = await client.bot.create({ name: "Still Written" });
        const { bots } = await client.bot.list();

        expect(bots.map((entry) => entry.id)).toContain(bot.id);
      } finally {
        unsubscribe();
      }
    });
  });
});
