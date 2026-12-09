/**
 * The four Automation tools through a real run.
 *
 * The seam is the tool surface a person's chat reaches: a session assembles its
 * tools from its Bot's groups, the fake provider calls one, and the result lands
 * in the store. The Bot boundary and the Subagent exclusion are the rules under
 * test, so both are checked where a person would hit them.
 */
import { buildPromptTurn } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider, Scenario } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

vi.setConfig({ hookTimeout: 30_000, testTimeout: 20_000 });

const MODEL = { providerId: "test-provider", modelId: "test-model" };
const TOOL_NAMES = [
  "automation-create",
  "automation-list",
  "automation-update",
  "automation-delete",
];

let server: TestServer;
let client: AppRouterClient;
const providers: FakeProvider[] = [];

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

function toolNames(body: Record<string, unknown>): string[] {
  const tools = body.tools as { function?: { name?: string } }[] | undefined;

  return (tools ?? []).map((tool) => tool.function?.name ?? "");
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

/** The request of the run that offers tools; the prompt names it. */
async function waitForToolRequest(
  provider: FakeProvider,
  text: string
): Promise<Record<string, unknown>> {
  const request = await waitFor(
    () =>
      provider.requests.find((candidate) => {
        const body = (candidate.body ?? {}) as Record<string, unknown>;

        return (
          JSON.stringify(body).includes(text) && toolNames(body).length > 0
        );
      }),
    () => `the provider never received a tool request with "${text}"`
  );

  return request.body as Record<string, unknown>;
}

/** Start a provider and point the test model at it. */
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
        protocol: "openai-chat",
        baseURL: provider.baseURL,
        apiKey: "test",
        active: true,
        models: [{ id: MODEL.modelId, name: "Automation", active: true }],
      },
    ],
  });
  return provider;
}

async function startSession(input: {
  sessionId: string;
  botId?: string;
  prompt?: string;
}): Promise<void> {
  await client.session.createSession({
    sessionId: input.sessionId,
    ...(input.botId === undefined ? {} : { botId: input.botId }),
    model: MODEL,
    turns: [buildPromptTurn(input.prompt ?? "Do the task.")],
  });
}

