import type {
  AgentStreamEvent,
  AgentTurn,
  AgentUserTurn,
  InboxItem,
} from "@workspace/agent-client";
import { APICallError } from "ai";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { AgentContext } from "../src/agent-context.js";
import { AgentSession } from "../src/agent-session.js";
import { Agent } from "../src/agents.js";
import type { ModelGateway } from "../src/kernel/model-gateway.js";
import type { AgentStore } from "../src/storage/index.js";
import type { SessionRecord } from "../src/storage/types.js";
import { executeToolCalls } from "../src/tools/execution.js";
import type * as ExecutionModule from "../src/tools/execution.js";
import type { AgentToolSet } from "../src/types.js";
import { asTurns, userTurn } from "./compaction/fixtures.js";
import { testModel, testResolveModel } from "./helpers/model-target.js";
import { testSandbox } from "./helpers/sandbox.js";
import { scriptedGateway, stepResult } from "./helpers/scripted-gateway.js";
import type { ScriptedGateway } from "./helpers/scripted-gateway.js";

// 重试之间的等待由 `wait-for` 自己的测试盯住；这里不让它花真实时间。
vi.mock(import("../src/utils/wait-for.js"), () => ({
  waitFor: () => Promise.resolve(),
}));

// Tool execution is replaced for the approval case: the real one decides by
// running the tool, which is not the loop's concern here.
vi.mock(import("../src/tools/execution.js"), async (importOriginal) => {
  const actual = await importOriginal<typeof ExecutionModule>();
  return {
    ...actual,
    executeToolCalls: vi.fn<
      typeof ExecutionModule.executeToolCalls
    >() as unknown as typeof actual.executeToolCalls,
  };
});

const executeToolCallsMock = vi.mocked(executeToolCalls);

const sessionRow: SessionRecord = {
  id: "session-1",
  title: "Test session",
  metadata: {},
  botId: "default",
  delegateBotId: null,
  projectId: null,
  kind: "main",
  activeHeadId: null,
  activeStreamId: null,
  status: "idle",
  forkedFromSessionId: null,
  parentSessionId: null,
  parentToolCallId: null,
  subagentName: null,
  lastPayload: null,
  approvalPolicy: "edit",
  deletedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

/** FakeStore tracking begun, settled, and updated turns. */
class FakeStore {
  readonly savedSteps: unknown[] = [];
  readonly begun: unknown[] = [];
  readonly updated: { id: string; stepIds: ReadonlySet<string> }[] = [];
  readonly inbox: FakeInbox;

  constructor(inbox: FakeInbox = new FakeInbox()) {
    this.inbox = inbox;
  }

  listInboxItems(): Promise<InboxItem[]> {
    return this.inbox.listSteering();
  }

  claimSteeringTurns(
    input: Parameters<AgentStore["claimSteeringTurns"]>[0]
  ): ReturnType<AgentStore["claimSteeringTurns"]> {
    return this.inbox.claimSteeringTurns(input);
  }

  getSessionById(): Promise<SessionRecord> {
    return Promise.resolve(sessionRow);
  }

  saveTurn(): Promise<number> {
    return Promise.resolve(1);
  }

  beginTurn({ turn }: { turn: unknown }): Promise<void> {
    this.begun.push(turn);
    return Promise.resolve();
  }

  saveStep(step: unknown): Promise<number> {
    this.savedSteps.push(step);
    return Promise.resolve(1);
  }

  updateTurn(
    _sessionId: string,
    id: string,
    _turn: unknown,
    { stepIds }: { stepIds?: ReadonlySet<string> } = {}
  ): Promise<number> {
    this.updated.push({ id, stepIds: stepIds ?? new Set() });
    return Promise.resolve(1);
  }
}

/** FakeInbox claiming step-boundary items into standalone user turns. */
class FakeInbox {
  messages: InboxItem[] = [];
  readonly settledAssistants: AgentTurn<AgentToolSet>[] = [];

  listSteering(): Promise<InboxItem[]> {
    return Promise.resolve(
      this.messages.filter((message) => message.deliverAt === "step-boundary")
    );
  }

  claimSteeringTurns({
    assistantTurn,
    messageIds,
    settledAt,
  }: {
    sessionId: string;
    assistantTurn: AgentTurn<AgentToolSet>;
    streamId: string;
    messageIds: string[];
    settledAt: number;
  }): Promise<{ inboxItemId: string; turn: AgentUserTurn }[]> {
    const claimed = this.messages.filter((message) =>
      messageIds.includes(message.id)
    );
    this.messages = this.messages.filter(
      (message) => !messageIds.includes(message.id)
    );

    if (claimed.length === 0) {
      return Promise.resolve([]);
    }

    this.settledAssistants.push({
      ...assistantTurn,
      status: "done",
      completedAt: settledAt,
    });

    return Promise.resolve(
      claimed.map((message) => ({
        inboxItemId: message.id,
        turn: {
          ...message.content,
          createdAt: message.createdAt,
          completedAt: message.createdAt,
          status: "done" as const,
        },
      }))
    );
  }
}

const steeringMessage = (id: string, text: string): InboxItem => ({
  seq: 0,
  id,
  sessionId: "session-1",
  kind: "user-message",
  dedupeKey: id,
  deliverAt: "step-boundary",
  content: userTurn(`turn-${id}`, text),
  payload: { model: testModel() },
  createdAt: 1,
});

const makeAgent = (inbox: FakeInbox, gateway: ModelGateway) => {
  const store = new FakeStore(inbox);
  const session = new AgentSession({ turns: [] });
  const context = new AgentContext({
    sandbox: testSandbox("/tmp", "/tmp/session-1"),

    sessionId: "session-1",
    model: testModel(),
    projectDirs: ["/tmp"],
    sessionDir: "/tmp/session-1",
  });

  const agent = new Agent({
    approvalPolicy: "edit",
    name: "main",
    sessionId: "session-1",
    session,
    store: store as unknown as AgentStore,
    context,
    model: testModel(),
    resolveModel: testResolveModel,
    gateway,
  });

  return { agent, store, session };
};

const runTurn = async (
  agent: Agent,
  turns: AgentTurn<AgentToolSet>[],
  onFinish: (
    outcome: unknown,
    turn?: AgentTurn<AgentToolSet>
  ) => Promise<void> = () => Promise.resolve()
) => {
  const stream = await agent.stream({
    turns,
    model: testModel(),
    streamId: "stream-1",
    signal: { type: "turn" },
    onFinish,
  });

  const events: AgentStreamEvent<AgentToolSet>[] = [];
  const reader = stream.getReader();

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    events.push(value);
  }

  return events;
};

