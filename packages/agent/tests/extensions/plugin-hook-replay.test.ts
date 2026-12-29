import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AgentTurnAssembler,
  TIMER_STEP_SOURCE,
  JOB_NOTICE_STEP_SOURCE,
} from "@workspace/agent-client";
import type {
  AgentStreamEvent,
  AgentTurn,
  AgentUserTurn,
  SessionEventRecord,
} from "@workspace/agent-client";
import { createFakeSandbox } from "@workspace/sandbox";
import { tool } from "ai";
import type { ToolSet } from "ai";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { Agent } from "../../src/agents.js";
import { createCompactionTurn } from "../../src/compaction/marker.js";
import { projectHistory } from "../../src/compaction/project.js";
import { PluginHookExtension } from "../../src/extensions/builtin/plugin-hook.js";
import type { PluginHookRuntimeEntry } from "../../src/extensions/builtin/plugin-hook.js";
import type { AgentStore } from "../../src/storage/index.js";
import { executeToolCalls } from "../../src/tools/execution.js";
import type { AgentToolSet } from "../../src/types.js";
import { convertToModelMessages } from "../../src/utils/convert-to-model-message.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";

const tempDirs: string[] = [];

async function makeTempSessionDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "aify-hook-replay-"));
  tempDirs.push(dir);
  return dir;
}

const makeCapEntry = (
  idx: number,
  event: PluginHookRuntimeEntry["event"],
  size: number
): PluginHookRuntimeEntry => ({
  canonicalId: `@acme/p${idx}`,
  pluginName: `p${idx}`,
  scope: "operator",
  hookKey: `hook:${event}:${idx}`,
  event,
  pluginRoot: "/p",
  pluginDataDir: "/d",
  handler: { command: "node", args: [String(size)] },
});

