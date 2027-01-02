import {
  findToolPartByToolCallId,
  reduceSessionEvents,
} from "@workspace/agent-client";
import type { SessionEventRecord } from "@workspace/agent-client";
import { SandboxExecDisconnectedError } from "@workspace/sandbox";
import { tool } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { Capabilities } from "../../src/extensions/capabilities";
import { Extension } from "../../src/extensions/types";
import type * as GatewayModule from "../../src/model/gateway";
import { turnDetailOf } from "../../src/storage/turn-record";
import {
  buildSubagent,
  readSubagentResult,
  subagentHostOf,
} from "../../src/subagent/create";
import { getSubagentDefinition } from "../../src/subagent/definitions";
import { composeSubagentNotice } from "../../src/subagent/notice";
import { convertToModelMessages } from "../../src/utils/convert-to-model-message";
import { testModel } from "../helpers/model-target";
import {
  scriptedGateway,
  stepResult,
  usage,
} from "../helpers/scripted-gateway";
import type { ScriptedGateway } from "../helpers/scripted-gateway";
import {
  asStore,
  FakeStore,
  makeAgent,
  readAll,
  runTurn,
} from "../helpers/turn-agent";

const childGatewayOverride = vi.hoisted(
  (): {
    next: ScriptedGateway | undefined;
  } => ({ next: undefined })
);

vi.mock(import("../../src/model/gateway"), async (importOriginal) => {
  const actual = await importOriginal<typeof GatewayModule>();

  return {
    ...actual,
    createModelGateway: (
      options: Parameters<typeof actual.createModelGateway>[0]
    ) => childGatewayOverride.next ?? actual.createModelGateway(options),
  };
});

function toolCallStep(callId: string, toolName: string, input: unknown) {
  return stepResult({
    finishReason: "tool-calls",
    rawFinishReason: "tool_calls",
    usage: usage(100),
    chunks: [
      {
        type: "tool-input-start",
        id: callId,
        toolName,
      },
      {
        type: "tool-call",
        toolCallId: callId,
        toolName,
        input,
      },
    ],
    toolCalls: [
      {
        type: "tool-call",
        toolCallId: callId,
        toolName,
        input,
      },
    ],
    responseMessages: [
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: callId,
            toolName,
            input,
          },
        ],
      },
    ],
  });
}

class SnapshottingStore extends FakeStore {
  readonly stepSnapshots: string[] = [];

  override saveStep(step: {
    stepId: string;
    seq: number;
    status: string;
  }): Promise<number> {
    this.stepSnapshots.push(JSON.stringify(step));
    return super.saveStep(step);
  }
}

