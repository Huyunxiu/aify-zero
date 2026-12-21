import type {
  AgentStreamEvent,
  AgentTurn,
  AgentUserTurn,
  InboxItem,
  TextStreamFinishTurnEvent,
} from "@workspace/agent-client";
import { APICallError } from "ai";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { Agent } from "../../src/agents.js";
import type { ModelGateway } from "../../src/kernel/model-gateway.js";
import type { AgentStore } from "../../src/storage/index.js";
import type { SessionRecord } from "../../src/storage/types.js";
import { executeToolCalls } from "../../src/tools/execution.js";
import type * as ExecutionModule from "../../src/tools/execution.js";
import type { AgentToolSet } from "../../src/types.js";
import { asTurns, userTurn } from "../compaction/fixtures.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import {
  scriptedGateway,
  stepResult,
  usage,
} from "../helpers/scripted-gateway.js";

vi.mock(import("../../src/utils/wait-for.js"), () => ({
  waitFor: () => Promise.resolve(),
}));

vi.mock(import("../../src/tools/execution.js"), async (importOriginal) => {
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
  projectId: null,
  kind: "main",
  activeHeadId: null,
  activeStreamId: null,
  status: "idle",
  forkedFromSessionId: null,
  parentSessionId: null,
  parentToolCallId: null,
  subagentName: null,
  delegateBotId: null,
  lastPayload: null,
  approvalPolicy: "edit",
  deletedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

class FakeStore {
  readonly begun: unknown[] = [];
  readonly updated: { id: string; turn: AgentTurn<AgentToolSet> }[] = [];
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

  saveStep(): Promise<number> {
    return Promise.resolve(1);
  }

  updateTurn(
    _sessionId: string,
    id: string,
    turn: AgentTurn<AgentToolSet>
  ): Promise<number> {
    this.updated.push({ id, turn });
    return Promise.resolve(1);
  }
}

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

/** The tool call a two-step turn makes before it answers. */
const toolRound = () => ({
  awaitingApproval: false,
  outcomes: [{}],
  toolExecutionMs: { "call-1": 300 },
  toolMessages: [{ role: "tool", content: [] }],
});

const toolCall = {
  type: "tool-call",
  toolCallId: "call-1",
  toolName: "bash",
  input: {},
};
const toolCallMessage = {
  role: "assistant",
  content: [toolCall],
};

const makeAgent = (gateway: ModelGateway, inbox = new FakeInbox()) => {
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

  return { agent, context, inbox, session, store };
};

const runTurn = async (agent: Agent, turns: AgentTurn<AgentToolSet>[]) => {
  const stream = await agent.stream({
    turns,
    model: testModel(),
    streamId: "stream-1",
    signal: { type: "turn" },
    onFinish: () => Promise.resolve(),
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

const finishesOf = (
  events: readonly AgentStreamEvent<AgentToolSet>[]
): TextStreamFinishTurnEvent[] =>
  events.filter(
    (event): event is TextStreamFinishTurnEvent => event.type === "turn.finish"
  );

describe("a turn's settled numbers", () => {
  beforeEach(() => {
    executeToolCallsMock.mockReset();
    executeToolCallsMock.mockResolvedValue({
      awaitingApproval: false,
      outcomes: [],
      toolExecutionMs: {},
      toolMessages: [],
    } as never);
  });

  test("sums the usage and the timing of every completed step", async () => {
    const gateway = scriptedGateway();
    const { agent, session } = makeAgent(gateway);
    executeToolCallsMock.mockResolvedValueOnce(toolRound() as never);

    gateway.script(
      stepResult({
        performance: {
          outputTokensPerSecond: 5,
          responseTimeMs: 900,
          stepTimeMs: 1000,
          timeToFirstOutputMs: 200,
        },
        text: "",
        toolCalls: [toolCall],
        responseMessages: [toolCallMessage],
        usage: usage(100),
      }),
      stepResult({
        performance: {
          outputTokensPerSecond: 10,
          responseTimeMs: 400,
          stepTimeMs: 500,
          timeToFirstOutputMs: 100,
        },
        text: "Done.",
        usage: usage(10),
      })
    );

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));
    const [finish] = finishesOf(events);
    const turn = session.turns.at(-1);

    expect({
      contextTokens: finish?.contextTokens,
      streamMs: finish?.performance?.outputStreamMs,
      tokensPerSecond: finish?.performance?.outputTokensPerSecond,
      usage: finish?.usage?.totalTokens,
    }).toMatchObject({
      contextTokens: 15,
      // 5 output tokens at 5/s, then 5 at 10/s: 1500ms for 10 tokens.
      streamMs: 1500,
      tokensPerSecond: 10 / 1.5,
      usage: 120,
    });
    expect(finish?.performance).toMatchObject({
      modelTimeMs: 1300,
      stepCount: 2,
      timeToFirstOutputMs: 200,
      toolTimeMs: 300,
    });
    // The header the store writes carries the same numbers.
    expect(turn).toMatchObject({
      contextTokens: 15,
      performance: { stepCount: 2 },
      usage: { totalTokens: 120 },
    });
  });

  test("leaves a failed retry attempt out of the turn", async () => {
    const gateway = scriptedGateway();
    const { agent } = makeAgent(gateway);
    executeToolCallsMock.mockResolvedValueOnce(toolRound() as never);

    gateway.script(
      stepResult({
        text: "",
        toolCalls: [toolCall],
        responseMessages: [toolCallMessage],
        usage: usage(100),
      }),
      stepResult({
        error: new APICallError({
          isRetryable: true,
          message: "Too Many Requests",
          requestBodyValues: {},
          statusCode: 429,
          url: "https://example.test/v1/chat",
        }),
        usage: usage(500),
      }),
      stepResult({ text: "Recovered.", usage: usage(10) })
    );

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));
    const [finish] = finishesOf(events);

    // The failed attempt spent tokens, but its step never ended, so its spend
    // is not part of the answer a reader can see.
    expect(finish?.usage?.totalTokens).toBe(120);
    expect(events.filter((event) => event.type === "step.retry")).toHaveLength(
      1
    );
  });

  test("draws no timing for a turn whose steps reported none", async () => {
    const gateway = scriptedGateway();
    const { agent, session } = makeAgent(gateway);
    gateway.script(stepResult({ text: "Only answer." }));

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));
    const [finish] = finishesOf(events);

    expect(finish?.usage?.totalTokens).toBe(15);
    expect(finish?.performance).toBeUndefined();
    expect(session.turns.at(-1)?.performance).toBeUndefined();
  });

  test("a steering split settles each turn with its own numbers", async () => {
    const inbox = new FakeInbox();
    inbox.messages = [steeringMessage("steer-1", "Try the other path.")];
    const gateway = scriptedGateway();
    const { agent, session } = makeAgent(gateway, inbox);

    gateway.script(
      stepResult({
        performance: { responseTimeMs: 800, stepTimeMs: 1000 },
        text: "First answer.",
        usage: usage(100),
      }),
      stepResult({
        performance: { responseTimeMs: 400, stepTimeMs: 500 },
        text: "Second answer.",
        usage: usage(10),
      })
    );

    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));
    const [first, second] = finishesOf(events);

    expect({
      first: [first?.usage?.totalTokens, first?.performance?.stepCount],
      second: [second?.usage?.totalTokens, second?.performance?.stepCount],
    }).toStrictEqual({ first: [105, 1], second: [15, 1] });

    // The claim writes the split turn with the numbers it settled on.
    expect({
      modelTimeMs: inbox.settledAssistants[0]?.performance?.modelTimeMs,
      usage: inbox.settledAssistants[0]?.usage?.totalTokens,
    }).toStrictEqual({ modelTimeMs: 800, usage: 105 });

    const assistantTurns = session.turns.filter(
      (turn) => turn.type === "assistant"
    );
    expect(assistantTurns.map((turn) => turn.usage?.totalTokens)).toStrictEqual(
      [105, 15]
    );
  });
});
