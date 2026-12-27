import { buildPromptTurn } from "@workspace/agent";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider, Scenario } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

// Each case drives real runs against a fake provider; a turn can take seconds.
vi.setConfig({ hookTimeout: 30_000, testTimeout: 20_000 });

let server: TestServer;
let client: AppRouterClient;
let store: SQLiteStore;

const PARENT_MODEL = { providerId: "test-provider", modelId: "parent-model" };
const SPECIALIST_MODEL = {
  providerId: "test-provider",
  modelId: "specialist-model",
};

const TARGET_RULES = "You are the documentation specialist.";

const providers: FakeProvider[] = [];

async function waitFor<T>(
  found: () => T | undefined,
  fail: () => string
): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = found();
    if (value !== undefined) {
      return value;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
  throw new Error(fail());
}

/** `accept` picks the caller: a prompt and a tool call can share words. */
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
        .map((candidate) => JSON.stringify(candidate.body ?? {}).slice(0, 120))
        .join(" | ")}`
  );

  return request.body as Record<string, unknown>;
}

/** Structured content is stringified, so a tool result matches as JSON text. */
function textOfRole(
  body: Record<string, unknown>,
  role: "system" | "user" | "tool"
): string {
  const messages = body.messages as {
    role?: string;
    content?: unknown;
  }[];
  return messages
    .filter((message) => message.role === role)
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : JSON.stringify(message.content)
    )
    .join("\n");
}

function toolNames(body: Record<string, unknown>): string[] {
  const tools = body.tools as { function?: { name?: string } }[];

  return tools.map((tool) => tool.function?.name ?? "");
}

/** Start a provider and point the test model configuration at it. */
async function useProvider(scenario: Scenario): Promise<FakeProvider> {
  const provider = await startFakeProvider({ scenario });
  providers.push(provider);
  await client.setting.update({
    providers: [
      {
        id: PARENT_MODEL.providerId,
        name: "Test",
        protocol: "chat-completions",
        baseURL: provider.baseURL,
        apiKey: "test",
        active: true,
        models: [
          { id: PARENT_MODEL.modelId, name: "Parent", active: true },
          { id: SPECIALIST_MODEL.modelId, name: "Specialist", active: true },
        ],
      },
    ],
  });
  return provider;
}

describe("Bot delegation CRUD", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-bot-delegation-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await Promise.all(
      providers.map(async (provider) => await provider.close())
    );
  });

  test("a new Bot delegates to nothing and a write drops its own id", async () => {
    const { bot } = await client.bot.create({ name: "Parent Bot" });
    const { bot: target } = await client.bot.create({ name: "Target Bot" });
    const { bot: updated } = await client.bot.update({
      botId: bot.id,
      delegation: { mode: "selected", botIds: [bot.id, target.id] },
    });

    expect(bot.delegation).toStrictEqual({ mode: "none", botIds: [] });
    expect(updated.delegation).toStrictEqual({
      mode: "selected",
      botIds: [target.id],
    });
  });

  test("all mode stores, and the candidates name every other active Bot", async () => {
    const { bot: first } = await client.bot.create({ name: "First" });
    const { bot: second } = await client.bot.create({ name: "Second" });
    const { bot: updated } = await client.bot.update({
      botId: first.id,
      delegation: { mode: "all", botIds: [] },
    });
    const { bots } = await client.bot.delegationCandidates({
      botId: first.id,
    });
    const { bots: all } = await client.bot.list();
    const ids = bots.map((candidate) => candidate.id);

    expect(updated.delegation).toStrictEqual({ mode: "all", botIds: [] });
    expect(ids).toContain(second.id);
    expect(new Set(ids)).toStrictEqual(
      new Set(all.map((bot) => bot.id).filter((id) => id !== first.id))
    );
  });
});

describe("a delegated Bot run", () => {
  let parentBotId: string;
  let targetBotId: string;
  let targetBotName: string;
  let runProvider: FakeProvider;

  beforeAll(async () => {
    server = await createTestServer("aify-bot-delegation-run-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    const { bot: parent } = await client.bot.create({
      name: "Coordinator",
      instructions: "You coordinate the documentation work.",
      defaultModel: PARENT_MODEL,
    });
    const { bot: target } = await client.bot.create({
      name: "Specialist",
      description: "Answers documentation questions",
      instructions: TARGET_RULES,
      defaultModel: SPECIALIST_MODEL,
      toolGroups: {
        files: false,
        shell: false,
        web: false,
        jobs: false,
        timers: false,
        subagent: false,
      },
    });
    parentBotId = parent.id;
    targetBotId = target.id;
    targetBotName = target.name;
    await client.bot.update({
      botId: parent.id,
      delegation: { mode: "selected", botIds: [target.id] },
    });

    runProvider = await useProvider({
      name: "bot-delegation",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true, bodyContains: "### Delegatable Bots" },
          toolCall: {
            name: "create-subagent",
            args: {
              bot_id: target.id,
              description: "Ask the specialist",
              prompt: "Which file holds the answer?",
            },
          },
        },
        {
          when: { stream: true, bodyContains: TARGET_RULES },
          answer: "The answer is in README.md.",
        },
        { when: { stream: true }, answer: "Delegated." },
        { when: { stream: true }, answer: "Delegated." },
        { when: { stream: true }, answer: "Delegated." },
        { when: { stream: true }, answer: "Delegated." },
      ],
    });

    await client.session.createSession({
      sessionId: "s-delegation-parent",
      botId: parent.id,
      model: PARENT_MODEL,
      turns: [buildPromptTurn("Ask the specialist.")],
    });

    await waitForBody(runProvider, TARGET_RULES);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await Promise.all(
      providers.map(async (provider) => await provider.close())
    );
  });

  test("the parent's catalog names the Bot it may start", async () => {
    const parentBody = await waitForBody(runProvider, "### Delegatable Bots");
    const prompt = textOfRole(parentBody, "system");

    expect(prompt).toContain(targetBotName);
    expect(prompt).toContain(targetBotId);
    expect(toolNames(parentBody)).toContain("create-subagent");
  });

  test("the child runs the target Bot's prompt and model", async () => {
    const childBody = await waitForBody(runProvider, TARGET_RULES);
    const prompt = textOfRole(childBody, "system");

    expect(childBody.model).toBe(SPECIALIST_MODEL.modelId);
    expect(prompt).toContain("You are a subagent launched by a parent agent");
    expect(prompt).toContain(TARGET_RULES);
  });

  test("the child runs the target Bot's tool groups", async () => {
    const names = toolNames(await waitForBody(runProvider, TARGET_RULES));

    expect(names).not.toContain("read-file");
    expect(names).not.toContain("bash");
  });

  test("the child cannot delegate or ask the user", async () => {
    const names = toolNames(await waitForBody(runProvider, TARGET_RULES));

    expect(names).not.toContain("create-subagent");
    expect(names).not.toContain("send-message");
    expect(names).not.toContain("questionnaire");
    expect(names).not.toContain("stop-agent");
  });

  test("the child session belongs to the parent's Bot and names its target", async () => {
    const child = await store.findSessionByParentToolCall({
      parentSessionId: "s-delegation-parent",
      toolCallId: "call_fake_1",
    });

    expect(child?.kind).toBe("subagent");
    expect(child?.botId).toBe(parentBotId);
    expect(child?.delegateBotId).toBe(targetBotId);
    expect(child?.projectId).toBeNull();
  });

  test("the parent's activity row names the Bot that did the work", async () => {
    const activities =
      await server.runtime.agentRunner.listBackgroundActivities(
        "s-delegation-parent"
      );

    expect(activities.subagents).toHaveLength(1);
    expect(activities.subagents[0]?.delegateBot).toStrictEqual({
      id: targetBotId,
      name: targetBotName,
      avatarPath: null,
    });
  });
});

describe("a Delegated Bot whose target Bot is read-only", () => {
  const SHELL_REFUSAL =
    "This session's approval policy refuses shell commands.";
  let floorProvider: FakeProvider;

  beforeAll(async () => {
    server = await createTestServer("aify-bot-delegation-floor-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    const { bot: parent } = await client.bot.create({
      name: "Coordinator",
      defaultModel: PARENT_MODEL,
    });
    const { bot: target } = await client.bot.create({
      name: "Read Only",
      instructions: TARGET_RULES,
      defaultModel: SPECIALIST_MODEL,
      defaultApprovalPolicy: "readonly",
      toolGroups: {
        files: false,
        shell: true,
        web: false,
        jobs: false,
        timers: false,
        subagent: false,
      },
    });
    await client.bot.update({
      botId: parent.id,
      delegation: { mode: "selected", botIds: [target.id] },
    });

    floorProvider = await useProvider({
      name: "delegated-floor",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true, bodyContains: "### Delegatable Bots" },
          toolCall: {
            name: "create-subagent",
            args: {
              bot_id: target.id,
              description: "Ask the specialist",
              prompt: "Write the marker file.",
            },
          },
        },
        {
          when: { stream: true, bodyContains: TARGET_RULES },
          toolCall: {
            name: "bash",
            args: {
              command: "touch marker",
              description: "Write the marker file",
            },
          },
        },
        {
          when: { stream: true, bodyContains: TARGET_RULES },
          answer: "I cannot write.",
        },
        { when: { stream: true }, answer: "Delegated." },
        { when: { stream: true }, answer: "Delegated." },
        { when: { stream: true }, answer: "Delegated." },
      ],
    });

    await client.session.createSession({
      sessionId: "s-floor-parent",
      botId: parent.id,
      model: PARENT_MODEL,
      approvalPolicy: "edit",
      turns: [buildPromptTurn("Write the marker.")],
    });

    await waitForBody(floorProvider, TARGET_RULES);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await Promise.all(
      providers.map(async (provider) => await provider.close())
    );
  });

  test("the target Bot's read-only policy outranks the parent's edit", async () => {
    const childBody = await waitForBody(floorProvider, SHELL_REFUSAL, (body) =>
      textOfRole(body, "system").includes(TARGET_RULES)
    );

    expect(textOfRole(childBody, "tool")).toContain(SHELL_REFUSAL);
  });
});

describe("a Delegated Bot that reports a question", () => {
  const PARENT_SESSION = "s-two-way-parent";
  const CHILD_PROMPT = "Which file holds the answer?";
  const CHILD_QUESTION = "Which section do you mean?";
  const FOLLOW_UP = "Sections 1 to 3.";
  let twoWayProvider: FakeProvider;
  let twoWayBotName: string;

  beforeAll(async () => {
    server = await createTestServer("aify-bot-delegation-two-way-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    const { bot: parent } = await client.bot.create({
      name: "Coordinator",
      defaultModel: PARENT_MODEL,
    });
    const { bot: target } = await client.bot.create({
      name: "Specialist",
      description: "Answers documentation questions",
      instructions: TARGET_RULES,
      defaultModel: SPECIALIST_MODEL,
    });
    await client.bot.update({
      botId: parent.id,
      delegation: { mode: "selected", botIds: [target.id] },
    });

    twoWayBotName = target.name;

    twoWayProvider = await useProvider({
      name: "delegated-two-way",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true, bodyContains: "### Delegatable Bots" },
          toolCall: {
            name: "create-subagent",
            args: {
              bot_id: target.id,
              description: "Ask the specialist",
              prompt: CHILD_PROMPT,
            },
          },
        },
        {
          when: { stream: true, bodyContains: TARGET_RULES },
          answer: CHILD_QUESTION,
        },
        {
          when: { stream: true, bodyContains: "settled: done" },
          toolCall: {
            name: "send-message",
            args: { name: "AGENT-1", text: FOLLOW_UP },
          },
        },
        {
          when: { stream: true, bodyContains: TARGET_RULES },
          answer: "Read section 3.",
        },
        { when: { stream: true }, answer: "Delegated." },
        { when: { stream: true }, answer: "Delegated." },
        { when: { stream: true }, answer: "Delegated." },
      ],
    });

    await client.session.createSession({
      sessionId: PARENT_SESSION,
      botId: parent.id,
      model: PARENT_MODEL,
      turns: [buildPromptTurn("Ask the specialist.")],
    });

    await waitForBody(twoWayProvider, "settled: done");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await Promise.all(
      providers.map(async (provider) => await provider.close())
    );
  });

  test("the notice carries the question the child reported", async () => {
    const notice = textOfRole(
      await waitForBody(twoWayProvider, "settled: done"),
      "user"
    );

    expect(notice).toContain("AGENT-1");
    expect(notice).toContain(`delegated Bot ${twoWayBotName}`);
    expect(notice).toContain(CHILD_QUESTION);
  });

  test("the parent's reply resumes the same child with its history", async () => {
    const resumed = await waitForBody(twoWayProvider, FOLLOW_UP, (body) =>
      textOfRole(body, "system").includes(TARGET_RULES)
    );
    const child = await store.findSessionByParentToolCall({
      parentSessionId: PARENT_SESSION,
      toolCallId: "call_fake_1",
    });

    const turns = JSON.stringify(await store.getBranchTurns(child!.id));

    expect(JSON.stringify(resumed)).toContain(CHILD_QUESTION);
    await expect(store.listChildSessions(PARENT_SESSION)).resolves.toHaveLength(
      1
    );
    expect(turns).toContain(CHILD_PROMPT);
    expect(turns).toContain(FOLLOW_UP);
  });
});

describe("a Delegated Bot whose Bot was deleted", () => {
  const PARENT_SESSION = "s-deleted-bot-parent";
  const CHILD_ID = "s-deleted-bot-child";
  let deletedProvider: FakeProvider;
  let deletedBotId: string;

  beforeAll(async () => {
    server = await createTestServer("aify-bot-delegation-refusal-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    const { bot: parent } = await client.bot.create({
      name: "Coordinator",
      defaultModel: PARENT_MODEL,
    });
    const { bot: target } = await client.bot.create({
      name: "Specialist",
      instructions: TARGET_RULES,
      defaultModel: SPECIALIST_MODEL,
    });
    await client.bot.update({
      botId: parent.id,
      delegation: { mode: "selected", botIds: [target.id] },
    });

    await store.saveSession({
      id: CHILD_ID,
      title: "deleted child",
      metadata: { subagentType: "bot" },
      botId: parent.id,
      delegateBotId: target.id,
      kind: "subagent",
      projectId: null,
      approvalPolicy: "edit",
      parentSessionId: PARENT_SESSION,
      parentToolCallId: "call-1",
      subagentName: "AGENT-1",
    });
    await store.saveTurn(
      {
        id: "turn-earlier",
        sessionId: CHILD_ID,
        type: "user",
        createdAt: new Date(1),
        content: buildPromptTurn("Earlier brief."),
      },
      { head: true }
    );
    deletedBotId = target.id;
    await client.bot.delete({ botId: deletedBotId });

    deletedProvider = await useProvider({
      name: "delegated-target-deleted",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true, bodyContains: "## Available Subagents" },
          toolCall: {
            name: "send-message",
            args: { name: "AGENT-1", text: "One more thing." },
          },
        },
        { when: { stream: true }, answer: "Noted." },
      ],
    });

    await client.session.createSession({
      sessionId: PARENT_SESSION,
      botId: parent.id,
      model: PARENT_MODEL,
      turns: [buildPromptTurn("Ask about the old answer.")],
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await Promise.all(
      providers.map(async (provider) => await provider.close())
    );
  });

  test("a later message says it is not available instead of waking the child", async () => {
    const refused = textOfRole(
      await waitForBody(deletedProvider, "is not available to this session"),
      "tool"
    );
    const child = await store.getSessionById(CHILD_ID);
    const turns = await store.getBranchTurns(CHILD_ID);

    expect(refused).toContain(deletedBotId);
    expect(refused).toContain('"code":"error"');
    expect(child?.deletedAt).toBeNull();
    expect(child?.activeStreamId).toBeNull();
    expect(turns.map((turn) => turn.id)).toStrictEqual(["turn-earlier"]);
  });
});

describe("a built-in Subagent under a custom Bot", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-bot-delegation-builtin-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await Promise.all(
      providers.map(async (provider) => await provider.close())
    );
  });

  test("inherits the parent Bot's instructions", async () => {
    const { bot: parent } = await client.bot.create({
      name: "Rule Keeper",
      instructions: "Always cite a file path.",
      defaultModel: PARENT_MODEL,
    });

    const provider = await useProvider({
      name: "builtin-subagent-inheritance",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true, bodyContains: "## Available Subagents" },
          toolCall: {
            name: "create-subagent",
            args: {
              subagent_type: "explore",
              description: "Find the entry point",
              prompt: "Where does the server start?",
            },
          },
        },
        {
          when: {
            stream: true,
            bodyContains: "You are the exploration subagent",
          },
          answer: "In src/index.ts.",
        },
        { when: { stream: true }, answer: "Found it." },
        { when: { stream: true }, answer: "Found it." },
        { when: { stream: true }, answer: "Found it." },
        { when: { stream: true }, answer: "Found it." },
      ],
    });

    await client.session.createSession({
      sessionId: "s-builtin-parent",
      botId: parent.id,
      model: PARENT_MODEL,
      turns: [buildPromptTurn("Find the entry point.")],
    });

    const childBody = await waitForBody(
      provider,
      "You are the exploration subagent"
    );
    expect(textOfRole(childBody, "system")).toContain(
      "Always cite a file path."
    );
  });
});

describe("deleting a Bot that a Delegated Bot ran", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-bot-delegation-delete-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await Promise.all(
      providers.map(async (provider) => await provider.close())
    );
  });

  test("stops on a running child and keeps a settled one", async () => {
    const { bot: parent } = await client.bot.create({
      name: "Owner Bot",
      defaultModel: PARENT_MODEL,
    });
    const { bot: target } = await client.bot.create({ name: "Retiring Bot" });

    await store.saveSession({
      id: "s-owned",
      title: "owned",
      botId: parent.id,
      metadata: {},
    });
    await store.saveSession({
      id: "s-delegated-child",
      title: "delegated",
      botId: parent.id,
      delegateBotId: target.id,
      kind: "subagent",
      parentSessionId: "s-owned",
      parentToolCallId: "call-1",
      subagentName: "AGENT-1",
      metadata: { subagentType: "bot" },
    });
    await store.setActiveStream("s-delegated-child", "stream-1", {
      recordActivity: false,
    });

    await expect(client.bot.delete({ botId: target.id })).rejects.toMatchObject(
      { code: "BOT_BUSY" }
    );

    await store.clearActiveStream("s-delegated-child", "stream-1", "done", {
      recordActivity: false,
    });

    const deleted = await client.bot.delete({ botId: target.id });
    expect(deleted.deleted).toBeTruthy();

    const child = await store.getSessionById("s-delegated-child");
    expect(child?.delegateBotId).toBe(target.id);
    expect(child?.deletedAt).toBeNull();
  });

  test("a deleted target leaves the candidates and the Subagent catalog", async () => {
    const { bot: parent } = await client.bot.create({
      name: "Catalog Owner",
      defaultModel: PARENT_MODEL,
    });
    const { bot: target } = await client.bot.create({ name: "Soon Gone" });
    await client.bot.update({
      botId: parent.id,
      delegation: { mode: "selected", botIds: [target.id] },
    });
    await client.bot.delete({ botId: target.id });

    const { bots } = await client.bot.delegationCandidates({
      botId: parent.id,
    });
    expect(bots.map((candidate) => candidate.id)).not.toContain(target.id);

    const provider = await useProvider({
      name: "deleted-target-catalog",
      rules: [
        { when: { stream: false }, answer: "Title" },
        { when: { stream: true }, answer: "Ready." },
      ],
    });
    await client.session.createSession({
      sessionId: "s-deleted-target",
      botId: parent.id,
      model: PARENT_MODEL,
      turns: [buildPromptTurn("Hello.")],
    });

    const body = await waitForBody(provider, "## Available Subagents");
    expect(textOfRole(body, "system")).not.toContain("### Delegatable Bots");
  });

  test("deleting the parent session releases the child's sandbox", async () => {
    const release = vi.spyOn(server.runtime.sandboxes, "release");

    try {
      await client.session.deleteSession({ sessionId: "s-owned" });

      expect(release).toHaveBeenCalledWith("s-delegated-child");
    } finally {
      release.mockRestore();
    }
  });
});