describe("Run Guard kernel integration", () => {
  it("nudges once via hidden modelContext then interrupts on repeated tool call with replay parity", async () => {
    const store = new SnapshottingStore();
    const gateway = scriptedGateway();
    gateway.script(
      toolCallStep("c1", "echo-tool", { q: "same" }),
      toolCallStep("c2", "echo-tool", { q: "same" }),
      toolCallStep("c3", "echo-tool", { q: "same" }),
      toolCallStep("c4", "echo-tool", { q: "same" }),
      stepResult({ text: "should never reach step 5" })
    );

    const { agent, session } = makeAgent(store, { gateway });
    agent.registerTool(
      "echo-tool",
      tool({
        description: "Echo input",
        inputSchema: z.object({ q: z.string() }),
        execute: ({ q }) => Promise.resolve({ echoed: q }),
      })
    );

    const { finished } = await runTurn(agent, "trigger a loop");
    const call3 = findToolPartByToolCallId(session.turns, "c3");
    const warningParts = ["c1", "c2", "c3", "c4"].filter((id) =>
      findToolPartByToolCallId(session.turns, id)?.part.modelContext?.includes(
        "[Run Guard warning]"
      )
    );
    const warningCount =
      JSON.stringify(gateway.streamCalls[3]!.request.messages).split(
        "[Run Guard warning]"
      ).length - 1;
    const replayed = await convertToModelMessages(session.turns);
    const assistantTurn = session.turns.findLast(
      (turn) => turn.type === "assistant"
    );
    const detail = turnDetailOf(assistantTurn!);

    const events: SessionEventRecord[] = [
      {
        id: 1,
        sessionId: "session-1",
        seq: 1,
        v: 1,
        type: "turn.begin",
        at: assistantTurn!.createdAt,
        turnId: assistantTurn!.id,
        payload: {
          type: "assistant",
          parentId: null,
          metadata: {},
        },
      },
      {
        id: 2,
        sessionId: "session-1",
        seq: 2,
        v: 1,
        type: "turn.settle",
        at: assistantTurn!.completedAt ?? Date.now(),
        turnId: assistantTurn!.id,
        payload: {
          status: "interrupted",
          interruptReason: detail.interruptReason,
          interruptDetail: detail.interruptDetail,
        },
      },
    ];
    const [rebuilt] = reduceSessionEvents(events);

    expect({
      finished,
      callCount: gateway.streamCalls.length,
      prefixUnchanged:
        gateway.streamCalls[3]!.request.instructions ===
        gateway.streamCalls[0]!.request.instructions,
      step4HasWarning: JSON.stringify(
        gateway.streamCalls[3]!.request.messages
      ).includes("[Run Guard warning]"),
      partHasWarning: Boolean(
        call3?.part.modelContext?.includes("[Run Guard warning]")
      ),
      journaledStep3HasWarning: Boolean(
        store.stepSnapshots[2]?.includes("[Run Guard warning]")
      ),
      warningCount,
      warningParts,
      replayHasWarning: JSON.stringify(replayed).includes(
        "[Run Guard warning]"
      ),
    }).toStrictEqual({
      finished: ["interrupted"],
      callCount: 4,
      prefixUnchanged: true,
      step4HasWarning: true,
      partHasWarning: true,
      journaledStep3HasWarning: true,
      warningCount: 1,
      warningParts: ["c3"],
      replayHasWarning: true,
    });

    expect(assistantTurn).toMatchObject({
      status: "interrupted",
      interruptReason: "loop",
    });
    expect(rebuilt?.content).toMatchObject({
      status: "interrupted",
      interruptReason: "loop",
      interruptDetail: detail.interruptDetail,
    });
  });

  it("allows an internal Extension to replace the default guard via Capabilities.runGuard", async () => {
    const store = new FakeStore();
    const gateway = scriptedGateway();
    gateway.script(
      toolCallStep("c1", "echo-tool", { q: "first" }),
      stepResult({ text: "should not run after custom interrupt" })
    );

    class CustomGuardExtension extends Extension {
      constructor() {
        super({ id: "test.custom-guard" });
      }
      init(api: Parameters<Extension["init"]>[0]): void {
        api.provide(Capabilities.runGuard, () => ({
          onStep: () => ({
            action: "interrupt",
            reason: "budget",
            detail: "Custom policy halted after step 1.",
          }),
        }));
      }
    }

    const { agent, session } = makeAgent(store, { gateway });
    agent.registerTool(
      "echo-tool",
      tool({
        description: "Echo input",
        inputSchema: z.object({ q: z.string() }),
        execute: ({ q }) => Promise.resolve({ echoed: q }),
      })
    );
    await agent.registerExtension(new CustomGuardExtension());

    const { finished } = await runTurn(agent, "run with custom guard");
    const assistantTurn = session.turns.findLast(
      (turn) => turn.type === "assistant"
    );

    expect(finished).toStrictEqual(["interrupted"]);
    expect(gateway.streamCalls).toHaveLength(1);
    expect(assistantTurn).toMatchObject({
      status: "interrupted",
      interruptReason: "budget",
      interruptDetail: "Custom policy halted after step 1.",
    });
  });

  it("interrupts on budget when the step has a text answer and no tool calls", async () => {
    const store = new FakeStore();
    const gateway = scriptedGateway();
    gateway.script(
      stepResult({
        text: "This text answer crossed the budget.",
        usage: usage(60_000),
      })
    );

    const { agent, session } = makeAgent(store, { gateway });
    agent.context.runGuard = { budgetTokens: 50_000, maxStepsFuse: 500 };

    const { finished } = await runTurn(agent, "answer past the budget");
    const assistantTurn = session.turns.findLast(
      (turn) => turn.type === "assistant"
    );

    expect({
      finished,
      streamCalls: gateway.streamCalls.length,
      status: assistantTurn?.status,
      reason:
        assistantTurn?.status === "interrupted"
          ? assistantTurn.interruptReason
          : undefined,
    }).toStrictEqual({
      finished: ["interrupted"],
      streamCalls: 1,
      status: "interrupted",
      reason: "budget",
    });
  });

  it("uses the default 200k budget for a built-in child session kind", async () => {
    const underStore = new FakeStore();
    const underGateway = scriptedGateway();
    underGateway.script(
      stepResult({
        text: "Under the default child budget.",
        usage: usage(199_000),
      })
    );
    const { agent: underAgent } = makeAgent(underStore, {
      gateway: underGateway,
    });
    underAgent.context.sessionKind = "subagent";
    const under = await runTurn(underAgent, "stay under the child budget");

    const overStore = new FakeStore();
    const overGateway = scriptedGateway();
    overGateway.script(
      stepResult({
        text: "Over the default child budget.",
        usage: usage(200_000),
      })
    );
    const { agent: overAgent, session: overSession } = makeAgent(overStore, {
      gateway: overGateway,
    });
    overAgent.context.sessionKind = "subagent";
    const over = await runTurn(overAgent, "cross the child budget");
    const overTurn = overSession.turns.findLast(
      (turn) => turn.type === "assistant"
    );

    expect({
      under: under.finished,
      underStreamCalls: underGateway.streamCalls.length,
      over: over.finished,
      overStreamCalls: overGateway.streamCalls.length,
      overReason:
        overTurn?.status === "interrupted"
          ? overTurn.interruptReason
          : undefined,
      overDetail:
        overTurn?.status === "interrupted"
          ? overTurn.interruptDetail?.includes("200k")
          : false,
    }).toStrictEqual({
      under: ["done"],
      underStreamCalls: 1,
      over: ["interrupted"],
      overStreamCalls: 1,
      overReason: "budget",
      overDetail: true,
    });
  });

  it("detects structured { code: 'error' } tool returns and non-zero shell exit codes", async () => {
    const store = new FakeStore();
    const gateway = scriptedGateway();
    gateway.script(
      toolCallStep("e1", "edit-file", { path: "a.ts", n: 1 }),
      toolCallStep("s1", "read-file", { path: "x.ts" }),
      toolCallStep("e2", "edit-file", { path: "a.ts", n: 2 }),
      toolCallStep("s2", "read-file", { path: "y.ts" }),
      toolCallStep("e3", "edit-file", { path: "a.ts", n: 3 }),
      toolCallStep("s3", "read-file", { path: "z.ts" }),
      toolCallStep("e4", "edit-file", { path: "a.ts", n: 4 }),
      stepResult({ text: "should not reach step 8" })
    );

    const { agent, session } = makeAgent(store, { gateway });
    agent.registerTool(
      "edit-file",
      tool({
        description: "Simulated built-in edit returning structured error",
        inputSchema: z.object({ path: z.string(), n: z.number() }),
        execute: () =>
          Promise.resolve({ code: "error", output: "Target text not found" }),
      })
    );
    agent.registerTool(
      "read-file",
      tool({
        description: "Simulated built-in read",
        inputSchema: z.object({ path: z.string() }),
        execute: ({ path }) => Promise.resolve({ code: "ok", output: path }),
      })
    );

    const { finished } = await runTurn(agent, "loop on structured error");
    const assistantTurn = session.turns.findLast(
      (turn) => turn.type === "assistant"
    );

    // Also prove non-zero bash exit code triggers Pattern (2) with varying args.
    const shellStore = new FakeStore();
    const shellGateway = scriptedGateway();
    shellGateway.script(
      toolCallStep("b1", "bash", { command: "pnpm test a" }),
      toolCallStep("b2", "bash", { command: "pnpm test b" }),
      toolCallStep("b3", "bash", { command: "pnpm test c" }),
      toolCallStep("b4", "bash", { command: "pnpm test d" }),
      stepResult({ text: "should not reach step 5" })
    );
    const { agent: shellAgent } = makeAgent(shellStore, {
      gateway: shellGateway,
    });
    shellAgent.registerTool(
      "bash",
      tool({
        description: "Simulated bash returning non-zero exitCode",
        inputSchema: z.object({ command: z.string() }),
        execute: () =>
          Promise.resolve({
            code: "ok",
            output: "FAIL src/app.test.ts",
            metadata: { kind: "foreground", exitCode: 1 },
          }),
      })
    );
    const shellRun = await runTurn(shellAgent, "loop on failing shell");

    expect({
      structuredFinished: finished,
      structuredReason:
        assistantTurn?.status === "interrupted"
          ? assistantTurn.interruptReason
          : undefined,
      shellFinished: shellRun.finished,
      shellCalls: shellGateway.streamCalls.length,
    }).toStrictEqual({
      structuredFinished: ["interrupted"],
      structuredReason: "loop",
      shellFinished: ["interrupted"],
      shellCalls: 4,
    });
  });

  it("chains empty-inbox continuation onto the interrupted assistant turn without orphaning it", async () => {
    const store = new FakeStore();
    const gateway = scriptedGateway();
    gateway.script(
      toolCallStep("c1", "echo-tool", { q: "same" }),
      toolCallStep("c2", "echo-tool", { q: "same" }),
      toolCallStep("c3", "echo-tool", { q: "same" }),
      toolCallStep("c4", "echo-tool", { q: "same" }),
      stepResult({ text: "Resumed and finished." })
    );

    const { agent, session } = makeAgent(store, { gateway });
    agent.registerTool(
      "echo-tool",
      tool({
        description: "Echo input",
        inputSchema: z.object({ q: z.string() }),
        execute: ({ q }) => Promise.resolve({ echoed: q }),
      })
    );

    const first = await runTurn(agent, "loop then continue");
    const interruptedTurn = session.turns.findLast(
      (turn) => turn.type === "assistant"
    );
    const usersBefore = session.turns.filter(
      (turn) => turn.type === "user"
    ).length;

    const continuedFinished: string[] = [];
    const continuedStream = await agent.stream({
      turns: [...session.turns],
      model: testModel(),
      streamId: "stream-2",
      signal: { type: "turn" },
      onFinish: (status) => {
        continuedFinished.push(status);
        return Promise.resolve();
      },
    });
    await readAll(continuedStream);
    const usersAfter = session.turns.filter(
      (turn) => turn.type === "user"
    ).length;

    const secondBegun = store.begun.at(-1) as
      | { id: string; parentId: string | null }
      | undefined;

    expect({
      firstFinished: first.finished,
      continuedFinished,
      continuedParentId: secondBegun?.parentId,
      interruptedTurnId: interruptedTurn?.id,
      usersBefore,
      usersAfter,
    }).toStrictEqual({
      firstFinished: ["interrupted"],
      continuedFinished: ["done"],
      continuedParentId: interruptedTurn?.id,
      interruptedTurnId: interruptedTurn?.id,
      usersBefore: 1,
      usersAfter: 1,
    });
  });

  it("passes the parent's resolved subagent Run Guard into a built-in child", () => {
    const store = new FakeStore();
    const { agent: parent } = makeAgent(store);
    const override = { budgetTokens: 123_456, maxStepsFuse: 500 };
    parent.context.subagentRunGuard = override;

    const host = subagentHostOf(parent);
    const children = ["general", "explore", "plan"].map((name) => {
      const child = buildSubagent(host, {
        definition: getSubagentDefinition(name)!,
        turns: [],
        sessionId: `child-${name}`,
        store: asStore(store),
      });
      return { name, guard: child.context.runGuard };
    });

    expect(host.subagentRunGuard).toStrictEqual(override);
    expect(children).toStrictEqual([
      { name: "general", guard: override },
      { name: "explore", guard: override },
      { name: "plan", guard: override },
    ]);
  });

  it("runs a built-in general child under the parent's subagent Run Guard", async () => {
    const store = new FakeStore();
    const { agent: parent } = makeAgent(store);
    parent.context.subagentRunGuard = {
      budgetTokens: 100_000,
      maxStepsFuse: 500,
    };
    const host = subagentHostOf(parent);
    const childGateway = scriptedGateway();
    childGateway.script(
      stepResult({
        text: "Child answer crossed the inherited budget.",
        usage: usage(120_000),
      })
    );
    childGatewayOverride.next = childGateway;
    const child = buildSubagent(host, {
      definition: getSubagentDefinition("general")!,
      turns: [],
      sessionId: "child-run",
      store: asStore(store),
    });

    try {
      expect(child.gateway).toBe(childGateway);
      const { finished } = await runTurn(child, "child task");
      const assistantTurn = child.session.turns.findLast(
        (turn) => turn.type === "assistant"
      );

      expect({
        finished,
        streamCalls: childGateway.streamCalls.length,
        reason:
          assistantTurn?.status === "interrupted"
            ? assistantTurn.interruptReason
            : undefined,
      }).toStrictEqual({
        finished: ["interrupted"],
        streamCalls: 1,
        reason: "budget",
      });
    } finally {
      childGatewayOverride.next = undefined;
    }
  });

  it("round-trips an interrupted Subagent turn through readSubagentResult and composeSubagentNotice", async () => {
    const store = new FakeStore();
    const gateway = scriptedGateway();
    gateway.script(
      toolCallStep("c1", "echo-tool", { q: "same" }),
      toolCallStep("c2", "echo-tool", { q: "same" }),
      toolCallStep("c3", "echo-tool", { q: "same" }),
      toolCallStep("c4", "echo-tool", { q: "same" })
    );

    const { agent, session } = makeAgent(store, { gateway });
    agent.registerTool(
      "echo-tool",
      tool({
        description: "Echo input",
        inputSchema: z.object({ q: z.string() }),
        execute: ({ q }) => Promise.resolve({ echoed: q }),
      })
    );

    await runTurn(agent, "subagent loop");
    const result = readSubagentResult(session.turns);
    const notice = composeSubagentNotice({
      parentSessionId: "parent-1",
      sessionId: "child-1",
      name: "explore-1",
      subagentType: "explore",
      status: result.status,
      ...(result.interruptReason === undefined
        ? {}
        : { interruptReason: result.interruptReason }),
      ...(result.interruptDetail === undefined
        ? {}
        : { interruptDetail: result.interruptDetail }),
      report: result.report,
      dropped: 0,
    });

    expect(result.status).toBe("interrupted");
    expect(result.interruptReason).toBe("loop");
    expect(notice).toContain("settled: interrupted [run-guard:loop]");
    expect(notice).toContain("Run Guard: loop —");
  });

  it("settles a turn as interrupted (worker_disconnected) and preserves prior settled turns on remote command disconnect", async () => {
    const store = new SnapshottingStore();
    const gateway = scriptedGateway();
    gateway.script(
      stepResult({
        text: "Turn 1 settled safely.",
        chunks: [
          { type: "text-start", id: "t1" },
          { type: "text-delta", id: "t1", text: "Turn 1 settled safely." },
          { type: "text-end", id: "t1" },
        ],
      }),
      toolCallStep("c-disconnect", "remote-bash", { cmd: "sleep 60" }),
      stepResult({ text: "should never run after disconnect" })
    );

    const { agent, session } = makeAgent(store, { gateway });
    agent.registerTool(
      "remote-bash",
      tool({
        description: "Run remote command",
        inputSchema: z.object({ cmd: z.string() }),
        execute: (): Promise<string> =>
          Promise.reject(
            new SandboxExecDisconnectedError({
              execId: "exec-42",
              graceMs: 45_000,
              receivedBytes: 128,
            })
          ),
      })
    );

    await runTurn(agent, "first settled turn");
    const turn2Finishes: string[] = [];
    const now = Date.now();
    const userTurn2 = {
      id: "u2",
      type: "user" as const,
      createdAt: now,
      status: "done" as const,
      content: [
        {
          id: "u2-step",
          type: "user" as const,
          createdAt: now,
          status: "done" as const,
          content: [
            {
              type: "text" as const,
              text: "run long remote build",
              createdAt: now,
            },
          ],
        },
      ],
    };
    const stream2 = await agent.stream({
      streamId: "stream-2",
      turns: [...session.turns, userTurn2],
      model: testModel(),
      signal: { type: "turn" },
      onFinish: (status) => {
        turn2Finishes.push(status);
        return Promise.resolve();
      },
    });
    await readAll(stream2);

    const assistantTurns = session.turns.filter(
      (turn): turn is Extract<typeof turn, { type: "assistant" }> =>
        turn.type === "assistant"
    );
    let firstTurnText = "";
    for (const step of assistantTurns[0]?.content ?? []) {
      if (step.type === "assistant") {
        for (const part of step.content) {
          if (part.type === "text") {
            firstTurnText += part.text;
          }
        }
      }
    }
    const lastTurn = assistantTurns.at(-1);

    expect({
      firstTurnStatus: assistantTurns[0]?.status,
      firstTurnText,
      turn2Finishes,
      lastTurnStatus: lastTurn?.status,
      interruptReason:
        lastTurn?.status === "interrupted"
          ? lastTurn.interruptReason
          : undefined,
      modelCallsCount: gateway.streamCalls.length,
    }).toStrictEqual({
      firstTurnStatus: "done",
      firstTurnText: "Turn 1 settled safely.",
      turn2Finishes: ["interrupted"],
      lastTurnStatus: "interrupted",
      interruptReason: "worker_disconnected",
      modelCallsCount: 2,
    });
  });

  it("finishes the step cleanly when an approval-resumed remote tool disconnects past grace", async () => {
    const store = new SnapshottingStore();
    const gateway = scriptedGateway();
    gateway.script(
      stepResult({ text: "should never run after approval disconnect" })
    );

    const { agent, session } = makeAgent(store, { gateway });
    agent.registerTool(
      "remote-bash",
      tool({
        description: "Run remote command",
        inputSchema: z.object({ cmd: z.string() }),
        execute: (): Promise<string> =>
          Promise.reject(
            new SandboxExecDisconnectedError({
              execId: "exec-approved-99",
              graceMs: 45_000,
              receivedBytes: 64,
            })
          ),
      })
    );

    const now = Date.now();
    const approvedTurn = {
      id: "turn-approved-1",
      type: "assistant" as const,
      createdAt: now,
      status: "done" as const,
      content: [
        {
          id: "step-approved-ask",
          type: "assistant" as const,
          createdAt: now,
          status: "done" as const,
          request: {
            model: testModel().modelId,
            approvalPolicy: "edit" as const,
            prompt: { sha256: "", bytes: 0 },
            sections: [],
            tools: { sha256: "", bytes: 0 },
          },
          content: [
            {
              type: "dynamic-tool" as const,
              toolCallId: "call-approved-1",
              toolName: "remote-bash",
              state: "approval-responded" as const,
              input: { cmd: "sleep 60" },
              rawInput: '{"cmd":"sleep 60"}',
              approval: {
                id: "appr-1",
                createdAt: now,
                approved: true,
                approvedAt: now + 1,
              },
            },
          ],
        },
      ],
    };

    const finishes: string[] = [];
    const stream = await agent.stream({
      streamId: "stream-approval-disc",
      turns: [
        {
          id: "u-appr",
          type: "user",
          createdAt: now,
          status: "done",
          content: [
            {
              id: "u-appr-step",
              type: "user",
              createdAt: now,
              status: "done",
              content: [
                { type: "text", text: "approve and run", createdAt: now },
              ],
            },
          ],
        },
        approvedTurn,
      ],
      model: testModel(),
      signal: { type: "turn" },
      onFinish: (status) => {
        finishes.push(status);
        return Promise.resolve();
      },
    });
    await readAll(stream);

    const lastTurn = session.turns.findLast(
      (turn): turn is Extract<typeof turn, { type: "assistant" }> =>
        turn.type === "assistant"
    );
    const streamingSteps = (lastTurn?.content ?? []).filter(
      (step) => step.status === "streaming"
    );

    expect({
      finishes,
      lastTurnStatus: lastTurn?.status,
      interruptReason:
        lastTurn?.status === "interrupted"
          ? lastTurn.interruptReason
          : undefined,
      streamingStepCount: streamingSteps.length,
      modelCallsCount: gateway.streamCalls.length,
    }).toStrictEqual({
      finishes: ["interrupted"],
      lastTurnStatus: "interrupted",
      interruptReason: "worker_disconnected",
      streamingStepCount: 0,
      modelCallsCount: 0,
    });
  });
});
