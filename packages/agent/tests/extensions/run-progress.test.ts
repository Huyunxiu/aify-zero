import {
  parseRunProgressSnapshot,
  RUN_PROGRESS_PLUGIN_ID,
  RUN_PROGRESS_SIGNAL_KIND,
} from "@workspace/agent-client";
import type {
  AgentTurn,
  JSONValue,
  RunProgressSnapshot,
} from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import { describe, expect, test, vi } from "vitest";

import { createSessionAgent } from "../../src/agent-factory.js";
import { AgentSession } from "../../src/agent-session.js";
import { RunProgressExtension } from "../../src/extensions/builtin/run-progress.js";
import { Capabilities } from "../../src/extensions/capabilities.js";
import type {
  ExtensionSignalBroadcaster,
  ExtensionSignalOptions,
} from "../../src/extensions/capabilities.js";
import { TaskTracker, noLease } from "../../src/extensions/lifecycle.js";
import { ExtensionManager } from "../../src/extensions/manager.js";
import { HooksManager } from "../../src/hooks-manager.js";
import type {
  GeneratedText,
  GenerateTextRequest,
  ModelGateway,
} from "../../src/kernel/model-gateway.js";
import { ZERO_USAGE } from "../../src/kernel/usage.js";
import type { AgentStore } from "../../src/storage/index.js";
import type { AgentToolSet } from "../../src/types.js";
import { asTurns, userTurn } from "../compaction/fixtures.js";
import { testSandbox } from "../helpers/sandbox.js";
import { scriptedGateway } from "../helpers/scripted-gateway.js";

const LIGHT_MODEL: ModelRef = { providerId: "openai", modelId: "gpt-4.1-mini" };
const MAIN_MODEL: ModelRef = { providerId: "openai", modelId: "gpt-5" };

type CapturedSignal = {
  readonly pluginId: string;
  readonly kind: string;
  readonly payload: JSONValue;
  readonly options?: ExtensionSignalOptions;
  readonly parsed: RunProgressSnapshot | undefined;
};

const generatedObject = (output: unknown): GeneratedText<unknown> => ({
  text: JSON.stringify(output),
  output,
  usage: ZERO_USAGE,
  finishReason: "stop",
});

const stepEnd = (
  stepNumber: number,
  stepType: "assistant" | "extension" | "compaction" = "assistant",
  status: "done" | "error" | "aborted" = "done"
) => ({
  sessionId: "s1",
  turnId: "t1",
  stepId: `step-${stepNumber}`,
  stepType,
  model: MAIN_MODEL,
  status,
});

const toolEnd = (
  toolName: string,
  input: unknown,
  outcome: "result" | "error" | "denied" = "result",
  output: unknown = "HUGE_RAW_TOOL_OUTPUT_SECRET_DO_NOT_LEAK"
) => ({
  sessionId: "s1",
  turnId: "t1",
  stepId: "step-1",
  toolCallId: `call-${Math.random().toString(36).slice(2, 8)}`,
  toolName,
  input,
  messages: [],
  outcome,
  output,
  durationMs: 12,
});