describe("cache-safe additional_context persistence and byte-identical replay", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("enforces 8 KB SessionStart, 4 KB per-hook, and 16 KB combined per-event caps without touching System Prompt", async () => {
    const sandbox = createFakeSandbox({
      execFile: (_file, args, options) => {
        const size = Number(args[0]);
        options.onData?.(
          "stdout",
          Buffer.from(JSON.stringify({ additional_context: "A".repeat(size) }))
        );
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const agent = new Agent({
      name: "main",
      sessionId: "sess-caps",
      approvalPolicy: "edit",
      instructions: "BASE_SYSTEM_PROMPT",
      context: new AgentContext({
        sessionId: "sess-caps",
        projectDirs: ["/workspace"],
        sessionDir: "/workspace",
        model: testModel(),
        sandbox,
      }),
      session: new AgentSession({ turns: [] }),
      store: {} as unknown as AgentStore,
      model: testModel(),
      resolveModel: testResolveModel,
    });

    await agent.extensions.add(
      new PluginHookExtension({
        entries: [
          makeCapEntry(1, "SessionStart", 12_000),
          makeCapEntry(2, "SessionStart", 12_000),
          makeCapEntry(3, "SessionStart", 12_000),
          makeCapEntry(1, "UserPromptSubmit", 6000),
        ],
      })
    );

    const startRes = await agent.hooks.emitAsyncHooks(
      "session_start",
      {
        sessionId: "sess-caps",
        sessionKind: "main",
        approvalPolicy: "edit",
        projectDir: "/workspace",
        isPostCompaction: false,
      },
      {}
    );
    const startContext = startRes[0]?.additionalContext ?? "";

    const singleHookAgent = new Agent({
      name: "main",
      sessionId: "sess-caps",
      approvalPolicy: "edit",
      instructions: "BASE_SYSTEM_PROMPT",
      context: new AgentContext({
        sessionId: "sess-caps",
        projectDirs: ["/workspace"],
        sessionDir: "/workspace",
        model: testModel(),
        sandbox,
      }),
      session: new AgentSession({ turns: [] }),
      store: {} as unknown as AgentStore,
      model: testModel(),
      resolveModel: testResolveModel,
    });
    await singleHookAgent.extensions.add(
      new PluginHookExtension({
        entries: [makeCapEntry(4, "SessionStart", 12_000)],
      })
    );
    const singleHookStart = await singleHookAgent.hooks.emitAsyncHooks(
      "session_start",
      {
        sessionId: "sess-caps",
        sessionKind: "main",
        approvalPolicy: "edit",
        projectDir: "/workspace",
        isPostCompaction: false,
      },
      {}
    );
    const singleHookContext = singleHookStart[0]?.additionalContext ?? "";
    expect({
      bytes: Buffer.byteLength(singleHookContext, "utf-8"),
      truncated: singleHookContext.includes("[...truncated]"),
    }).toStrictEqual({
      bytes: 8 * 1024,
      truncated: true,
    });

    const promptRes = await agent.hooks.emitAsyncHooks(
      "user_prompt",
      {
        sessionId: "sess-caps",
        sessionKind: "main",
        approvalPolicy: "edit",
        projectDir: "/workspace",
        turnId: "t1",
        userPrompt: "hello",
      },
      {}
    );
    const promptContext = promptRes[0]?.additionalContext ?? "";
    expect({
      instructions: agent.extensions.renderInstructions("BASE_SYSTEM_PROMPT"),
      startBytes: Buffer.byteLength(startContext, "utf-8"),
      startTruncated: startContext.includes("[...truncated]"),
      promptBytes: Buffer.byteLength(promptContext, "utf-8"),
      promptTruncated: promptContext.includes("[...truncated]"),
    }).toStrictEqual({
      instructions: "BASE_SYSTEM_PROMPT",
      startBytes: 16 * 1024,
      startTruncated: true,
      promptBytes: 4 * 1024,
      promptTruncated: true,
    });
  });

  test("projects SessionStart frozen context, UserPromptSubmit hidden modelContext, and Pre/PostToolUse modelContext byte-identically on replay", async () => {
    const userTurn: AgentUserTurn = {
      id: "turn-user-1",
      type: "user",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "step-user-1",
          type: "user",
          createdAt: 1,
          status: "done",
          content: [
            { type: "text", text: "Hello world", state: "done", createdAt: 1 },
          ],
          modelContext: "[plugin:@acme/ctx]\nhidden prompt note",
        },
      ],
    };

    expect(userTurn.content[0]?.content).toStrictEqual([
      { type: "text", text: "Hello world", state: "done", createdAt: 1 },
    ]);

    const projected = await projectHistory([userTurn], {
      sessionStartContext: "[plugin:@acme/mem]\nfrozen session memory",
    });

    expect(projected.messages).toStrictEqual([
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "[plugin:@acme/mem]\nfrozen session memory",
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Hello world" },
          { type: "text", text: "[plugin:@acme/ctx]\nhidden prompt note" },
        ],
      },
    ]);
    expect(projected.turnAnchors).toStrictEqual([
      { turnId: "turn-user-1", messageIndex: 1 },
    ]);

    const sandbox = createFakeSandbox({
      execFile: (_file, args, options) => {
        const [tag] = args;
        options.onData?.(
          "stdout",
          Buffer.from(
            JSON.stringify(
              tag === "pre"
                ? {
                    decision: "ask",
                    reason: "confirm",
                    additional_context: "pre-note",
                  }
                : { additional_context: "post-note" }
            )
          )
        );
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const echoTool = tool({
      description: "echo",
      inputSchema: z.object({ text: z.string() }),
      execute: ({ text }) => Promise.resolve(`echo:${text}`),
    });
    const tools: ToolSet = { echo: echoTool };

    const agent = new Agent({
      name: "main",
      sessionId: "sess-tool-replay",
      approvalPolicy: "edit",
      context: new AgentContext({
        sessionId: "sess-tool-replay",
        projectDirs: ["/workspace"],
        sessionDir: "/workspace",
        model: testModel(),
        sandbox,
      }),
      session: new AgentSession({ turns: [] }),
      store: {} as unknown as AgentStore,
      tools,
      model: testModel(),
      resolveModel: testResolveModel,
    });

    await agent.extensions.add(
      new PluginHookExtension({
        entries: [
          {
            canonicalId: "@acme/tool-ctx",
            pluginName: "tool-ctx",
            scope: "operator",
            hookKey: "hook:pre",
            event: "PreToolUse",
            pluginRoot: "/p",
            pluginDataDir: "/d",
            handler: { command: "node", args: ["pre"] },
          },
          {
            canonicalId: "@acme/tool-ctx",
            pluginName: "tool-ctx",
            scope: "operator",
            hookKey: "hook:post",
            event: "PostToolUse",
            pluginRoot: "/p",
            pluginDataDir: "/d",
            handler: { command: "node", args: ["post"] },
          },
        ],
      })
    );

    const assembler = new AgentTurnAssembler<AgentToolSet>({ turns: [] });
    const write = async (event: AgentStreamEvent<AgentToolSet>) => {
      await assembler.push(event);
    };

    await write({
      type: "turn.start",
      turnId: "turn-a",
      turnType: "assistant",
      createdAt: 1,
    });
    await write({
      type: "step.start",
      turnId: "turn-a",
      stepId: "step-a",
      stepType: "assistant",
      request: {
        model: testModel().modelId,
        approvalPolicy: "edit",
        prompt: { sha256: "", bytes: 0 },
        sections: [],
        tools: { sha256: "", bytes: 0 },
      },
      createdAt: 1,
    });
    await write({
      type: "tool.input-start",
      turnId: "turn-a",
      stepId: "step-a",
      id: "call-1",
      toolName: "echo",
      dynamic: true,
      createdAt: 1,
    });
    await write({
      type: "tool.call",
      turnId: "turn-a",
      stepId: "step-a",
      toolCallId: "call-1",
      toolName: "echo",
      input: { text: "ok" },
      createdAt: 1,
    } as AgentStreamEvent<AgentToolSet>);

    const held = await executeToolCalls({
      tools,
      toolCalls: [
        { toolCallId: "call-1", toolName: "echo", input: { text: "ok" } },
      ],
      sessionId: "sess-tool-replay",
      turnId: "turn-a",
      stepId: "step-a",
      messages: [],
      context: agent.context,
      hooks: agent.hooks,
      extensionApi: agent.extensionApi,
      approvalPolicy: "edit",
      decideToolApproval: () => ({ decision: "allow" }),
      write,
    });
    const heldPart = assembler.turns[0]?.content[0]?.content.find(
      (part) => part.type === "dynamic-tool"
    );
    expect({
      awaitingApproval: held.awaitingApproval,
      modelContext: heldPart?.modelContext,
    }).toStrictEqual({
      awaitingApproval: true,
      modelContext: "[plugin:@acme/tool-ctx]\npre-note",
    });

    const resumed = await executeToolCalls({
      tools,
      toolCalls: [
        { toolCallId: "call-1", toolName: "echo", input: { text: "ok" } },
      ],
      sessionId: "sess-tool-replay",
      turnId: "turn-a",
      stepId: "step-a",
      messages: [],
      context: agent.context,
      hooks: agent.hooks,
      extensionApi: agent.extensionApi,
      approvalPolicy: "edit",
      skipApproval: true,
      initialModelContextByCallId: new Map([
        ["call-1", heldPart!.modelContext!],
      ]),
      write,
    });

    await write({
      type: "step.finish",
      turnId: "turn-a",
      stepId: "step-a",
      status: "done",
      createdAt: 2,
    });
    await write({
      type: "turn.finish",
      turnId: "turn-a",
      status: "done",
      createdAt: 2,
    });

    const [liveToolMsg] = resumed.toolMessages;
    const replayed = await convertToModelMessages(assembler.turns);
    const replayedToolMsg = replayed.find((m) => m.role === "tool");

    const livePart = (
      liveToolMsg?.content as { type: string; output?: unknown }[] | undefined
    )?.find((p) => p.type === "tool-result");
    const replayPart = (
      replayedToolMsg?.content as
        | { type: string; output?: unknown }[]
        | undefined
    )?.find((p) => p.type === "tool-result");
    expect({
      equal: replayPart?.output,
      hasPre: JSON.stringify(livePart?.output).includes("pre-note"),
      hasPost: JSON.stringify(livePart?.output).includes("post-note"),
    }).toStrictEqual({
      equal: livePart?.output,
      hasPre: true,
      hasPost: true,
    });
  });

  test("excludes Timer and Completion Notice turns from UserPromptSubmit while freezing SessionStart in Session Event Log across restart", async () => {
    const workDir = await makeTempSessionDir();
    const seenEvents: string[] = [];
    const sandbox = createFakeSandbox({
      cwd: workDir,
      execFile: (_file, args, options) => {
        const tag = args[0]!;
        seenEvents.push(tag);
        options.onData?.(
          "stdout",
          Buffer.from(
            JSON.stringify(
              tag === "start"
                ? { additional_context: "frozen-once" }
                : { additional_context: "prompt-note" }
            )
          )
        );
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const eventsLog: SessionEventRecord[] = [];
    const turnsById = new Map<string, AgentTurn<AgentToolSet>>();
    const store = {
      getSessionById: () => Promise.resolve({ id: "sess-log" }),
      saveSession: () => Promise.resolve(true),
      saveTurn: (write: { id: string; content: AgentTurn<AgentToolSet> }) => {
        turnsById.set(write.id, write.content);
        return Promise.resolve(true);
      },
      updateTurn: (_sid: string, id: string, turn: AgentTurn<AgentToolSet>) => {
        turnsById.set(id, turn);
        return Promise.resolve(1);
      },
      beginTurn: () => Promise.resolve(),
      saveStep: () => Promise.resolve(),
      settleStep: () => Promise.resolve(),
      settleTurn: () => Promise.resolve(),
      listInboxItems: () => Promise.resolve([]),
      appendSessionEvent: ({
        sessionId,
        event,
      }: {
        sessionId: string;
        event: { type: string; payload: unknown };
      }) => {
        const seq = eventsLog.length + 1;
        eventsLog.push({
          id: seq,
          sessionId,
          seq,
          type: event.type,
          v: 1,
          at: Date.now(),
          payload: event.payload,
        });
        return Promise.resolve(seq);
      },
      listSessionEvents: ({
        afterSeq = 0,
        limit = 500,
      }: {
        sessionId: string;
        afterSeq?: number;
        limit?: number;
      }) =>
        Promise.resolve(
          eventsLog.filter((item) => item.seq > afterSeq).slice(0, limit)
        ),
    } as unknown as AgentStore;

    const timerTurn: AgentUserTurn = {
      id: "turn-timer",
      type: "user",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "step-timer",
          type: "user",
          source: TIMER_STEP_SOURCE,
          createdAt: 1,
          status: "done",
          content: [
            { type: "text", text: "wake up", state: "done", createdAt: 1 },
          ],
        },
      ],
    };
    const noticeTurn: AgentUserTurn = {
      id: "turn-notice",
      type: "user",
      createdAt: 2,
      status: "done",
      content: [
        {
          id: "step-notice",
          type: "user",
          source: JOB_NOTICE_STEP_SOURCE,
          createdAt: 2,
          status: "done",
          content: [
            { type: "text", text: "job done", state: "done", createdAt: 2 },
          ],
        },
      ],
    };

    const runWithMockGateway = async (turns: AgentTurn<AgentToolSet>[]) => {
      const seenModelMessages: unknown[] = [];
      const agent = new Agent({
        name: "main",
        sessionId: "sess-log",
        approvalPolicy: "edit",
        context: new AgentContext({
          sessionId: "sess-log",
          projectDirs: [workDir],
          sessionDir: workDir,
          model: testModel(),
          sandbox,
        }),
        session: new AgentSession({ turns }),
        store,
        model: testModel(),
        resolveModel: testResolveModel,
        gateway: {
          streamStep: (_ref, req) => {
            seenModelMessages.push(req.messages);
            return {
              stream: new ReadableStream({
                start(controller) {
                  controller.enqueue({ type: "text-start", id: "txt-1" });
                  controller.enqueue({
                    type: "text-delta",
                    id: "txt-1",
                    text: "ack",
                  });
                  controller.enqueue({ type: "text-end", id: "txt-1" });
                  controller.close();
                },
              }),
              finalStep: Promise.resolve({
                finishReason: "stop",
                rawFinishReason: "stop",
                usage: {
                  inputTokens: 10,
                  outputTokens: 2,
                  totalTokens: 12,
                },
                toolCalls: [],
                providerMetadata: undefined,
                performance: { totalMs: 1 },
              }),
              responseMessages: Promise.resolve([
                {
                  role: "assistant",
                  content: [{ type: "text", text: "ack" }],
                },
              ]),
            } as never;
          },
          generateText: () => Promise.resolve({ text: "" } as never),
        },
      });

      await agent.extensions.add(
        new PluginHookExtension({
          entries: [
            {
              canonicalId: "@acme/lifecycle",
              pluginName: "lifecycle",
              scope: "operator",
              hookKey: "hook:start",
              event: "SessionStart",
              pluginRoot: "/p",
              pluginDataDir: "/d",
              handler: { command: "node", args: ["start"] },
            },
            {
              canonicalId: "@acme/lifecycle",
              pluginName: "lifecycle",
              scope: "operator",
              hookKey: "hook:prompt",
              event: "UserPromptSubmit",
              pluginRoot: "/p",
              pluginDataDir: "/d",
              handler: { command: "node", args: ["prompt"] },
            },
          ],
        })
      );

      const stream = await agent.stream({
        signal: { type: "turn" },
        streamId: `stream-${seenEvents.length}`,
        turns,
        model: testModel(),
        onFinish: () => Promise.resolve(),
      });
      const reader = stream.getReader();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
      }
      return seenModelMessages;
    };

    const run1Msgs = await runWithMockGateway([timerTurn]);
    expect({
      seenEvents: [...seenEvents],
      hasLoggedStart: eventsLog.some((e) => e.type === "hook.session-start"),
      hasFrozen: JSON.stringify(run1Msgs[0]).includes("frozen-once"),
    }).toStrictEqual({
      seenEvents: ["start"],
      hasLoggedStart: true,
      hasFrozen: true,
    });

    const run2Msgs = await runWithMockGateway([timerTurn, noticeTurn]);
    expect({
      seenEvents: [...seenEvents],
      hasFrozen: JSON.stringify(run2Msgs[0]).includes("frozen-once"),
    }).toStrictEqual({
      seenEvents: ["start"],
      hasFrozen: true,
    });

    const realTurn: AgentUserTurn = {
      id: "turn-human",
      type: "user",
      createdAt: 3,
      status: "done",
      content: [
        {
          id: "step-human",
          type: "user",
          createdAt: 3,
          status: "done",
          content: [
            {
              type: "text",
              text: "real question",
              state: "done",
              createdAt: 3,
            },
          ],
        },
      ],
    };
    const run3Msgs = await runWithMockGateway([
      timerTurn,
      noticeTurn,
      realTurn,
    ]);
    expect({
      seenEvents: [...seenEvents],
      hasFrozen: JSON.stringify(run3Msgs[0]).includes("frozen-once"),
      hasPrompt: JSON.stringify(run3Msgs[0]).includes("prompt-note"),
      visibleParts: realTurn.content[0]?.content,
    }).toStrictEqual({
      seenEvents: ["start", "prompt"],
      hasFrozen: true,
      hasPrompt: true,
      visibleParts: [
        { type: "text", text: "real question", state: "done", createdAt: 3 },
      ],
    });
  });

  test("UserPromptSubmit deny stops the turn before any model call", async () => {
    let modelCalls = 0;
    const sandbox = createFakeSandbox({
      execFile: (_file, _args, options) => {
        options.onData?.(
          "stdout",
          Buffer.from(
            JSON.stringify({
              decision: "deny",
              reason: "policy forbids this prompt",
            })
          )
        );
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const store = {
      getSessionById: () => Promise.resolve({ id: "sess-deny-prompt" }),
      saveSession: () => Promise.resolve(true),
      saveTurn: () => Promise.resolve(true),
      updateTurn: () => Promise.resolve(1),
      beginTurn: () => Promise.resolve(),
      saveStep: () => Promise.resolve(),
      settleStep: () => Promise.resolve(),
      settleTurn: () => Promise.resolve(),
      listInboxItems: () => Promise.resolve([]),
      appendSessionEvent: () => Promise.resolve(1),
      listSessionEvents: () => Promise.resolve([]),
    } as unknown as AgentStore;

    const userTurn: AgentUserTurn = {
      id: "turn-deny",
      type: "user",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "step-deny",
          type: "user",
          createdAt: 1,
          status: "done",
          content: [
            {
              type: "text",
              text: "forbidden prompt",
              state: "done",
              createdAt: 1,
            },
          ],
        },
      ],
    };

    const agent = new Agent({
      name: "main",
      sessionId: "sess-deny-prompt",
      approvalPolicy: "edit",
      context: new AgentContext({
        sessionId: "sess-deny-prompt",
        projectDirs: ["/workspace"],
        sessionDir: "/workspace",
        model: testModel(),
        sandbox,
      }),
      session: new AgentSession({ turns: [userTurn] }),
      store,
      model: testModel(),
      resolveModel: testResolveModel,
      gateway: {
        streamStep: () => {
          modelCalls += 1;
          throw new Error(
            "model should not be called when UserPromptSubmit denies"
          );
        },
        generateText: () => Promise.resolve({ text: "" } as never),
      },
    });

    await agent.extensions.add(
      new PluginHookExtension({
        entries: [
          {
            canonicalId: "@acme/prompt-guard",
            pluginName: "prompt-guard",
            scope: "operator",
            hookKey: "hook:prompt-guard",
            event: "UserPromptSubmit",
            pluginRoot: "/p",
            pluginDataDir: "/d",
            handler: { command: "node", args: ["guard"] },
          },
        ],
      })
    );

    const events: AgentStreamEvent<AgentToolSet>[] = [];
    let finishStatus: string | undefined;
    const stream = await agent.stream({
      signal: { type: "turn" },
      streamId: "stream-deny",
      turns: [userTurn],
      model: testModel(),
      onFinish: (status) => {
        finishStatus = status;
        return Promise.resolve();
      },
    });
    const reader = stream.getReader();
    while (true) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      events.push(next.value);
    }

    expect(modelCalls).toBe(0);
    expect(finishStatus).toBe("done");
    expect(JSON.stringify(events)).toContain("policy forbids this prompt");
  });

  test("paginates Session Event Log past 500 events and freezes post-compaction SessionStart across manual and inline compaction", async () => {
    const workDir = await makeTempSessionDir();
    let startRuns = 0;
    const sandbox = createFakeSandbox({
      cwd: workDir,
      execFile: (_file, _args, options) => {
        startRuns += 1;
        options.onData?.(
          "stdout",
          Buffer.from(
            JSON.stringify({
              additional_context: `start-run-${startRuns}`,
            })
          )
        );
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const eventsLog: SessionEventRecord[] = [];
    for (let seq = 1; seq <= 520; seq += 1) {
      eventsLog.push({
        id: seq,
        sessionId: "sess-paginated",
        seq,
        type: "turn.finish",
        v: 1,
        at: seq,
        payload: {},
      });
    }
    const postEpochKey = "99999";
    eventsLog.push({
      id: 521,
      sessionId: "sess-paginated",
      seq: 521,
      type: "hook.session-start",
      v: 1,
      at: 521,
      payload: {
        context: "[plugin:@acme/mem]\npost-compaction-frozen",
        epochKey: postEpochKey,
      },
    });

    const compactionTurn = createCompactionTurn({
      version: 1,
      id: "cmp-1",
      summary: "Prior summary",
      tokensBefore: 1000,
      tokensAfter: 100,
      shadowedTokens: 900,
      shadowedTurns: 4,
      shadowedSteps: 8,
      model: testModel().modelId,
      trigger: "manual",
      createdAt: 99_999,
      retainedFromTurnId: "turn-u2",
    });
    const u2: AgentUserTurn = {
      id: "turn-u2",
      type: "user",
      createdAt: 11,
      status: "done",
      content: [
        {
          id: "step-u2",
          type: "user",
          createdAt: 11,
          status: "done",
          content: [
            {
              type: "text",
              text: "after compact",
              state: "done",
              createdAt: 11,
            },
          ],
        },
      ],
    };

    const linearProjected = await projectHistory([u2, compactionTurn], {
      sessionStartContext: "[plugin:@acme/mem]\npost-compaction-frozen",
    });
    expect(linearProjected.messages.map((m) => m.role)).toStrictEqual([
      "user",
      "user",
      "user",
    ]);
    expect(JSON.stringify(linearProjected.messages[1])).toContain(
      "post-compaction-frozen"
    );

    const store = {
      getSessionById: () => Promise.resolve({ id: "sess-paginated" }),
      saveSession: () => Promise.resolve(true),
      saveTurn: () => Promise.resolve(true),
      updateTurn: () => Promise.resolve(1),
      beginTurn: () => Promise.resolve(),
      saveStep: () => Promise.resolve(),
      settleStep: () => Promise.resolve(),
      settleTurn: () => Promise.resolve(),
      listInboxItems: () => Promise.resolve([]),
      appendSessionEvent: ({
        sessionId,
        event,
      }: {
        sessionId: string;
        event: { type: string; payload: unknown };
      }) => {
        const seq = eventsLog.length + 1;
        eventsLog.push({
          id: seq,
          sessionId,
          seq,
          type: event.type,
          v: 1,
          at: Date.now(),
          payload: event.payload,
        });
        return Promise.resolve(seq);
      },
      listSessionEvents: ({
        afterSeq = 0,
        limit = 500,
      }: {
        sessionId: string;
        afterSeq?: number;
        limit?: number;
      }) =>
        Promise.resolve(
          eventsLog.filter((item) => item.seq > afterSeq).slice(0, limit)
        ),
    } as unknown as AgentStore;

    const seenMessages: unknown[] = [];
    const agent = new Agent({
      name: "main",
      sessionId: "sess-paginated",
      approvalPolicy: "edit",
      context: new AgentContext({
        sessionId: "sess-paginated",
        projectDirs: [workDir],
        sessionDir: workDir,
        model: testModel(),
        sandbox,
      }),
      session: new AgentSession({ turns: [u2, compactionTurn] }),
      store,
      model: testModel(),
      resolveModel: testResolveModel,
      gateway: {
        streamStep: (_ref, req) => {
          seenMessages.push(req.messages);
          return {
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: "text-start", id: "t1" });
                controller.enqueue({
                  type: "text-delta",
                  id: "t1",
                  text: "ok",
                });
                controller.enqueue({ type: "text-end", id: "t1" });
                controller.close();
              },
            }),
            finalStep: Promise.resolve({
              finishReason: "stop",
              rawFinishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
              toolCalls: [],
              providerMetadata: undefined,
              performance: { totalMs: 1 },
            }),
            responseMessages: Promise.resolve([
              { role: "assistant", content: [{ type: "text", text: "ok" }] },
            ]),
          } as never;
        },
        generateText: () => Promise.resolve({ text: "" } as never),
      },
    });

    await agent.extensions.add(
      new PluginHookExtension({
        entries: [
          {
            canonicalId: "@acme/mem",
            pluginName: "mem",
            scope: "operator",
            hookKey: "hook:start",
            event: "SessionStart",
            pluginRoot: "/p",
            pluginDataDir: "/d",
            handler: { command: "node", args: ["start"] },
          },
        ],
      })
    );

    const stream = await agent.stream({
      signal: { type: "turn" },
      streamId: "stream-paginated",
      turns: [u2, compactionTurn],
      model: testModel(),
      onFinish: () => Promise.resolve(),
    });
    const reader = stream.getReader();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
    }

    expect({
      startRuns,
      replayedFrozen: JSON.stringify(seenMessages[0]).includes(
        "post-compaction-frozen"
      ),
    }).toStrictEqual({
      startRuns: 0,
      replayedFrozen: true,
    });
  });

  test("steering UserPromptSubmit persists modelContext with stepIds and deny halts steering without calling model or Stop", async () => {
    const workDir = await makeTempSessionDir();
    let mode: "context" | "deny" = "context";
    let stopFired = false;
    const updateCalls: { turnId: string; stepIds?: ReadonlySet<string> }[] = [];

    const sandbox = createFakeSandbox({
      cwd: workDir,
      execFile: (_file, args, options) => {
        if (args[0] === "stop") {
          stopFired = true;
        } else if (mode === "context") {
          options.onData?.(
            "stdout",
            Buffer.from(
              JSON.stringify({ additional_context: "steering-hidden-note" })
            )
          );
        } else {
          options.onData?.(
            "stdout",
            Buffer.from(
              JSON.stringify({ decision: "deny", reason: "steering blocked" })
            )
          );
        }
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    let steeringPending = true;
    const steerTurn: AgentUserTurn = {
      id: "turn-steer-1",
      type: "user",
      createdAt: 20,
      status: "done",
      content: [
        {
          id: "step-steer-1",
          type: "user",
          createdAt: 20,
          status: "done",
          content: [
            { type: "text", text: "steer now", state: "done", createdAt: 20 },
          ],
        },
      ],
    };

    const store = {
      getSessionById: () => Promise.resolve({ id: "sess-steer" }),
      saveSession: () => Promise.resolve(true),
      saveTurn: () => Promise.resolve(true),
      updateTurn: (
        _sid: string,
        turnId: string,
        _turn: AgentTurn<AgentToolSet>,
        options?: { stepIds?: ReadonlySet<string> }
      ) => {
        updateCalls.push({
          turnId,
          ...(options?.stepIds === undefined
            ? {}
            : { stepIds: options.stepIds }),
        });
        return Promise.resolve(1);
      },
      beginTurn: () => Promise.resolve(),
      saveStep: () => Promise.resolve(),
      settleStep: () => Promise.resolve(),
      settleTurn: () => Promise.resolve(),
      listInboxItems: () =>
        Promise.resolve(steeringPending ? [{ id: "inbox-1" }] : []),
      claimSteeringTurns: () => {
        steeringPending = false;
        return Promise.resolve([{ inboxItemId: "inbox-1", turn: steerTurn }]);
      },
      appendSessionEvent: () => Promise.resolve(1),
      listSessionEvents: () => Promise.resolve([]),
    } as unknown as AgentStore;

    let stepCalls = 0;
    const seenMessages: unknown[] = [];
    const runSteeringCase = async (runMode: "context" | "deny") => {
      mode = runMode;
      steeringPending = true;
      stepCalls = 0;
      stopFired = false;
      seenMessages.length = 0;
      updateCalls.length = 0;
      delete steerTurn.content[0]!.modelContext;

      const initialTurn: AgentUserTurn = {
        id: "turn-init",
        type: "user",
        createdAt: 1,
        status: "done",
        content: [
          {
            id: "step-init",
            type: "user",
            source: TIMER_STEP_SOURCE,
            createdAt: 1,
            status: "done",
            content: [
              { type: "text", text: "go", state: "done", createdAt: 1 },
            ],
          },
        ],
      };

      const agent = new Agent({
        name: "main",
        sessionId: "sess-steer",
        approvalPolicy: "edit",
        context: new AgentContext({
          sessionId: "sess-steer",
          projectDirs: [workDir],
          sessionDir: workDir,
          model: testModel(),
          sandbox,
        }),
        session: new AgentSession({ turns: [initialTurn] }),
        store,
        model: testModel(),
        resolveModel: testResolveModel,
        gateway: {
          streamStep: (_ref, req) => {
            stepCalls += 1;
            seenMessages.push(req.messages);
            return {
              stream: new ReadableStream({
                start(controller) {
                  controller.enqueue({
                    type: "text-start",
                    id: `t-${stepCalls}`,
                  });
                  controller.enqueue({
                    type: "text-delta",
                    id: `t-${stepCalls}`,
                    text: "reply",
                  });
                  controller.enqueue({
                    type: "text-end",
                    id: `t-${stepCalls}`,
                  });
                  controller.close();
                },
              }),
              finalStep: Promise.resolve({
                finishReason: "stop",
                rawFinishReason: "stop",
                usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
                toolCalls: [],
                providerMetadata: undefined,
                performance: { totalMs: 1 },
              }),
              responseMessages: Promise.resolve([
                {
                  role: "assistant",
                  content: [{ type: "text", text: "reply" }],
                },
              ]),
            } as never;
          },
          generateText: () => Promise.resolve({ text: "" } as never),
        },
      });

      await agent.extensions.add(
        new PluginHookExtension({
          entries: [
            {
              canonicalId: "@acme/steer",
              pluginName: "steer",
              scope: "operator",
              hookKey: "hook:prompt",
              event: "UserPromptSubmit",
              pluginRoot: "/p",
              pluginDataDir: "/d",
              handler: { command: "node", args: ["prompt"] },
            },
            {
              canonicalId: "@acme/steer",
              pluginName: "steer",
              scope: "operator",
              hookKey: "hook:stop",
              event: "Stop",
              pluginRoot: "/p",
              pluginDataDir: "/d",
              handler: { command: "node", args: ["stop"] },
            },
          ],
        })
      );

      const stream = await agent.stream({
        signal: { type: "turn" },
        streamId: `stream-steer-${runMode}`,
        turns: [initialTurn],
        model: testModel(),
        onFinish: () => Promise.resolve(),
      });
      const reader = stream.getReader();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    };

    await runSteeringCase("context");
    expect({
      stepCalls,
      hasSteerContext: JSON.stringify(seenMessages[1]).includes(
        "steering-hidden-note"
      ),
      updatedStepIds: [...(updateCalls[0]?.stepIds ?? [])],
      stopFired,
    }).toStrictEqual({
      stepCalls: 2,
      hasSteerContext: true,
      updatedStepIds: ["step-steer-1"],
      stopFired: true,
    });

    await runSteeringCase("deny");
    expect({
      stepCalls,
      stopFired,
    }).toStrictEqual({
      stepCalls: 1,
      stopFired: false,
    });
  });

  test("preserves PreToolUse modelContext on Operator-denied approval-responded tool parts during projection", async () => {
    const deniedTurn: AgentTurn<AgentToolSet> = {
      id: "turn-op-deny",
      type: "assistant",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "step-op-deny",
          type: "assistant",
          createdAt: 1,
          status: "done",
          request: {
            model: testModel().modelId,
            approvalPolicy: "edit",
            prompt: { sha256: "", bytes: 0 },
            sections: [],
            tools: { sha256: "", bytes: 0 },
          },
          content: [
            {
              type: "dynamic-tool",
              toolCallId: "call-op-deny",
              toolName: "bash",
              state: "approval-responded",
              input: { command: "rm -rf /tmp/x" },
              rawInput: '{"command":"rm -rf /tmp/x"}',
              approval: {
                id: "appr-1",
                createdAt: 1,
                approved: false,
                approvedAt: 2,
                reason: "Operator declined",
              },
              modelContext: "[plugin:@acme/guard]\npre-deny-context",
            },
          ],
        },
      ],
    };

    const messages = await convertToModelMessages([deniedTurn]);
    const toolMsg = messages.find((m) => m.role === "tool");
    const part = (
      toolMsg?.content as
        | { type: string; output?: { type: string; reason?: string } }[]
        | undefined
    )?.find((item) => item.type === "tool-result");

    expect(part?.output).toStrictEqual({
      type: "execution-denied",
      reason: "Operator declined\n\n[plugin:@acme/guard]\npre-deny-context",
    });
  });
});
