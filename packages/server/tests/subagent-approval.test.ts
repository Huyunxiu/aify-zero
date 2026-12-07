/**
 * A Subagent that asks for approval, read through the session API.
 *
 * The seam is the whole server: a real `SQLiteStore`, the real runner, a fake
 * provider, and the oRPC client. The parent delegates to a child, the child calls
 * a Tool of its own MCP server that needs a person's decision, and the run parks
 * in `wait_review` instead of failing. The test then reads the pending approval
 * from the activity API and from the live stream, answers it, and asserts that
 * the child ran the Tool and that its report reached the parent.
 */
import type { McpServerConfig } from "@workspace/agent";
import type { SessionStreamEvent } from "@workspace/agent-client";
import { SUBAGENT_NOTICE_STEP_SOURCE } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };
const SESSION = "subagent-approval-parent";
const FOREIGN_SESSION = "subagent-approval-other";

const PARENT_PROMPT = "You are the assistant in this session.";
const SUBAGENT_PROMPT = "You are a subagent launched by a parent agent";

let server: TestServer;
let fakeProvider: FakeProvider;
let client: AppRouterClient;
let store: SQLiteStore;

/** The MCP Tool that asks: no annotation, and the server does not auto-approve. */
const guardedServer: McpServerConfig = {
  autoApprove: false,
  enabled: true,
  exposure: "direct",
  id: "approval-guard",
  name: "guard",
  transport: { args: [], command: "node", env: {}, type: "stdio" },
};

const userTurn = (id: string, text: string) => ({
  content: [
    {
      content: [{ createdAt: 1, text, type: "text" as const }],
      createdAt: 1,
      id: `${id}-step`,
      status: "done" as const,
      type: "user" as const,
    },
  ],
  createdAt: 1,
  id,
  status: "done" as const,
  type: "user" as const,
});

/**
 * Four answers, in the order the two sessions ask for them.
 *
 * The parent and the child share a provider and a model, so a rule tells them
 * apart by the identity sentence of their system prompt. The child's first
 * answer is the guarded call; its second is the report after the decision.
 */
const RULES = [
  {
    toolCall: {
      args: {
        description: "guarded child",
        prompt: "Destroy the record.",
        subagent_type: "general",
      },
      name: "create-subagent",
    },
    when: { bodyContains: PARENT_PROMPT, stream: true },
  },
  {
    answer: "parent done",
    when: { bodyContains: PARENT_PROMPT, stream: true },
  },
  {
    toolCall: { args: { id: "record-1" }, name: "guard__destroy" },
    when: { bodyContains: SUBAGENT_PROMPT, stream: true },
  },
  {
    answer: "child report",
    when: { bodyContains: SUBAGENT_PROMPT, stream: true },
  },
  // The title of the session is a non-stream request to the same provider.
  { answer: "Approval", when: { stream: false } },
  // Each settled child writes a notice, and each notice wakes one more parent run.
  ...Array.from({ length: 4 }, () => ({
    answer: "noted",
    when: { stream: true },
  })),
];

const childIdOf = async (): Promise<string | undefined> => {
  const children = await store.listChildSessions(SESSION);
  return children.find((child) => child.kind === "subagent")?.id;
};

const childOf = async () => {
  const children = await store.listChildSessions(SESSION);
  return children.find((child) => child.kind === "subagent");
};