const installHarness = async (options?: {
  model?: ModelRef;
  gateway?: ModelGateway;
  turns?: () => readonly AgentTurn<AgentToolSet>[];
  hasSubscribers?: () => boolean;
  abortController?: AbortController;
  now?: () => number;
  tasks?: TaskTracker;
  useTasks?: boolean;
  modelTimeoutMs?: number;
  sessionKind?: "main" | "automation" | "side";
}) => {
  const hooks = new HooksManager();
  const signals: CapturedSignal[] = [];
  const abortController = options?.abortController ?? new AbortController();
  const tasks = options?.tasks ?? new TaskTracker();
  const turns =
    options?.turns ??
    (() => asTurns(userTurn("u1", "Fix the failing build and run tests")));

  const capabilities = new Map<string, unknown>([
    [
      Capabilities.transcript.id,
      {
        turns,
      },
    ],
    [Capabilities.model.id, options?.gateway ?? scriptedGateway({})],
    [Capabilities.hooks.id, hooks],
    [Capabilities.abortSignal.id, () => abortController.signal],
    ...(options?.useTasks === false
      ? []
      : [[Capabilities.tasks.id, tasks.bindLease(noLease)] as const]),
    [
      Capabilities.signals.id,
      {
        broadcast: (
          pluginId: string,
          kind: string,
          payload: JSONValue,
          signalOptions?: ExtensionSignalOptions
        ) => {
          signals.push({
            pluginId,
            kind,
            payload,
            ...(signalOptions === undefined ? {} : { options: signalOptions }),
            parsed: parseRunProgressSnapshot(payload),
          });
        },
        hasSubscribers: options?.hasSubscribers ?? (() => true),
      },
    ],
  ]);

  const manager = new ExtensionManager({
    agent: {
      name: "main",
      sessionId: "s1",
      projectDirs: ["/tmp/aify-progress-test"],
      sessionDir: "/tmp/aify-progress-test",
    },
    environment: {
      sessionId: "s1",
      projectDirs: ["/tmp/aify-progress-test"],
      primaryProjectDir: "/tmp/aify-progress-test",
      sessionDir: "/tmp/aify-progress-test",
      ...(options?.sessionKind === undefined
        ? {}
        : { sessionKind: options.sessionKind }),
      sandbox: testSandbox(
        "/tmp/aify-progress-test",
        "/tmp/aify-progress-test"
      ),
    },
    capabilities,
    tools: {},
    registerTool: () => {},
    unregisterTool: () => {},
    hooks,
  });

  const extension = new RunProgressExtension({
    ...(options?.model === undefined ? {} : { model: options.model }),
    ...(options?.now === undefined ? {} : { now: options.now }),
    ...(options?.modelTimeoutMs === undefined
      ? {}
      : { modelTimeoutMs: options.modelTimeoutMs }),
  });
  await manager.add(extension);

  return {
    hooks,
    signals,
    tasks,
    manager,
    abortController,
    emitTurnCreated: (turnId = "t1") =>
      hooks.emit(
        "turn_created",
        { sessionId: "s1", turnId, model: MAIN_MODEL },
        {}
      ),
    emitStepEnd: (
      n: number,
      stepType: "assistant" | "extension" | "compaction" = "assistant",
      status: "done" | "error" | "aborted" = "done"
    ) => hooks.emit("step_end", stepEnd(n, stepType, status), {}),
    emitToolEnd: (
      toolName: string,
      input: unknown,
      outcome: "result" | "error" | "denied" = "result",
      output?: unknown
    ) =>
      hooks.emit(
        "post_tool_call",
        toolEnd(toolName, input, outcome, output),
        {}
      ),
    emitTurnEnd: (status: "done" | "error" | "canceled" = "done") =>
      hooks.emit("turn_end", { sessionId: "s1", status }, {}),
  };
};

