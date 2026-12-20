import type {
  AgentStreamEvent,
  AgentTurn,
  InboxItem,
} from "@workspace/agent-client";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { AgentContext } from "../src/agent-context.js";
import { AgentSession } from "../src/agent-session.js";
import { Agent } from "../src/agents.js";
import type { RuntimeSettingsPatch } from "../src/hooks-manager.js";
import type { AgentInbox } from "../src/inbox/agent-inbox.js";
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

class FakeStore {
  readonly savedSteps: unknown[] = [];
  readonly begun: unknown[] = [];
  readonly updated: { id: string; stepIds: ReadonlySet<string> }[] = [];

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

/** 空的 Inbox：这些测试不关心引导消息。 */
class FakeInbox {
  listSteering(): Promise<InboxItem[]> {
    return Promise.resolve([]);
  }

  claimSteeringTurns(): Promise<never[]> {
    return Promise.resolve([]);
  }
}

const makeAgent = (gateway: ModelGateway) => {
  const store = new FakeStore();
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
    inbox: new FakeInbox() as unknown as AgentInbox,
    context,
    model: testModel(),
    resolveModel: testResolveModel,
    gateway,
  });

  return { agent, store };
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

const stepStarts = (events: AgentStreamEvent<AgentToolSet>[]) =>
  events.filter((event) => event.type === "step.start");

const instructionsOf = (
  gateway: ScriptedGateway,
  callIndex: number
): string | undefined => {
  const call = gateway.streamCalls[callIndex]?.request;
  return call?.instructions;
};

const toolStep = () =>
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
  });

describe("start hook patches", () => {
  beforeEach(() => {
    executeToolCallsMock.mockReset();
    executeToolCallsMock.mockResolvedValue({
      awaitingApproval: false,
      outcomes: [{}],
      toolExecutionMs: {},
      toolMessages: [{ role: "tool", content: [] }],
    } as never);
  });

  test("turn_start can replace the model, and cannot replace the prompt", async () => {
    const gateway = scriptedGateway();
    const { agent } = makeAgent(gateway);
    agent.hooks.on(
      "turn_start",
      (event) =>
        ({
          model: {
            providerId: event.model.providerId,
            modelId: `${event.model.modelId}-switched`,
          },
          // A plugin written in JavaScript can send this key. The merge ignores
          // it, so the prompt keeps the writer that assembled it.
          instructions: "# Injected turn note",
        }) as unknown as RuntimeSettingsPatch
    );

    gateway.script(stepResult({ text: "Done." }));
    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    const [step] = stepStarts(events);
    expect(step).toMatchObject({
      type: "step.start",
      request: { model: "test-model-switched" },
    });
    expect(instructionsOf(gateway, 0)).toBe("");
  });

  test("step_start only changes the step it fired for", async () => {
    const gateway = scriptedGateway();
    const { agent } = makeAgent(gateway);
    let assistantSteps = 0;
    agent.hooks.on("step_start", (event) => {
      if (event.stepType !== "assistant") {
        return;
      }
      assistantSteps += 1;
      return assistantSteps === 1
        ? { model: { providerId: "test-provider", modelId: "step-model" } }
        : undefined;
    });

    gateway.script(toolStep(), stepResult({ text: "Done." }));
    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    const steps = stepStarts(events);
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ request: { model: "step-model" } });
    expect(steps[1]).toMatchObject({ request: { model: "test-model" } });
  });

  test("merges every handler's patch in registration order", async () => {
    const gateway = scriptedGateway();
    const { agent } = makeAgent(gateway);
    agent.hooks.on("turn_start", () => ({
      model: { providerId: "test-provider", modelId: "first-model" },
    }));
    agent.hooks.on("turn_start", () => ({
      model: { providerId: "test-provider", modelId: "second-model" },
    }));

    gateway.script(stepResult({ text: "Done." }));
    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect(stepStarts(events)[0]).toMatchObject({
      request: { model: "second-model" },
    });
    expect(instructionsOf(gateway, 0)).toBe("");
  });

  test("leaves the turn untouched when a handler has no opinion", async () => {
    const gateway = scriptedGateway();
    const { agent } = makeAgent(gateway);
    agent.hooks.on("turn_start", () => {});
    agent.hooks.on("step_start", () => {});

    gateway.script(stepResult({ text: "Done." }));
    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect(stepStarts(events)[0]).toMatchObject({
      request: { model: "test-model" },
    });
    expect(instructionsOf(gateway, 0)).toBe("");
  });

  test("keeps the turn running when a handler throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      /* keep the test output clean */
    });
    const gateway = scriptedGateway();
    const { agent } = makeAgent(gateway);
    agent.hooks.on("turn_start", () => {
      throw new Error("boom");
    });

    gateway.script(stepResult({ text: "Done." }));
    const events = await runTurn(agent, asTurns(userTurn("u1", "Start.")));

    expect(events.some((event) => event.type === "step.finish")).toBeTruthy();
    expect(stepStarts(events)[0]).toMatchObject({
      request: { model: "test-model" },
    });
    warn.mockRestore();
  });
});
