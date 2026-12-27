/**
 * A Subagent that asks for approval, read through the session API.
 *
 * The seam is the whole server: a real `SQLiteStore`, the real runner, a fake
 * provider, and the oRPC client. The parent delegates to a child, the child calls
 * a Tool of its own MCP server that needs a person's decision, and the run parks
 * in `wait_review` instead of failing. The tests then read the pending approval
 * from the activity API and from the live stream, answer it either way, and
 * assert what the child did: an approved call runs, a denied one never runs, and
 * either way the report reaches the parent.
 */
import type { McpServerConfig } from "@workspace/agent";
import type { SessionStreamEvent } from "@workspace/agent-client";
import { SUBAGENT_NOTICE_STEP_SOURCE } from "@workspace/agent-client";
import type { Rule } from "@workspace/agent/testing";
import { startFakeProvider } from "@workspace/agent/testing";
import { describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };
const SESSION = "subagent-approval-parent";
const FOREIGN_SESSION = "subagent-approval-other";

const PARENT_PROMPT = "You are the assistant in this session.";
const SUBAGENT_PROMPT = "You are a subagent launched by a parent agent";

/** One scene: a temporary server, a fake provider, and a Bot with the guarded Tool. */
type Scene = {
  client: AppRouterClient;
  store: SQLiteStore;
  server: TestServer;
  /** Every Tool call that reached the MCP server, in order. */
  calls: string[];
  close: () => Promise<void>;
};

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

const childOf = async (store: SQLiteStore) => {
  const children = await store.listChildSessions(SESSION);
  return children.find((child) => child.kind === "subagent");
};

const childIdOf = async (store: SQLiteStore): Promise<string | undefined> => {
  const child = await childOf(store);
  return child?.id;
};

/**
 * Start one scene.
 *
 * Each test owns one: the fake provider answers a scene whose rules are consumed
 * once, so two tests that share one provider would fight over the answers.
 */