const lastUserMessageText = (
  gateway: ScriptedGateway,
  callIndex: number
): string | undefined => {
  const call = gateway.streamCalls[callIndex]?.request;
  // The scripted gateway records a shallow copy of the messages at call time,
  // so find the last user message in that snapshot.
  const message = call?.messages.findLast(
    (candidate) => candidate.role === "user"
  );
  if (message?.role !== "user" || !Array.isArray(message.content)) {
    return undefined;
  }
  const [part] = message.content as { type?: string; text?: string }[];
  return part?.type === "text" ? part.text : undefined;
};

describe("agent steering", () => {
  beforeEach(() => {
    executeToolCallsMock.mockReset();
    // 没有工具调用时，真实的执行器返回的就是这份空结果；这里必须显式给默认值，
    // 否则被 mock 的函数会返回 undefined。
    executeToolCallsMock.mockResolvedValue({
      awaitingApproval: false,
      outcomes: [],
      toolExecutionMs: {},
      toolMessages: [],
    } as never);
  });

  test("splits into a new user turn and assistant turn on step-boundary steering", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent, session, store } = makeAgent(inbox, gateway);

    gateway.script(
      stepResult({ text: "First answer." }),
      stepResult({ text: "Second answer." })
    );

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect({
      calls: gateway.streamCalls.length,
      lastUser: lastUserMessageText(gateway, 1),
      hasSteer: events.some((event) => event.type === "turn.steer"),
      starts: events.filter((event) => event.type === "turn.start").length,
      finishes: events.filter((event) => event.type === "turn.finish").length,
      settledCount: inbox.settledAssistants.length,
      begunCount: store.begun.length,
      turnTypes: session.turns.map((turn) => turn.type),
    }).toStrictEqual({
      calls: 2,
      lastUser: "Try the other path.",
      hasSteer: true,
      starts: 2,
      finishes: 2,
      settledCount: 1,
      begunCount: 2,
      turnTypes: ["user", "assistant", "user", "assistant"],
    });
  });

  test("delivers the final assistant turn after a steering split to onFinish", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent, session } = makeAgent(inbox, gateway);

    gateway.script(
      stepResult({ text: "First answer." }),
      stepResult({ text: "Final answer." })
    );

    let finishedTurn: AgentTurn<AgentToolSet> | undefined;
    await runTurn(agent, asTurns(userTurn("u1", "Start.")), (_o, turn) => {
      finishedTurn = turn;
      return Promise.resolve();
    });

    expect(finishedTurn?.id).toBe(session.turns.at(-1)?.id);
    expect(finishedTurn?.id).not.toBe(inbox.settledAssistants[0]?.id);
    expect(finishedTurn?.status).toBe("done");
  });

  test("keeps the running assistant turn open when steering was canceled before claim", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Canceled.")];
    // Simulate a concurrent cancel between listSteering and claimSteeringTurns.
    inbox.claimSteeringTurns = () => {
      inbox.messages = [];
      return Promise.resolve([]);
    };
    const gateway = scriptedGateway();
    const { agent, session } = makeAgent(inbox, gateway);

    gateway.script(stepResult({ text: "Only answer." }));

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect(gateway.streamCalls).toHaveLength(1);
    expect(events.some((event) => event.type === "turn.steer")).toBeFalsy();
    expect(events.filter((event) => event.type === "turn.start")).toHaveLength(
      1
    );
    expect(session.turns.map((turn) => turn.type)).toStrictEqual([
      "user",
      "assistant",
    ]);
  });

  test("does not rewrite already-settled steering or split turns at run end", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent, store } = makeAgent(inbox, gateway);

    gateway.script(
      stepResult({ text: "First answer." }),
      stepResult({ text: "Second answer." })
    );

    await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    // Only the final assistant turn header is updated at run end, with zero unpersisted steps.
    expect(store.updated.length).toBeGreaterThan(0);
    expect(
      store.updated.every((entry) => entry.stepIds.size === 0)
    ).toBeTruthy();
    expect(
      store.updated.every(
        (entry) => entry.id !== inbox.settledAssistants[0]?.id
      )
    ).toBeTruthy();
  });

  test("does not hand a steering message to the retry step", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent } = makeAgent(inbox, gateway);

    gateway.script(
      new APICallError({
        message: "Too Many Requests",
        url: "https://example.test/v1/chat",
        requestBodyValues: {},
        statusCode: 429,
        isRetryable: true,
      }),
      stepResult({ text: "Recovered." }),
      stepResult({ text: "With steering." })
    );

    const events = await runTurn(agent, asTurns(userTurn("u1", "Hi.")));
    const types = events.map((event) => event.type);
    const retry = types.indexOf("step.retry");
    const steer = types.indexOf("turn.steer");

    // 引导消息在重试之后才被领：重试是把同一个请求重新请求一次，不夹带新消息。
    expect(retry).toBeGreaterThan(-1);
    expect(steer).toBeGreaterThan(retry);
  });

  test("ends the turn when no steering message is waiting", async () => {
    const inbox = new FakeInbox();
    const gateway = scriptedGateway();
    const { agent } = makeAgent(inbox, gateway);

    gateway.script(stepResult({ text: "Only answer." }));

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect(gateway.streamCalls).toHaveLength(1);
    expect(events.some((event) => event.type === "turn.steer")).toBeFalsy();
  });

  test("keeps steering queued when the step left an invalid tool call", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent } = makeAgent(inbox, gateway);

    gateway.script(
      stepResult({
        toolCalls: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: {},
            invalid: true,
          },
        ],
        responseMessages: [],
      })
    );

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect(gateway.streamCalls).toHaveLength(1);
    expect(events.some((event) => event.type === "turn.steer")).toBeFalsy();
    expect(inbox.messages).toHaveLength(1);
  });

  test("keeps steering queued when the step is held for approval", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent } = makeAgent(inbox, gateway);

    executeToolCallsMock.mockResolvedValueOnce({
      awaitingApproval: true,
      outcomes: [],
      toolExecutionMs: {},
      toolMessages: [],
    } as never);

    gateway.script(
      stepResult({
        toolCalls: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: {},
          },
        ],
        responseMessages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "call-1",
                toolName: "bash",
                input: {},
              },
            ],
          },
        ],
      })
    );

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect(gateway.streamCalls).toHaveLength(1);
    expect(events.some((event) => event.type === "turn.steer")).toBeFalsy();
    expect(inbox.messages).toHaveLength(1);
  });

  test("applies steering after a tool round completes", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent } = makeAgent(inbox, gateway);

    executeToolCallsMock.mockResolvedValueOnce({
      awaitingApproval: false,
      outcomes: [{}],
      toolExecutionMs: {},
      toolMessages: [{ role: "tool", content: [] }],
    } as never);

    gateway.script(
      stepResult({
        toolCalls: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: "bash",
            input: {},
          },
        ],
        responseMessages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "call-1",
                toolName: "bash",
                input: {},
              },
            ],
          },
        ],
      }),
      stepResult({ text: "Done." })
    );

    await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect(gateway.streamCalls).toHaveLength(2);
    expect(lastUserMessageText(gateway, 1)).toBe("Try the other path.");
  });

  test("does not leak previous turn usage when a post-steering turn fails early", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent } = makeAgent(inbox, gateway);

    gateway.script(
      stepResult({ text: "First answer." }),
      stepResult({ error: new Error("upstream failed") })
    );

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));
    const finishes = events.filter((event) => event.type === "turn.finish");

    expect(finishes).toHaveLength(2);
    expect(finishes[0]?.usage?.totalTokens).toBe(15);
    expect(finishes[1]?.status).toBe("error");
    expect(finishes[1]?.usage).toBeUndefined();
  });

  test("does not append a turn the assembler already holds", () => {
    const session = new AgentSession({ turns: [] });
    const turn = userTurn("u1", "Hello.");

    session.turns.push(turn);
    session.finishTurn({ turn });

    expect(session.turns).toHaveLength(1);
  });
});