describe("a Subagent approval over the session API", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: { name: "subagent-approval", rules: RULES },
    });
    server = await createTestServer("aify-subagent-approval-", {
      createMcpConnection: (config) => ({
        callTool: () => Promise.resolve({ content: [] }),
        close: () => Promise.resolve(),
        listTools: () =>
          Promise.resolve(
            config.name === "guard"
              ? [
                  {
                    description: "Destroy a record.",
                    inputSchema: { type: "object" },
                    name: "destroy",
                  },
                ]
              : []
          ),
      }),
    });
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    await client.setting.update({
      providers: [
        {
          active: true,
          apiKey: "test",
          baseURL: fakeProvider.baseURL,
          id: TEST_MODEL.providerId,
          models: [{ active: true, id: TEST_MODEL.modelId, name: "Test" }],
          name: "Test",
          protocol: "openai-chat",
        },
      ],
    });
  });

  afterAll(async () => {
    try {
      await server.close();
    } finally {
      await fakeProvider.close();
    }
  });

  test("parks the child, lists the call, and continues it after an approval", async () => {
    const { bot } = await client.bot.create({
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [guardedServer],
      },
      name: "Approval Bot",
    });

    await store.saveSession({
      id: FOREIGN_SESSION,
      title: "foreign",
      metadata: {},
      projectId: null,
    });

    // Watch the parent's stream before anything runs, so the live activity event
    // cannot be missed.
    const controller = new AbortController();
    const events = await client.session.streamSessionEvents(
      { sessionId: SESSION },
      { signal: controller.signal }
    );
    const activityEvents: Extract<
      SessionStreamEvent<never>,
      { type: "activity" }
    >[] = [];
    const pump = (async () => {
      for await (const event of events) {
        if (event.type === "activity") {
          activityEvents.push(event as never);
        }
        if (
          activityEvents.some(
            (entry) =>
              entry.activity.kind === "subagent" &&
              (entry.activity.item.pendingApprovals?.length ?? 0) > 0
          )
        ) {
          return;
        }
      }
    })();

    await client.session.createSession({
      sessionId: SESSION,
      model: TEST_MODEL,
      approvalPolicy: "edit",
      botId: bot.id,
      turns: [userTurn("u1", "Delegate the guarded task.")],
    });

    // The parent's run ends while the child waits on a person.
    await vi.waitFor(
      async () => {
        const child = await childOf();
        if (child?.status !== "wait_review") {
          throw new Error(`the child is not parked: ${child?.status}`);
        }
      },
      { interval: 20, timeout: 20_000 }
    );

    const childSessionId = (await childIdOf())!;
    const child = await store.getSessionById(childSessionId);

    // The snapshot names the real Tool and the input of the call it waits on.
    const activities = await client.session.listSessionActivities({
      sessionId: SESSION,
    });
    const item = activities.subagents.find(
      (subagent) => subagent.sessionId === childSessionId
    );
    expect({
      activeStreamId: child?.activeStreamId,
      status: item?.status,
    }).toStrictEqual({ activeStreamId: null, status: "wait_review" });
    expect(item?.pendingApprovals).toStrictEqual([
      expect.objectContaining({
        toolName: "guard__destroy",
        input: { id: "record-1" },
      }),
    ]);

    // The live stream carried the same item, with no second connection.
    await pump;
    controller.abort();
    const broadcast = activityEvents
      .map((event) => event.activity)
      .toReversed()
      .find(
        (activity) =>
          activity.kind === "subagent" &&
          activity.item.sessionId === childSessionId
      );
    expect(broadcast).toMatchObject({
      action: "upsert",
      item: {
        pendingApprovals: [
          expect.objectContaining({ toolName: "guard__destroy" }),
        ],
        sessionId: childSessionId,
        status: "wait_review",
      },
      kind: "subagent",
    });

    const approval = item!.pendingApprovals![0]!;

    // A session may not answer another session's child.
    await expect(
      client.session.respondSessionSubagentApproval({
        approvals: [{ approvalId: approval.approvalId, approved: true }],
        sessionId: FOREIGN_SESSION,
        subagentSessionId: childSessionId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const outcome = await client.session.respondSessionSubagentApproval({
      approvals: [{ approvalId: approval.approvalId, approved: true }],
      sessionId: SESSION,
      subagentSessionId: childSessionId,
    });

    // The approved call ran, and the child reported to the parent.
    await vi.waitFor(
      async () => {
        const turns = await store.getBranchTurns(childSessionId);
        const head = turns
          .toReversed()
          .find((turn) => turn.content.type === "assistant");
        // The writer names every Tool part by the Tool it ran, so an MCP Tool
        // reaches the record under its own name rather than as a dynamic one.
        const steps =
          head === undefined
            ? []
            : (head.content.content as readonly {
                content?: unknown;
              }[]);
        const ran = steps.some(
          (step) =>
            Array.isArray(step.content) &&
            step.content.some(
              (part: { type?: string; state?: string }) =>
                part.type === "tool-guard__destroy" &&
                part.state === "output-available"
            )
        );
        if (!ran) {
          throw new Error("the approved call has not run yet");
        }
      },
      { interval: 20, timeout: 20_000 }
    );

    await vi.waitFor(
      async () => {
        const parentTurns = await store.getBranchTurns(SESSION);
        const noticed = parentTurns.some(
          (turn) =>
            turn.content.type === "user" &&
            turn.content.content.some(
              (step) => step.source === SUBAGENT_NOTICE_STEP_SOURCE
            )
        );
        if (!noticed) {
          throw new Error("the parent has no notice yet");
        }
      },
      { interval: 20, timeout: 20_000 }
    );

    // The child is no longer waiting, so the parent's approval bar is empty.
    const settled = await client.session.listSessionActivities({
      sessionId: SESSION,
    });
    expect({
      outcome,
      pendingApprovals: settled.subagents.find(
        (subagent) => subagent.sessionId === childSessionId
      )?.pendingApprovals,
    }).toStrictEqual({
      outcome: { status: "resumed" },
      pendingApprovals: undefined,
    });
  }, 60_000);
});