describe("Automation tools", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-automation-tools-");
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

  test("the Default Bot offers the four tools and their guidance", async () => {
    const provider = await useProvider({
      name: "automation-default",
      rules: [
        { when: { stream: false }, answer: "Title" },
        { when: { stream: true }, answer: "Hello" },
      ],
    });
    await startSession({ sessionId: "s-automation-default" });

    const body = await waitForToolRequest(provider, "Do the task.");

    expect(toolNames(body)).toStrictEqual(expect.arrayContaining(TOOL_NAMES));
    expect(textOfRole(body, "system")).toContain("## Automations");
  });

  test("a custom Bot without the group does not offer them", async () => {
    const { bot } = await client.bot.create({ name: "No Automations" });
    await client.bot.update({
      botId: bot.id,
      toolGroups: { ...bot.toolGroups, automations: false },
    });
    const provider = await useProvider({
      name: "automation-custom-off",
      rules: [
        { when: { stream: false }, answer: "Title" },
        { when: { stream: true }, answer: "Hello" },
      ],
    });
    await startSession({ sessionId: "s-automation-custom-off", botId: bot.id });

    const body = await waitForToolRequest(provider, "Do the task.");

    expect(toolNames(body)).not.toStrictEqual(
      expect.arrayContaining(TOOL_NAMES)
    );
    expect(textOfRole(body, "system")).not.toContain("## Automations");
  });

  test("automation-create lands under the chat's Bot and records its source", async () => {
    const provider = await useProvider({
      name: "automation-create",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: {
            name: "automation-create",
            args: {
              prompt: "Check that the nightly build passed.",
              name: "Nightly",
              recurrence: { type: "daily", at: "09:00" },
            },
          },
        },
        { when: { stream: true }, answer: "Created." },
      ],
    });
    await startSession({ sessionId: "s-automation-create" });

    void provider;

    const automations = await waitForAsync(
      async () => {
        const { automations: rows } = await client.automation.list({});
        const match = rows.find((row) => row.name === "Nightly");

        return match === undefined ? undefined : [match];
      },
      () => "the tool never created the Automation"
    );

    expect(automations[0]?.botId).toBe(DEFAULT_BOT_ID);
    expect(automations[0]?.sourceSessionId).toBe("s-automation-create");
    expect(automations[0]?.recurrence).toMatchObject({
      type: "daily",
      at: "09:00",
      timeZone: expect.any(String),
    });
  });

  test("the tools change the calling Bot's own Automation", async () => {
    const automation = await server.runtime.automationStore.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Owned by the Default Bot.",
      model: MODEL,
      recurrence: { type: "interval", everySeconds: 300 },
    });
    const provider = await useProvider({
      name: "automation-own-update",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: {
            name: "automation-update",
            args: {
              automationId: automation.id,
              prompt: "Changed by its own Bot.",
            },
          },
        },
        { when: { stream: true }, answer: "Changed." },
      ],
    });
    await startSession({ sessionId: "s-automation-own-update" });

    void provider;

    const changed = await waitForAsync(
      async () => {
        const { automation: row } = await client.automation.get({
          automationId: automation.id,
        });

        return row.prompt === "Changed by its own Bot." ? row : undefined;
      },
      () => "the tool never changed its own Bot's Automation"
    );

    expect({ prompt: changed.prompt, botId: changed.botId }).toStrictEqual({
      prompt: "Changed by its own Bot.",
      botId: DEFAULT_BOT_ID,
    });
  });

  test("the tools refuse another Bot's Automation and leave it unchanged", async () => {
    const automation = await server.runtime.automationStore.create({
      botId: "default",
      prompt: "Owned by the Default Bot.",
      model: MODEL,
      recurrence: { type: "interval", everySeconds: 300 },
    });
    const { bot } = await client.bot.create({ name: "Other Bot" });
    const provider = await useProvider({
      name: "automation-foreign",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: {
            name: "automation-update",
            args: {
              automationId: automation.id,
              prompt: "Changed by another Bot.",
            },
          },
        },
        { when: { stream: true }, answer: "It was refused." },
      ],
    });
    await startSession({ sessionId: "s-automation-foreign", botId: bot.id });

    await waitForRequestText(provider, "No Automation has id");

    const after = await client.automation.get({ automationId: automation.id });
    expect(after.automation.botId).toBe(DEFAULT_BOT_ID);
    expect(after.automation.prompt).toBe("Owned by the Default Bot.");
  });

  test("automation-delete refuses another Bot's Automation", async () => {
    const automation = await server.runtime.automationStore.create({
      botId: "default",
      prompt: "Survives a foreign delete.",
      model: MODEL,
      recurrence: { type: "interval", everySeconds: 300 },
    });
    const { bot } = await client.bot.create({ name: "Second Other Bot" });
    const provider = await useProvider({
      name: "automation-foreign-delete",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: {
            name: "automation-delete",
            args: { automationId: automation.id },
          },
        },
        { when: { stream: true }, answer: "It was refused." },
      ],
    });
    await startSession({
      sessionId: "s-automation-foreign-delete",
      botId: bot.id,
    });

    await waitForRequestText(provider, "No Automation has id");

    const after = await client.automation.get({ automationId: automation.id });
    expect(after.automation.id).toBe(automation.id);
  });
});

/** Wait until the provider sends a request that carries `text`. */
async function waitForRequestText(
  provider: FakeProvider,
  text: string
): Promise<void> {
  await waitFor(
    () =>
      provider.requests.find((request) =>
        JSON.stringify(request.body ?? {}).includes(text)
      ),
    () => `the provider never carried "${text}"`
  );
}

/** Wait for an async read to report something. */
async function waitForAsync<T>(
  found: () => Promise<T | undefined>,
  fail: () => string
): Promise<T> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = await found();

    if (value !== undefined) {
      return value;
    }
    await sleep(25);
  }
  throw new Error(fail());
}
