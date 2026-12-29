import { createFakeSandbox } from "@workspace/sandbox";
import { tool } from "ai";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { Agent } from "../../src/agents.js";
import { PluginHookExtension } from "../../src/extensions/builtin/plugin-hook.js";
import { HooksManager } from "../../src/hooks-manager.js";
import type { AgentStore } from "../../src/storage/index.js";
import { buildSubagent, subagentHostOf } from "../../src/subagent/create.js";
import { SUBAGENT_DEFINITIONS } from "../../src/subagent/definitions.js";
import { executeToolCalls } from "../../src/tools/execution.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";

const projectDir = "/tmp/aify-subagent-hooks";
const sessionDir = "/tmp/aify-subagent-hooks/session";

const emptyStore = {} as unknown as AgentStore;

describe("declarative subagent hook inheritance and judge short-circuit", () => {
  test("cloneForSubagent copies only hooks registered with inheritInSubagent: true", async () => {
    const parentHooks = new HooksManager();
    const seen: string[] = [];

    parentHooks.on(
      "pre_tool_call",
      () => {
        seen.push("inherited-pre");
        return { decision: "ask", reason: "from-parent" };
      },
      { inheritInSubagent: true }
    );
    parentHooks.on(
      "post_tool_call",
      () => {
        seen.push("inherited-post");
      },
      { inheritInSubagent: true }
    );
    parentHooks.on("turn_created", () => {
      seen.push("non-inherited-turn-created");
    });

    const childHooks = parentHooks.cloneForSubagent();

    const preResults = await childHooks.emitAsyncHooks(
      "pre_tool_call",
      {
        sessionId: "child-1",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c1",
        toolName: "bash",
        input: { command: "ls" },
        messages: [],
      },
      {}
    );
    await childHooks.emit(
      "post_tool_call",
      {
        sessionId: "child-1",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c1",
        toolName: "bash",
        input: { command: "ls" },
        messages: [],
        outcome: "result",
        durationMs: 1,
      },
      {}
    );
    await childHooks.emit(
      "turn_created",
      {
        sessionId: "child-1",
        turnId: "t1",
        model: testModel(),
      },
      {}
    );

    expect(preResults).toStrictEqual([
      { decision: "ask", reason: "from-parent" },
    ]);
    expect(seen).toStrictEqual(["inherited-pre", "inherited-post"]);
  });

  test("buildSubagent inherits parent tool hooks through subagentHostOf without inheriting session-only hooks", async () => {
    const parent = new Agent({
      name: "main",
      sessionId: "parent-1",
      approvalPolicy: "edit",
      context: new AgentContext({
        sessionId: "parent-1",
        projectDirs: [projectDir],
        sessionDir,
        model: testModel(),
        sandbox: testSandbox(projectDir, sessionDir),
      }),
      session: new AgentSession({ turns: [] }),
      store: emptyStore,
      model: testModel(),
      resolveModel: testResolveModel,
    });

    const events: string[] = [];
    parent.hooks.on(
      "pre_tool_call",
      () => {
        events.push("pre");
        return { decision: "deny", reason: "parent-guard" };
      },
      { inheritInSubagent: true }
    );
    parent.hooks.on("turn_created", () => {
      events.push("turn_created");
    });

    const child = buildSubagent(subagentHostOf(parent), {
      definition: SUBAGENT_DEFINITIONS[0]!,
      sessionId: "child-1",
      turns: [],
      store: emptyStore,
    });

    const pre = await child.hooks.emitAsyncHooks(
      "pre_tool_call",
      {
        sessionId: "child-1",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c1",
        toolName: "read-file",
        input: { path: "a.txt" },
        messages: [],
      },
      {}
    );
    await child.hooks.emit(
      "turn_created",
      { sessionId: "child-1", turnId: "t1", model: testModel() },
      {}
    );

    expect(pre).toStrictEqual([{ decision: "deny", reason: "parent-guard" }]);
    expect(events).toStrictEqual(["pre"]);
  });

  test("executeToolCalls skips decideToolApproval when a pre_tool_call hook already returns deny", async () => {
    const hooks = new HooksManager();
    hooks.on("pre_tool_call", () => ({
      decision: "deny",
      reason: "blocked by guard hook",
    }));

    const decideToolApproval = vi.fn<() => { decision: "allow" }>(() => ({
      decision: "allow",
    }));
    const result = await executeToolCalls({
      tools: {},
      toolCalls: [
        { toolCallId: "c1", toolName: "bash", input: { command: "rm -rf /" } },
      ],
      sessionId: "s1",
      turnId: "t1",
      stepId: "st1",
      messages: [],
      context: new AgentContext({
        sessionId: "s1",
        projectDirs: [projectDir],
        sessionDir,
        model: testModel(),
        sandbox: testSandbox(projectDir, sessionDir),
      }),
      hooks,
      extensionApi: {},
      approvalPolicy: "auto",
      decideToolApproval,
      write: () => Promise.resolve(),
    });

    expect(decideToolApproval).not.toHaveBeenCalled();
    expect(result.outcomes).toStrictEqual([
      expect.objectContaining({ toolCallId: "c1", type: "denied" }),
    ]);
  });

  test("subagent PreToolUse uses its own abortSignal so parent abort never bypasses guards and subagent abort halts execution", async () => {
    const seenSignals: (AbortSignal | undefined)[] = [];
    const sandbox = createFakeSandbox({
      execFile: (_file, _args, options) => {
        seenSignals.push(options.signal);
        if (options.signal?.aborted) {
          return {
            exitCode: null,
            signal: "SIGTERM",
            timedOut: false,
            aborted: true,
            durationMs: 1,
          };
        }
        options.onData?.(
          "stdout",
          Buffer.from(
            JSON.stringify({ decision: "deny", reason: "guard-active" })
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

    const parentAbort = new AbortController();
    const parentContext = new AgentContext({
      sessionId: "parent-abort",
      projectDirs: [projectDir],
      sessionDir,
      model: testModel(),
      sandbox,
    });
    parentContext.abortSignal = parentAbort.signal;

    const parent = new Agent({
      name: "main",
      sessionId: "parent-abort",
      approvalPolicy: "unrestricted",
      context: parentContext,
      session: new AgentSession({ turns: [] }),
      store: emptyStore,
      model: testModel(),
      resolveModel: testResolveModel,
    });

    await parent.extensions.add(
      new PluginHookExtension({
        entries: [
          {
            canonicalId: "@acme/guard",
            pluginName: "guard",
            scope: "operator",
            hookKey: "hook:guard",
            event: "PreToolUse",
            pluginRoot: "/p",
            pluginDataDir: "/d",
            handler: {
              command: "node",
              args: ["guard.js"],
              onError: "deny",
            },
          },
        ],
      })
    );

    const child = buildSubagent(subagentHostOf(parent), {
      definition: SUBAGENT_DEFINITIONS[0]!,
      sessionId: "child-abort",
      turns: [],
      store: emptyStore,
    });

    parentAbort.abort();

    const executed: string[] = [];
    const echo = tool({
      description: "echo",
      inputSchema: z.object({}),
      execute: () => {
        executed.push("ran");
        return Promise.resolve("ok");
      },
    });

    const childAbort = new AbortController();
    const deniedResult = await executeToolCalls({
      tools: { echo },
      toolCalls: [{ toolCallId: "c1", toolName: "echo", input: {} }],
      sessionId: "child-abort",
      turnId: "t1",
      stepId: "s1",
      messages: [],
      context: child.context,
      hooks: child.hooks,
      extensionApi: child.extensionApi,
      abortSignal: childAbort.signal,
      approvalPolicy: "unrestricted",
      decideToolApproval: () => ({ decision: "allow" }),
      write: () => Promise.resolve(),
    });

    expect({
      outcome: deniedResult.outcomes[0]?.type,
      executed,
      signalWasChild: seenSignals[0] === childAbort.signal,
    }).toStrictEqual({
      outcome: "denied",
      executed: [],
      signalWasChild: true,
    });

    childAbort.abort();
    const abortedResult = await executeToolCalls({
      tools: { echo },
      toolCalls: [{ toolCallId: "c2", toolName: "echo", input: {} }],
      sessionId: "child-abort",
      turnId: "t1",
      stepId: "s1",
      messages: [],
      context: child.context,
      hooks: child.hooks,
      extensionApi: child.extensionApi,
      abortSignal: childAbort.signal,
      approvalPolicy: "unrestricted",
      decideToolApproval: () => ({ decision: "allow" }),
      write: () => Promise.resolve(),
    });

    expect({
      outcomes: abortedResult.outcomes,
      executed,
    }).toStrictEqual({
      outcomes: [],
      executed: [],
    });
  });
});
