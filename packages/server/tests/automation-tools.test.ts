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
import type { ApprovalPolicy } from "@workspace/agent-client";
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
        protocol: "chat-completions",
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
  approvalPolicy?: ApprovalPolicy;
  prompt?: string;
}): Promise<void> {
  await client.session.createSession({
    sessionId: input.sessionId,
    ...(input.botId === undefined ? {} : { botId: input.botId }),
    ...(input.approvalPolicy === undefined
      ? {}
      : { approvalPolicy: input.approvalPolicy }),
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
    await startSession({
      sessionId: "s-automation-create",
      approvalPolicy: "unrestricted",
    });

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

  test("automation-create takes a monthly rule and ISO window bounds", async () => {
    const startsAt = "2099-01-01T00:00:00+08:00";
    const endsAt = "2099-02-01T00:00:00+08:00";
    await useProvider({
      name: "automation-create-window",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: {
            name: "automation-create",
            args: {
              prompt: "Check the middle of the month.",
              name: "Monthly Window",
              recurrence: {
                type: "monthly",
                at: "09:00",
                day: 15,
                timeZone: "UTC",
              },
              startsAt,
              endsAt,
            },
          },
        },
        { when: { stream: true }, answer: "Created." },
      ],
    });
    await startSession({
      sessionId: "s-automation-create-window",
      approvalPolicy: "unrestricted",
    });

    const automation = await waitForAsync(
      async () => {
        const { automations } = await client.automation.list({});

        return automations.find((row) => row.name === "Monthly Window");
      },
      () => "the tool never created the windowed Automation"
    );

    expect({
      recurrence: automation.recurrence,
      startsAt: automation.startsAt,
      endsAt: automation.endsAt,
      dueAt: automation.dueAt,
      enabled: automation.enabled,
    }).toStrictEqual({
      recurrence: {
        type: "monthly",
        at: "09:00",
        day: 15,
        timeZone: "UTC",
      },
      startsAt: Date.parse(startsAt),
      endsAt: Date.parse(endsAt),
      dueAt: Date.parse("2099-01-15T09:00:00Z"),
      enabled: true,
    });
  });

  test("automation-create refuses a Firing Window that ends before it starts", async () => {
    const provider = await useProvider({
      name: "automation-create-bad-window",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: {
            name: "automation-create",
            args: {
              prompt: "This window ends before it starts.",
              name: "Bad window",
              recurrence: { type: "interval", everySeconds: 300 },
              startsAt: "2099-01-02T00:00:00+08:00",
              endsAt: "2099-01-01T00:00:00+08:00",
            },
          },
        },
        { when: { stream: true }, answer: "It was refused." },
      ],
    });
    await startSession({
      sessionId: "s-automation-create-bad-window",
      approvalPolicy: "unrestricted",
    });

    await waitForRequestText(
      provider,
      "The Firing Window cannot end before it starts"
    );

    const { automations } = await client.automation.list({});
    expect(automations.some((row) => row.name === "Bad window")).toBeFalsy();
  });

  test("the tools keep window bounds and list the window state", async () => {
    const updated = await server.runtime.automationStore.create({
      botId: DEFAULT_BOT_ID,
      name: "Updated Window",
      model: MODEL,
      prompt: "Show the updated window.",
      recurrence: { type: "daily", at: "09:00", timeZone: "UTC" },
    });
    await server.runtime.automationStore.create({
      botId: DEFAULT_BOT_ID,
      name: "Paused Window",
      model: MODEL,
      prompt: "Show the paused window.",
      recurrence: { type: "daily", at: "09:00", timeZone: "UTC" },
      startsAt: Date.parse("2099-05-01T00:00:00Z"),
      endsAt: Date.parse("2099-06-01T00:00:00Z"),
      enabled: false,
    });
    await server.runtime.automationStore.create({
      botId: DEFAULT_BOT_ID,
      name: "Ended Window",
      model: MODEL,
      prompt: "Show the ended window.",
      recurrence: { type: "daily", at: "09:00", timeZone: "UTC" },
      startsAt: Date.parse("2020-01-01T00:00:00Z"),
      endsAt: Date.parse("2020-02-01T00:00:00Z"),
    });
    const startsAt = "2099-03-01T00:00:00+00:00";
    const endsAt = "2099-04-01T00:00:00+00:00";
    const provider = await useProvider({
      name: "automation-update-window",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: {
            name: "automation-update",
            args: { automationId: updated.id, startsAt, endsAt },
          },
        },
        {
          when: { stream: true },
          toolCall: { name: "automation-list", args: {} },
        },
        { when: { stream: true }, answer: "Listed." },
      ],
    });
    await startSession({
      sessionId: "s-automation-tool-window",
      approvalPolicy: "unrestricted",
      prompt: "Update the window and list it.",
    });

    const listBody = await waitFor(
      () =>
        provider.requests
          .map((request) => (request.body ?? {}) as Record<string, unknown>)
          .find((body) => {
            const toolText = textOfRole(body, "tool");

            return ["Updated Window", "Paused Window", "Ended Window"].every(
              (name) => toolText.includes(name)
            );
          }),
      () => "the provider never received the window list"
    );
    await waitForAsync(
      async () => {
        const result = await client.session.getSession({
          sessionId: "s-automation-tool-window",
        });

        return result.session?.status === "done" ? result.session : undefined;
      },
      () => "the session never settled after listing the windows"
    );
    const toolText = textOfRole(listBody, "tool");
    const rowOf = (name: string): string =>
      toolText.split("\n").find((line) => line.includes(name)) ?? "";
    const after = await client.automation.get({ automationId: updated.id });

    expect({
      startsAt: after.automation.startsAt,
      endsAt: after.automation.endsAt,
    }).toStrictEqual({
      startsAt: Date.parse(startsAt),
      endsAt: Date.parse(endsAt),
    });
    expect(rowOf("Updated Window")).toContain(
      "window 2099-03-01T00:00:00.000Z to 2099-04-01T00:00:00.000Z"
    );
    expect(rowOf("Paused Window")).toContain(
      "window 2099-05-01T00:00:00.000Z to 2099-06-01T00:00:00.000Z — merged — paused —"
    );
    expect(rowOf("Ended Window")).toContain(
      "window 2020-01-01T00:00:00.000Z to 2020-02-01T00:00:00.000Z — merged — ended —"
    );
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
    await startSession({
      sessionId: "s-automation-own-update",
      approvalPolicy: "unrestricted",
    });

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
    await startSession({
      sessionId: "s-automation-foreign",
      botId: bot.id,
      approvalPolicy: "unrestricted",
    });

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
      approvalPolicy: "unrestricted",
    });

    await waitForRequestText(provider, "No Automation has id");

    const after = await client.automation.get({ automationId: automation.id });
    expect(after.automation.id).toBe(automation.id);
  });

  test("default edit policy pauses automation-create for approval", async () => {
    const provider = await useProvider({
      name: "automation-edit-wait",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: {
            name: "automation-create",
            args: {
              prompt: "Blocked under edit.",
              name: "Guarded",
              recurrence: { type: "daily", at: "09:00" },
            },
          },
        },
        { when: { stream: true }, answer: "Done." },
      ],
    });
    await startSession({ sessionId: "s-automation-edit-wait" });

    const { session } = await waitForAsync(
      async () => {
        const result = await client.session.getSession({
          sessionId: "s-automation-edit-wait",
        });
        return result.session?.status === "wait_review" ? result : undefined;
      },
      () => "session never paused for automation-create approval"
    );

    expect(provider.requests.length).toBeGreaterThan(0);
    expect(session?.status).toBe("wait_review");
    const list = await client.automation.list({});
    expect(
      list.automations.find((row) => row.name === "Guarded")
    ).toBeUndefined();
  });

  test.each([
    "automation-create",
    "automation-update",
    "automation-delete",
  ] as const)("readonly refuses %s before the tool runs", async (toolName) => {
    let automationId = "";
    let args: Record<string, unknown>;
    if (toolName === "automation-create") {
      args = {
        prompt: "Must not be created.",
        name: "Blocked by read-only",
        recurrence: { type: "daily", at: "09:00" },
      };
    } else {
      const automation = await server.runtime.automationStore.create({
        botId: DEFAULT_BOT_ID,
        prompt: "Original prompt.",
        model: MODEL,
        recurrence: { type: "interval", everySeconds: 300 },
      });
      automationId = automation.id;
      args =
        toolName === "automation-update"
          ? { automationId, prompt: "Must not be updated." }
          : { automationId };
    }

    const provider = await useProvider({
      name: `automation-readonly-${toolName}`,
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true },
          toolCall: { name: toolName, args },
        },
        {
          when: { stream: true, bodyContains: "refuses writes to disk" },
          answer: "Refused.",
        },
        { when: { stream: true }, answer: "Stopped." },
      ],
    });
    const sessionId = `s-readonly-${toolName}`;
    await startSession({
      sessionId,
      approvalPolicy: "readonly",
      prompt: "Use the Automation tool.",
    });

    const { session } = await waitForAsync(
      async () => {
        const result = await client.session.getSession({ sessionId });
        return result.session?.status === "done" ? result : undefined;
      },
      () => `session never settled after the read-only ${toolName} refusal`
    );
    const latest = provider.requests.at(-1)?.body as Record<string, unknown>;
    const toolText = textOfRole(latest, "tool");

    expect(session?.status).toBe("done");
    expect(toolText).toContain(
      "This session's approval policy refuses writes to disk."
    );

    let observation: Record<string, unknown>;
    if (toolName === "automation-create") {
      const list = await client.automation.list({});
      observation = {
        created: list.automations.some(
          (row) => row.name === "Blocked by read-only"
        ),
      };
    } else {
      const after = await client.automation.get({ automationId });
      observation =
        toolName === "automation-update"
          ? { prompt: after.automation.prompt }
          : { id: after.automation.id };
    }
    const expected =
      toolName === "automation-create"
        ? { created: false }
        : toolName === "automation-update"
          ? { prompt: "Original prompt." }
          : { id: automationId };

    expect(observation).toStrictEqual(expected);
  });

  test("automation-create and automation-update refuse a looser policy than the session", async () => {
    const automation = await server.runtime.automationStore.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Ceiling check.",
      model: MODEL,
      recurrence: { type: "interval", everySeconds: 300 },
    });
    const provider = await useProvider({
      name: "automation-policy-ceiling",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true, bodyContains: "Ceiling test." },
          toolCall: {
            name: "automation-create",
            args: {
              prompt: "Too permissive",
              approvalPolicy: "unrestricted",
              recurrence: { type: "daily", at: "09:00" },
            },
          },
        },
        {
          when: {
            stream: true,
            bodyContains: "is looser than this session's policy",
          },
          toolCall: {
            name: "automation-update",
            args: {
              automationId: automation.id,
              approvalPolicy: "auto",
            },
          },
        },
        { when: { stream: true }, answer: "Stopped." },
      ],
    });
    await server.runtime.store.saveSession({
      id: "s-automation-ceiling",
      title: "ceiling",
      approvalPolicy: "edit",
      allowRules: [
        { kind: "tool", toolName: "automation-create" },
        { kind: "tool", toolName: "automation-update" },
      ],
      metadata: {},
    });
    await startSession({
      sessionId: "s-automation-ceiling",
      approvalPolicy: "edit",
      prompt: "Ceiling test.",
    });

    await waitForAsync(
      async () => {
        const result = await client.session.getSession({
          sessionId: "s-automation-ceiling",
        });
        return result.session?.status === "done" ? result.session : undefined;
      },
      () => "session never settled after ceiling refusals"
    );
    const latest = provider.requests.at(-1)?.body as Record<string, unknown>;
    const toolText = textOfRole(latest, "tool");
    const after = await client.automation.get({ automationId: automation.id });

    expect(toolText).toContain("is looser than this session's policy");
    expect(after.automation.approvalPolicy).not.toBe("auto");
  });
  test("an update that keeps a looser stored policy is refused", async () => {
    const automation = await server.runtime.automationStore.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Original prompt.",
      model: MODEL,
      approvalPolicy: "unrestricted",
      recurrence: { type: "interval", everySeconds: 300 },
    });
    const provider = await useProvider({
      name: "automation-stored-policy-ceiling",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true, bodyContains: "Rewrite the stored policy." },
          toolCall: {
            name: "automation-update",
            args: {
              automationId: automation.id,
              prompt: "Replaced prompt.",
            },
          },
        },
        {
          when: {
            stream: true,
            bodyContains: "is looser than this session's policy",
          },
          answer: "Stopped.",
        },
      ],
    });
    await server.runtime.store.saveSession({
      id: "s-automation-stored-ceiling",
      title: "stored ceiling",
      approvalPolicy: "edit",
      allowRules: [{ kind: "tool", toolName: "automation-update" }],
      metadata: {},
    });
    await startSession({
      sessionId: "s-automation-stored-ceiling",
      approvalPolicy: "edit",
      prompt: "Rewrite the stored policy.",
    });

    await waitForAsync(
      async () => {
        const result = await client.session.getSession({
          sessionId: "s-automation-stored-ceiling",
        });
        return result.session?.status === "done" ? result.session : undefined;
      },
      () => "session never settled after the stored-policy refusal"
    );
    const latest = provider.requests.at(-1)?.body as Record<string, unknown>;
    const toolText = textOfRole(latest, "tool");
    const after = await client.automation.get({ automationId: automation.id });

    expect(toolText).toContain("is looser than this session's policy");
    expect(after.automation.prompt).toBe("Original prompt.");
  });
  test("a stricter session can disable a looser Automation", async () => {
    const automation = await server.runtime.automationStore.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Keep running.",
      model: MODEL,
      approvalPolicy: "unrestricted",
      recurrence: { type: "interval", everySeconds: 300 },
    });
    const provider = await useProvider({
      name: "automation-disable-looser",
      rules: [
        { when: { stream: false }, answer: "Title" },
        {
          when: { stream: true, bodyContains: "Disable the loose one." },
          toolCall: {
            name: "automation-update",
            args: { automationId: automation.id, enabled: false },
          },
        },
        {
          when: { stream: true, bodyContains: "updated" },
          answer: "Disabled.",
        },
        { when: { stream: true }, answer: "Done." },
      ],
    });
    await server.runtime.store.saveSession({
      id: "s-automation-disable",
      title: "disable",
      approvalPolicy: "edit",
      allowRules: [{ kind: "tool", toolName: "automation-update" }],
      metadata: {},
    });
    await startSession({
      sessionId: "s-automation-disable",
      approvalPolicy: "edit",
      prompt: "Disable the loose one.",
    });

    await waitForAsync(
      async () => {
        const result = await client.session.getSession({
          sessionId: "s-automation-disable",
        });
        return result.session?.status === "done" ? result.session : undefined;
      },
      () => "session never settled after disabling the Automation"
    );
    const latest = provider.requests.at(-1)?.body as Record<string, unknown>;
    const toolText = textOfRole(latest, "tool");
    const after = await client.automation.get({ automationId: automation.id });

    expect(toolText).not.toContain("is looser than this session's policy");
    expect(after.automation.enabled).toBeFalsy();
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