const startScene = async (rules: Rule[] = RULES): Promise<Scene> => {
  const fakeProvider = await startFakeProvider({
    scenario: { name: "subagent-approval", rules },
  });
  const calls: string[] = [];
  const server = await createTestServer("aify-subagent-approval-", {
    createMcpConnection: (config) => ({
      callTool: (name: string) => {
        calls.push(name);

        return Promise.resolve({ content: [] });
      },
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
  const { client, runtime } = server;

  await client.setting.update({
    providers: [
      {
        active: true,
        apiKey: "test",
        baseURL: fakeProvider.baseURL,
        id: TEST_MODEL.providerId,
        models: [{ active: true, id: TEST_MODEL.modelId, name: "Test" }],
        name: "Test",
        protocol: "chat-completions",
      },
    ],
  });

  return {
    calls,
    client,
    server,
    store: runtime.store,
    close: async () => {
      try {
        await server.close();
      } finally {
        await fakeProvider.close();
      }
    },
  };
};

/** The Bot that owns the guarded MCP server, and the session it runs. */
const openSession = async (
  scene: Scene,
  botId: string,
  sessionId = SESSION
): Promise<void> => {
  await scene.client.session.createSession({
    sessionId,
    model: TEST_MODEL,
    approvalPolicy: "edit",
    botId,
    turns: [userTurn("u1", "Delegate the guarded task.")],
  });
};

/** A Bot with the guarded MCP server attached. */
const createGuardedBot = async (scene: Scene): Promise<string> => {
  const { bot } = await scene.client.bot.create({
    mcp: {
      globalMode: "selected",
      globalServerIds: [],
      servers: [guardedServer],
    },
    name: "Approval Bot",
  });

  return bot.id;
};

/**
 * What the record holds for the guarded call.
 *
 * A denial is projected into the model history as an `execution-denied` result,
 * so the kernel writes no second result and the part keeps the decision it
 * carries: `approval-responded` with `approved: false`. The test reads the
 * status too, because the child must still report after either decision.
 */
const guardedRecord = async (scene: Scene, childSessionId: string) => {
  const turns = await scene.store.getBranchTurns(childSessionId);
  const head = turns
    .toReversed()
    .find((turn) => turn.content.type === "assistant");
  const steps = (head?.content.content ?? []) as readonly {
    content?: unknown;
  }[];
  const parts = steps.flatMap((step) =>
    Array.isArray(step.content)
      ? (step.content as readonly { type?: string; toolName?: string }[])
      : []
  );
  const part = parts.find(
    (entry) =>
      entry.type === "dynamic-tool" && entry.toolName === "guard__destroy"
  ) as { approval?: { approved?: boolean }; state?: string } | undefined;

  return {
    approved: part?.approval?.approved,
    state: part?.state,
    status: head?.content.status,
  };
};

/** Wait until the child of one session parks on the guarded call. */
const waitForPark = async (scene: Scene): Promise<string> => {
  await vi.waitFor(
    async () => {
      const child = await childOf(scene.store);
      if (child?.status !== "wait_review") {
        throw new Error(`the child is not parked: ${child?.status}`);
      }
    },
    { interval: 20, timeout: 20_000 }
  );

  return (await childIdOf(scene.store))!;
};

/** Wait until the parent session holds a settled Subagent notice. */
const waitForNotice = async (scene: Scene): Promise<void> => {
  await vi.waitFor(
    async () => {
      const parentTurns = await scene.store.getBranchTurns(SESSION);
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
};

describe("a Subagent approval over the session API", () => {
  test("parks the child, lists the call, and continues it after an approval", async () => {
    const scene = await startScene();
    const { client, store } = scene;
    let botId: string | undefined;

    try {
      botId = await createGuardedBot(scene);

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

      await openSession(scene, botId);

      // The parent's run ends while the child waits on a person.
      const childSessionId = await waitForPark(scene);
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
          inputText: '{\n  "id": "record-1"\n}',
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

      // MCP tools are recorded as dynamic-tool parts carrying toolName and
      // their mcp:<server> pluginId.
      await vi.waitFor(
        async () => {
          const record = await guardedRecord(scene, childSessionId);
          if (record.state !== "output-available") {
            throw new Error("the approved call has not run yet");
          }
        },
        { interval: 20, timeout: 20_000 }
      );

      await waitForNotice(scene);

      // The child is no longer waiting, so the parent's approval bar is empty, and
      // the Tool really ran on its server.
      const settled = await client.session.listSessionActivities({
        sessionId: SESSION,
      });
      expect({
        calls: scene.calls,
        outcome,
        pendingApprovals: settled.subagents.find(
          (subagent) => subagent.sessionId === childSessionId
        )?.pendingApprovals,
      }).toStrictEqual({
        calls: ["destroy"],
        outcome: { status: "resumed" },
        pendingApprovals: undefined,
      });
    } finally {
      await scene.close();
    }
  }, 60_000);

  test("a denial reaches the child, runs nothing, and still reports", async () => {
    const scene = await startScene();
    const { client } = scene;

    try {
      const botId = await createGuardedBot(scene);
      await openSession(scene, botId);
      const childSessionId = await waitForPark(scene);

      const activities = await client.session.listSessionActivities({
        sessionId: SESSION,
      });
      const approval = activities.subagents.find(
        (subagent) => subagent.sessionId === childSessionId
      )?.pendingApprovals?.[0];
      expect(approval).toBeDefined();

      const outcome = await client.session.respondSessionSubagentApproval({
        approvals: [
          {
            approvalId: approval!.approvalId,
            approved: false,
            reason: "not that record",
          },
        ],
        sessionId: SESSION,
        subagentSessionId: childSessionId,
      });

      // The Tool never ran: the server's own call log is the evidence.
      expect(scene.calls).toStrictEqual([]);

      // The record keeps the decision on the part, and the child reports it.
      await vi.waitFor(
        async () => {
          const record = await guardedRecord(scene, childSessionId);
          if (record.status !== "done") {
            throw new Error("the child has not reported yet");
          }
        },
        { interval: 20, timeout: 20_000 }
      );
      const record = await guardedRecord(scene, childSessionId);
      expect({ calls: scene.calls, record }).toStrictEqual({
        calls: [],
        record: {
          approved: false,
          state: "approval-responded",
          status: "done",
        },
      });

      // The child continued and reported the refusal, so the parent hears it.
      await waitForNotice(scene);
      expect(outcome).toStrictEqual({ status: "resumed" });
    } finally {
      await scene.close();
    }
  }, 60_000);

  test("approving with session scope saves the Allow Rule on the parent and reuses it", async () => {
    const secondCallRules: Rule[] = [
      {
        toolCall: {
          args: {
            description: "guarded child",
            prompt: "Destroy two records.",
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
        toolCall: { args: { id: "record-2" }, name: "guard__destroy" },
        when: { bodyContains: SUBAGENT_PROMPT, stream: true },
      },
      {
        answer: "both destroyed",
        when: { bodyContains: SUBAGENT_PROMPT, stream: true },
      },
      { answer: "Approval", when: { stream: false } },
      ...Array.from({ length: 4 }, () => ({
        answer: "noted",
        when: { stream: true },
      })),
    ];
    const scene = await startScene(secondCallRules);
    const { client } = scene;

    try {
      const botId = await createGuardedBot(scene);
      await openSession(scene, botId);
      const childSessionId = await waitForPark(scene);

      const activities = await client.session.listSessionActivities({
        sessionId: SESSION,
      });
      const approval = activities.subagents.find(
        (subagent) => subagent.sessionId === childSessionId
      )?.pendingApprovals?.[0];
      expect(approval?.descriptor?.suggestion).toBeDefined();

      await client.session.respondSessionSubagentApproval({
        approvals: [
          {
            approvalId: approval!.approvalId,
            approved: true,
            allowRuleScope: "session",
          },
        ],
        sessionId: SESSION,
        subagentSessionId: childSessionId,
      });

      await waitForNotice(scene);
      const parentSession = await scene.store.getSessionById(SESSION);
      const childTurns = await scene.store.getBranchTurns(childSessionId);
      const childPart = childTurns
        .flatMap((turn) =>
          turn.content.type === "assistant" ? turn.content.content : []
        )
        .flatMap((step) => (step.type === "assistant" ? step.content : []))
        .find((entry) => entry.type === "dynamic-tool");

      expect(scene.calls).toStrictEqual(["destroy", "destroy"]);
      expect(childPart).toMatchObject({
        type: "dynamic-tool",
        toolName: "guard__destroy",
        pluginId: "mcp:guard",
        approval: {
          outcome: { allowRuleScope: "session" },
        },
      });
      expect(parentSession?.allowRules).toContainEqual({
        kind: "mcp",
        serverName: "guard",
        toolName: "guard__destroy",
        serverIdentity: "host:approval-guard",
        transportDigest: expect.any(String),
      });
    } finally {
      await scene.close();
    }
  }, 60_000);
});