describe(RunProgressExtension, () => {
  test("skips short runs (< 4 assistant steps) with zero model calls and zero signals", async () => {
    const generateText = vi.fn<ModelGateway["generateText"]>();
    const h = await installHarness({
      model: LIGHT_MODEL,
      gateway: scriptedGateway({ generateText }),
    });

    await h.emitTurnCreated();
    await h.emitToolEnd("read-file", { path: "src/index.ts" });
    await h.emitStepEnd(1);
    await h.emitStepEnd(2, "extension");
    await h.emitStepEnd(3, "compaction");
    await h.emitStepEnd(4, "assistant", "error");
    await h.emitStepEnd(5, "assistant", "aborted");
    await h.emitStepEnd(2);
    await h.emitStepEnd(3);
    await h.emitTurnEnd("done");
    await h.tasks.whenIdle();

    expect(generateText).not.toHaveBeenCalled();
    expect(h.signals).toStrictEqual([]);
  });

  test("classifies all 7 tool categories accurately, keeps repeated actions at tail, collapses test runs, and handles failures", async () => {
    const h = await installHarness();
    await h.emitTurnCreated();
    await h.emitToolEnd("create-subagent", { description: "Audit tests" });
    await h.emitToolEnd("list-agents", {});
    await h.emitToolEnd("web-search", { query: "vitest timers" });
    await h.emitToolEnd("bash", { command: "pnpm build" });
    await h.emitToolEnd("bash", { command: "vp test run a.test.ts" });
    await h.emitToolEnd("bash", { command: "vp test run b.test.ts" });
    await h.emitToolEnd("custom-mcp-tool", {}, "denied");
    await h.emitToolEnd("create-subagent", { description: "Audit tests" });
    for (let step = 1; step <= 4; step += 1) {
      await h.emitStepEnd(step);
    }

    const active = h.signals[0]!.parsed!;
    expect({
      categories: active.items.map((item) => item.rule?.category),
      lastItem: {
        category: active.items.at(-1)?.rule?.category,
        status: active.items.at(-1)?.status,
      },
      summaryCategory: active.summaryRule?.category,
      deniedStatus: active.items.find((item) => item.rule?.category === "tool")
        ?.status,
    }).toStrictEqual({
      categories: ["subagent", "web", "command", "test", "tool", "subagent"],
      lastItem: { category: "subagent", status: "in_progress" },
      summaryCategory: "subagent",
      deniedStatus: "failed",
    });

    await h.emitTurnEnd("error");
    const settledError = h.signals[1]!.parsed!;
    expect({
      phase: settledError.phase,
      lastStatus: settledError.items.at(-1)?.status,
      deniedStillFailed: settledError.items.find(
        (item) => item.rule?.category === "tool"
      )?.status,
    }).toStrictEqual({
      phase: "settled",
      lastStatus: "failed",
      deniedStillFailed: "failed",
    });
  });

  test("falls back cleanly with zero skeletons and settles canceled runs without marking active items done", async () => {
    const h = await installHarness();
    await h.emitTurnCreated();
    for (let step = 1; step <= 4; step += 1) {
      await h.emitStepEnd(step);
    }

    expect({
      summary: h.signals[0]?.parsed?.summary,
      status: h.signals[0]?.parsed?.items[0]?.status,
    }).toStrictEqual({
      summary: "Running tool",
      status: "in_progress",
    });

    await h.emitTurnEnd("canceled");
    expect({
      phase: h.signals[1]?.parsed?.phase,
      status: h.signals[1]?.parsed?.items[0]?.status,
      completed: h.signals[1]?.parsed?.completed,
    }).toStrictEqual({
      phase: "settled",
      status: "pending",
      completed: 0,
    });
  });

  test("falls back to live skeletons on timeout and ignores abort rejections after turn_end", async () => {
    const timeoutGateway = scriptedGateway({
      generateText: (_ref, req) =>
        new Promise((_resolve, reject) => {
          req.abortSignal?.addEventListener("abort", () => {
            reject(new Error("timed out"));
          });
        }),
    });
    const hTimeout = await installHarness({
      model: LIGHT_MODEL,
      gateway: timeoutGateway,
      modelTimeoutMs: 25,
    });

    await hTimeout.emitTurnCreated();
    await hTimeout.emitToolEnd("read-file", { path: "src/a.ts" });
    for (let step = 1; step <= 4; step += 1) {
      await hTimeout.emitStepEnd(step);
    }
    await hTimeout.emitToolEnd("edit-file", { path: "src/live.ts" });
    await hTimeout.tasks.whenIdle();

    expect({
      count: hTimeout.signals.length,
      source: hTimeout.signals[0]?.parsed?.source,
      summaryTarget: hTimeout.signals[0]?.parsed?.summaryRule?.target,
    }).toStrictEqual({
      count: 1,
      source: "rules",
      summaryTarget: "src/live.ts",
    });

    const abortRejectGateway = scriptedGateway({
      generateText: (_ref, req) =>
        new Promise((_resolve, reject) => {
          req.abortSignal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    });
    let clock = 50_000;
    const hAbort = await installHarness({
      model: LIGHT_MODEL,
      gateway: abortRejectGateway,
      now: () => clock,
    });

    await hAbort.emitTurnCreated();
    for (let step = 1; step <= 4; step += 1) {
      await hAbort.emitStepEnd(step);
    }
    clock += 20_000;
    for (let step = 5; step <= 8; step += 1) {
      await hAbort.emitStepEnd(step);
    }
    await hAbort.emitTurnEnd("done");
    await hAbort.tasks.whenIdle();
    expect(hAbort.signals).toStrictEqual([]);
  });

  test("blocks concurrent model calls while a sidecar request is in flight", async () => {
    let calls = 0;
    const pending: ((value: GeneratedText<unknown>) => void)[] = [];
    let clock = 100_000;
    const gateway = scriptedGateway({
      generateText: () => {
        calls += 1;
        return new Promise((resolve) => {
          pending.push(resolve);
        });
      },
    });
    const h = await installHarness({
      model: LIGHT_MODEL,
      gateway,
      now: () => clock,
    });
    await h.emitTurnCreated();
    for (let step = 1; step <= 4; step += 1) {
      await h.emitStepEnd(step);
    }
    await vi.waitFor(() => expect(pending).toHaveLength(1));

    clock += 15_000;
    await h.emitToolEnd("edit-file", { path: "src/next.ts" });
    await h.emitStepEnd(5);
    expect({ calls, pending: pending.length }).toStrictEqual({
      calls: 1,
      pending: 1,
    });

    const resolveFirst = pending.shift();
    resolveFirst?.(
      generatedObject({
        summary: "First snapshot",
        items: [{ id: "1", label: "First", status: "in_progress" }],
      })
    );
    await h.tasks.whenIdle();
    await h.emitStepEnd(6);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect({
      calls,
      source: h.signals.at(-1)?.parsed?.source,
    }).toStrictEqual({
      calls: 2,
      source: "model",
    });

    const resolveSecond = pending.shift();
    resolveSecond?.(
      generatedObject({
        summary: "Second snapshot",
        items: [{ id: "1", label: "Second", status: "in_progress" }],
      })
    );
    await h.tasks.whenIdle();
    expect(h.signals).toHaveLength(2);
  });

  test("handles missing tasks capability, dispose abort, automation goals, and agent-factory model wiring", async () => {
    let capturedAbort: AbortSignal | undefined;
    let capturedPrompt = "";
    const gateway = scriptedGateway({
      generateText: (_ref, req) => {
        capturedAbort = req.abortSignal;
        capturedPrompt = req.prompt ?? "";
        return new Promise((_resolve, reject) => {
          req.abortSignal?.addEventListener("abort", () => {
            reject(new Error("disposed"));
          });
        });
      },
    });
    const automationTurn = userTurn("u-auto", "Nightly dependency audit");
    const h = await installHarness({
      model: LIGHT_MODEL,
      gateway,
      useTasks: false,
      sessionKind: "automation",
      turns: () =>
        asTurns({
          ...automationTurn,
          content: automationTurn.content.map((step) => ({
            ...step,
            source: "timer" as const,
          })),
        }),
    });

    await h.emitTurnCreated();
    for (let step = 1; step <= 4; step += 1) {
      await h.emitStepEnd(step);
    }
    await h.manager.dispose(RUN_PROGRESS_PLUGIN_ID);

    expect({
      aborted: capturedAbort?.aborted,
      hasAutomationGoal: capturedPrompt.includes("Nightly dependency audit"),
    }).toStrictEqual({
      aborted: true,
      hasAutomationGoal: true,
    });

    const resolveModel = vi.fn<(ref: ModelRef) => undefined>(() => undefined);
    const broadcastProgress = vi.fn<ExtensionSignalBroadcaster["broadcast"]>();
    const configuredAgent = await createSessionAgent({
      sessionId: "s-model-mount",
      projectDirs: ["/tmp/aify-p"],
      sessionDir: "/tmp/aify-p",
      store: {} as unknown as AgentStore,
      session: new AgentSession({ turns: [] }),
      model: { ref: MAIN_MODEL },
      runProgressModel: LIGHT_MODEL,
      resolveModel,
      signals: {
        broadcast: broadcastProgress,
        hasSubscribers: () => true,
      },
      sandbox: testSandbox("/tmp/aify-p", "/tmp/aify-p"),
      enabledToolGroups: {
        files: false,
        shell: false,
        web: false,
        jobs: false,
        timers: false,
        subagent: false,
        bots: false,
        automations: false,
      },
    });
    for (let step = 1; step <= 4; step += 1) {
      await configuredAgent.hooks.emit(
        "step_end",
        { ...stepEnd(step), sessionId: "s-model-mount" },
        {}
      );
    }
    await vi.waitFor(() => {
      expect(resolveModel).toHaveBeenCalledWith(LIGHT_MODEL);
      expect(broadcastProgress).toHaveBeenCalledWith(
        RUN_PROGRESS_PLUGIN_ID,
        RUN_PROGRESS_SIGNAL_KIND,
        expect.objectContaining({ source: "rules" }),
        { retainForRun: true }
      );
    });
    await expect(
      configuredAgent.extensions.dispose(RUN_PROGRESS_PLUGIN_ID)
    ).resolves.toBeTruthy();
    await configuredAgent.dispose();
  });

  test("falls back to 0-token local rule extraction when no lightweight model is configured", async () => {
    const generateText = vi.fn<ModelGateway["generateText"]>();
    let clock = 10_000;
    const h = await installHarness({
      gateway: scriptedGateway({ generateText }),
      now: () => clock,
    });

    await h.emitTurnCreated();
    await h.emitToolEnd("read-file", { path: "packages/agent/src/runner.ts" });
    await h.emitStepEnd(1);
    await h.emitToolEnd("edit-file", { path: "packages/agent/src/runner.ts" });
    await h.emitStepEnd(2);
    await h.emitToolEnd("bash", { command: "vp test run runner.test.ts" });
    await h.emitStepEnd(3);
    clock += 1000;
    await h.emitStepEnd(4);

    expect(generateText).not.toHaveBeenCalled();
    const active = h.signals[0]!;
    expect({
      count: h.signals.length,
      pluginId: active.pluginId,
      kind: active.kind,
      options: active.options,
      phase: active.parsed?.phase,
      source: active.parsed?.source,
      categories: active.parsed?.items.map((item) => item.rule?.category),
      summaryCategory: active.parsed?.summaryRule?.category,
    }).toStrictEqual({
      count: 1,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      options: { retainForRun: true },
      phase: "active",
      source: "rules",
      categories: ["explore", "edit", "test"],
      summaryCategory: "test",
    });

    await h.emitTurnEnd("done");
    const settled = h.signals[1]!.parsed;
    expect(h.signals[1]?.options).toBeUndefined();
    expect({
      count: h.signals.length,
      phase: settled?.phase,
      allDone: settled?.items.every((item) => item.status === "done"),
      completedEqualsTotal: settled?.completed === settled?.total,
    }).toStrictEqual({
      count: 2,
      phase: "settled",
      allDone: true,
      completedEqualsTotal: true,
    });
  });

  test("feeds only compact skeleton input (no raw tool outputs or full transcript) to the lightweight model", async () => {
    const requests: { ref: ModelRef; request: GenerateTextRequest }[] = [];
    const gateway = scriptedGateway({
      generateText: (ref, request) => {
        requests.push({ ref, request });
        return Promise.resolve(
          generatedObject({
            summary: "Running unit tests",
            items: [
              { id: "1", label: "Inspect runner", status: "done" },
              { id: "2", label: "Running unit tests", status: "in_progress" },
            ],
          })
        );
      },
    });
    const h = await installHarness({
      model: LIGHT_MODEL,
      gateway,
      turns: () =>
        asTurns(
          userTurn("u0", "OLD_UNRELATED_TRANSCRIPT_SECRET"),
          userTurn("u1", "Fix the runner race condition")
        ),
    });

    await h.emitTurnCreated();
    await h.emitToolEnd(
      "read-file",
      { path: "packages/agent/src/runner.ts", content: "RAW_FILE_BODY_SECRET" },
      "result",
      "RAW_TOOL_OUTPUT_SECRET_12345"
    );
    await h.emitStepEnd(1);
    await h.emitStepEnd(2);
    await h.emitStepEnd(3);
    await h.emitStepEnd(4);
    await h.tasks.whenIdle();

    const prompt = requests[0]?.request.prompt ?? "";
    expect({
      requestCount: requests.length,
      ref: requests[0]?.ref,
      hasGoal: prompt.includes("Fix the runner race condition"),
      hasTool: prompt.includes("read-file"),
      hasTarget: prompt.includes("src/runner.ts"),
      leakedOutput: prompt.includes("RAW_TOOL_OUTPUT_SECRET_12345"),
      leakedBody: prompt.includes("RAW_FILE_BODY_SECRET"),
      leakedOldTurn: prompt.includes("OLD_UNRELATED_TRANSCRIPT_SECRET"),
    }).toStrictEqual({
      requestCount: 1,
      ref: LIGHT_MODEL,
      hasGoal: true,
      hasTool: true,
      hasTarget: true,
      leakedOutput: false,
      leakedBody: false,
      leakedOldTurn: false,
    });
    expect(requests[0]?.request.maxOutputTokens).toBeGreaterThanOrEqual(2048);

    expect({
      signalCount: h.signals.length,
      source: h.signals[0]?.parsed?.source,
      summary: h.signals[0]?.parsed?.summary,
    }).toStrictEqual({
      signalCount: 1,
      source: "model",
      summary: "Running unit tests",
    });
  });

  test("applies adaptive backoff (4/8/20 steps, 15s/30s/60s time fallback, 10s model cooldown) and 0-token rules when unsubscribed", async () => {
    let subscribed = true;
    let clock = 100_000;
    const generateText = vi.fn<() => Promise<GeneratedText<unknown>>>(() =>
      Promise.resolve(
        generatedObject({
          summary: "Working",
          items: [{ id: "1", label: "Working", status: "in_progress" }],
        })
      )
    );
    const h = await installHarness({
      model: LIGHT_MODEL,
      gateway: scriptedGateway({ generateText }),
      hasSubscribers: () => subscribed,
      now: () => clock,
    });

    await h.emitTurnCreated();
    for (let step = 1; step <= 4; step += 1) {
      await h.emitToolEnd("read-file", { path: `src/f${step}.ts` });
      await h.emitStepEnd(step);
    }
    await h.tasks.whenIdle();

    clock += 2000;
    for (let step = 5; step <= 8; step += 1) {
      await h.emitToolEnd("read-file", { path: `src/f${step}.ts` });
      await h.emitStepEnd(step);
    }
    await h.tasks.whenIdle();
    const afterCooldown = {
      modelCalls: generateText.mock.calls.length,
      source: h.signals.at(-1)?.parsed?.source,
    };

    clock += 16_000;
    await h.emitToolEnd("bash", { command: "vp test" });
    await h.emitStepEnd(9);
    await h.tasks.whenIdle();
    const afterTimeFallback = generateText.mock.calls.length;

    subscribed = false;
    clock += 20_000;
    for (let step = 10; step <= 13; step += 1) {
      await h.emitToolEnd("edit-file", { path: `src/e${step}.ts` });
      await h.emitStepEnd(step);
    }
    await h.tasks.whenIdle();
    const afterUnsubscribed = {
      modelCalls: generateText.mock.calls.length,
      source: h.signals.at(-1)?.parsed?.source,
      options: h.signals.at(-1)?.options,
    };

    expect({
      afterCooldown,
      afterTimeFallback,
      afterUnsubscribed,
    }).toStrictEqual({
      afterCooldown: { modelCalls: 1, source: "rules" },
      afterTimeFallback: 2,
      afterUnsubscribed: {
        modelCalls: 2,
        source: "rules",
        options: { retainForRun: true },
      },
    });

    subscribed = true;
    for (let step = 14; step <= 25; step += 1) {
      clock += 1000;
      await h.emitStepEnd(step);
    }
    await h.tasks.whenIdle();
    const signalsAt25 = h.signals.length;
    const callsAt25 = generateText.mock.calls.length;

    for (let step = 26; step <= 32; step += 1) {
      clock += 1000;
      await h.emitStepEnd(step);
    }
    await h.tasks.whenIdle();
    const midSilentDelta = h.signals.length - signalsAt25;

    clock += 5000;
    await h.emitStepEnd(33);
    await h.tasks.whenIdle();
    const midTriggerDelta = {
      signals: h.signals.length - signalsAt25,
      modelCalls: generateText.mock.calls.length - callsAt25,
    };

    for (let step = 34; step <= 57; step += 1) {
      clock += 1000;
      await h.emitStepEnd(step);
    }
    await h.tasks.whenIdle();
    const signalsAt57 = h.signals.length;

    for (let step = 58; step <= 76; step += 1) {
      clock += 1000;
      await h.emitStepEnd(step);
    }
    await h.tasks.whenIdle();
    const ultraSilentDelta = h.signals.length - signalsAt57;

    clock += 1000;
    await h.emitStepEnd(77);
    await h.tasks.whenIdle();
    const ultraTriggerDelta = h.signals.length - signalsAt57;

    expect({
      midSilentDelta,
      midTriggerDelta,
      ultraSilentDelta,
      ultraTriggerDelta,
    }).toStrictEqual({
      midSilentDelta: 0,
      midTriggerDelta: { signals: 1, modelCalls: 1 },
      ultraSilentDelta: 0,
      ultraTriggerDelta: 1,
    });
  });

  test("uses the 30-second and 60-second adaptive windows at their exact thresholds", async () => {
    const clock30 = { value: 100_000 };
    const h30 = await installHarness({ now: () => clock30.value });
    await h30.emitTurnCreated();
    for (let step = 1; step <= 20; step += 1) {
      await h30.emitStepEnd(step);
    }
    const before30 = h30.signals.length;
    clock30.value += 29_999;
    await h30.emitStepEnd(21);
    const below30 = h30.signals.length;
    clock30.value += 1;
    await h30.emitStepEnd(22);
    const at30 = h30.signals.length;

    const clock60 = { value: 100_000 };
    const h60 = await installHarness({ now: () => clock60.value });
    await h60.emitTurnCreated();
    for (let step = 1; step <= 60; step += 1) {
      await h60.emitStepEnd(step);
    }
    const before60 = h60.signals.length;
    clock60.value += 59_999;
    await h60.emitStepEnd(61);
    const below60 = h60.signals.length;
    clock60.value += 1;
    await h60.emitStepEnd(62);
    const at60 = h60.signals.length;

    expect({
      below30: below30 - before30,
      at30: at30 - before30,
      below60: below60 - before60,
      at60: at60 - before60,
    }).toStrictEqual({
      below30: 0,
      at30: 1,
      below60: 0,
      at60: 1,
    });
  });

  test("falls back to 0-token rules on sidecar model failure and guards stale responses after turn_end", async () => {
    const failingGateway = scriptedGateway({
      generateText: () => Promise.reject(new Error("provider overloaded")),
    });
    const hFail = await installHarness({
      model: LIGHT_MODEL,
      gateway: failingGateway,
    });

    await hFail.emitTurnCreated();
    await hFail.emitToolEnd("read-file", { path: "src/a.ts" });
    for (let step = 1; step <= 4; step += 1) {
      await hFail.emitStepEnd(step);
    }
    await hFail.tasks.whenIdle();

    expect(hFail.signals).toHaveLength(1);
    expect(hFail.signals[0]!.parsed?.source).toBe("rules");

    let resolveLate!: (value: GeneratedText<unknown>) => void;
    let capturedAbort: AbortSignal | undefined;
    const slowGateway = scriptedGateway({
      generateText: (_ref, req) => {
        capturedAbort = req.abortSignal;
        return new Promise((resolve) => {
          resolveLate = resolve;
        });
      },
    });
    const hSlow = await installHarness({
      model: LIGHT_MODEL,
      gateway: slowGateway,
    });

    await hSlow.emitTurnCreated();
    await hSlow.emitToolEnd("edit-file", { path: "src/b.ts" });
    for (let step = 1; step <= 4; step += 1) {
      await hSlow.emitStepEnd(step);
    }
    await hSlow.emitTurnEnd("done");
    expect(capturedAbort?.aborted).toBeTruthy();

    resolveLate(
      generatedObject({
        summary: "Late stale update",
        items: [{ id: "1", label: "Late", status: "in_progress" }],
      })
    );
    await hSlow.tasks.whenIdle();

    expect(
      hSlow.signals.some(
        (entry) => entry.parsed?.summary === "Late stale update"
      )
    ).toBeFalsy();
  });

  test("falls back to 0-token rules when the sidecar returns blank or whitespace-only output", async () => {
    const run = async (result: GeneratedText<unknown>, target: string) => {
      const h = await installHarness({
        model: LIGHT_MODEL,
        gateway: scriptedGateway({
          generateText: () => Promise.resolve(result),
        }),
      });
      await h.emitTurnCreated();
      await h.emitToolEnd("read-file", { path: target });
      for (let step = 1; step <= 4; step += 1) {
        await h.emitStepEnd(step);
      }
      await h.tasks.whenIdle();
      return {
        count: h.signals.length,
        source: h.signals[0]?.parsed?.source,
        summary: h.signals[0]?.parsed?.summary,
        options: h.signals[0]?.options,
      };
    };
    const blank = await run(
      {
        text: "",
        usage: ZERO_USAGE,
        finishReason: "stop",
      },
      "src/blank.ts"
    );
    const whitespace = await run(
      generatedObject({
        summary: "   ",
        items: [{ id: "1", label: "Working", status: "in_progress" }],
      }),
      "src/whitespace.ts"
    );

    expect({ blank, whitespace }).toStrictEqual({
      blank: {
        count: 1,
        source: "rules",
        summary: "Inspecting src/blank.ts",
        options: { retainForRun: true },
      },
      whitespace: {
        count: 1,
        source: "rules",
        summary: "Inspecting src/whitespace.ts",
        options: { retainForRun: true },
      },
    });
  });

  test("preserves accumulated progress and refreshes userGoal across mid-run steering turn_created", async () => {
    const prompts: string[] = [];
    let clock = 100_000;
    const gateway = scriptedGateway({
      generateText: (_ref, request) => {
        prompts.push(request.prompt ?? "");
        return Promise.resolve(
          generatedObject({
            summary: "Working",
            items: [{ id: "1", label: "Working", status: "in_progress" }],
          })
        );
      },
    });
    let turns = asTurns(userTurn("u1", "Build feature"));
    const h = await installHarness({
      model: LIGHT_MODEL,
      gateway,
      turns: () => turns,
      now: () => clock,
    });

    await h.emitTurnCreated("t1");
    await h.emitToolEnd("read-file", { path: "src/a.ts" });
    for (let step = 1; step <= 4; step += 1) {
      await h.emitStepEnd(step);
    }
    await h.tasks.whenIdle();

    turns = asTurns(
      userTurn("u1", "Build feature"),
      userTurn("u2", "Also update docs")
    );
    await h.emitTurnCreated("t2");
    await h.emitToolEnd("edit-file", { path: "docs/guide.md" });
    clock += 15_000;
    await h.emitStepEnd(5);
    await h.tasks.whenIdle();

    expect({
      modelCalls: prompts.length,
      firstHadInitialGoal: prompts[0]?.includes("Build feature"),
      firstHadSteeringGoal: prompts[0]?.includes("Also update docs"),
      secondHadSteeringGoal: prompts[1]?.includes("Also update docs"),
      secondHadInitialGoal: prompts[1]?.includes("Build feature"),
      signalCount: h.signals.length,
      latestSummary: h.signals.at(-1)?.parsed?.summary,
    }).toStrictEqual({
      modelCalls: 2,
      firstHadInitialGoal: true,
      firstHadSteeringGoal: false,
      secondHadSteeringGoal: true,
      secondHadInitialGoal: false,
      signalCount: 2,
      latestSummary: "Working",
    });
  });

  test("mounts on main turns without modifying System Prompt and skips subagents/compaction/dreaming", async () => {
    const store = {} as unknown as AgentStore;
    const sandbox = testSandbox("/tmp/aify-p", "/tmp/aify-p");
    const common = {
      sessionId: "s-mount",
      projectDirs: ["/tmp/aify-p"],
      sessionDir: "/tmp/aify-p",
      store,
      session: new AgentSession({ turns: [] }),
      model: { ref: MAIN_MODEL },
      resolveModel: () => undefined,
      sandbox,
      enabledToolGroups: {
        files: false,
        shell: false,
        web: false,
        jobs: false,
        timers: false,
        subagent: false,
        bots: false,
        automations: false,
      },
    };

    const mainAgent = await createSessionAgent(common);
    const renderedWithProgress = mainAgent.extensions.renderInstructions(
      mainAgent.instructions
    );
    const disposedMain = await mainAgent.extensions.dispose(
      RUN_PROGRESS_PLUGIN_ID
    );
    const renderedWithoutProgress = mainAgent.extensions.renderInstructions(
      mainAgent.instructions
    );
    expect({
      disposedMain,
      promptUnchanged: renderedWithProgress === renderedWithoutProgress,
      hasProgressSection: mainAgent.context.instructionsSections.some(
        (section) => section.id.includes("progress")
      ),
      hasChecklistTool: Object.keys(mainAgent.tools).includes(
        "update-checklist"
      ),
    }).toStrictEqual({
      disposedMain: true,
      promptUnchanged: true,
      hasProgressSection: false,
      hasChecklistTool: false,
    });
    await mainAgent.dispose();

    const subagent = await createSessionAgent({
      ...common,
      role: "subagent",
      sessionKind: "subagent",
    });
    const compactionAgent = await createSessionAgent({
      ...common,
      purpose: "compaction",
    });
    const dreamingAgent = await createSessionAgent({
      ...common,
      purpose: "memory-dreaming",
    });

    expect({
      subagent: await subagent.extensions.dispose(RUN_PROGRESS_PLUGIN_ID),
      compaction: await compactionAgent.extensions.dispose(
        RUN_PROGRESS_PLUGIN_ID
      ),
      dreaming: await dreamingAgent.extensions.dispose(RUN_PROGRESS_PLUGIN_ID),
    }).toStrictEqual({
      subagent: false,
      compaction: false,
      dreaming: false,
    });

    await subagent.dispose();
    await compactionAgent.dispose();
    await dreamingAgent.dispose();
  });
});
