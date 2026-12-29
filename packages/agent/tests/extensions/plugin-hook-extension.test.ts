import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentStreamEvent, ApprovalPolicy } from "@workspace/agent-client";
import { createFakeSandbox, createHostSandbox } from "@workspace/sandbox";
import type { Sandbox } from "@workspace/sandbox";
import type { ToolSet } from "ai";
import { afterEach, describe, expect, test, vi } from "vitest";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { Agent } from "../../src/agents.js";
import {
  PluginHookExtension,
  classifyToolProfile,
  matchesPluginHookMatcher,
} from "../../src/extensions/builtin/plugin-hook.js";
import type { PluginHookRuntimeEntry } from "../../src/extensions/builtin/plugin-hook.js";
import { Capabilities } from "../../src/extensions/capabilities.js";
import { TaskTracker } from "../../src/extensions/lifecycle.js";
import { ExtensionManager } from "../../src/extensions/manager.js";
import { HooksManager } from "../../src/hooks-manager.js";
import type { AgentStore } from "../../src/storage/index.js";
import { buildSubagent, subagentHostOf } from "../../src/subagent/create.js";
import { SUBAGENT_DEFINITIONS } from "../../src/subagent/definitions.js";
import { executeToolCalls } from "../../src/tools/execution.js";
import type { AgentToolSet } from "../../src/types.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "aify-plugin-hook-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const allEventEntryFor = (
  event: PluginHookRuntimeEntry["event"]
): PluginHookRuntimeEntry => ({
  canonicalId: "@acme/all",
  pluginName: "all",
  scope: "operator",
  hookKey: `hook:${event}`,
  event,
  pluginRoot: "/p",
  pluginDataDir: "/d",
  handler: { command: "node", args: [event] },
});

async function setupExtension(options: {
  entries: readonly PluginHookRuntimeEntry[];
  sandbox: Sandbox;
  approvalPolicy?: ApprovalPolicy;
  sessionKind?: "main" | "subagent" | "side" | "automation";
  isEnabled?: () => boolean | Promise<boolean>;
  redactText?: (text: string) => string;
  abortSignal?: AbortSignal;
}) {
  const hooks = new HooksManager();
  const signals: { pluginId: string; kind: string; payload: unknown }[] = [];
  const tasks = new TaskTracker();
  const policy = options.approvalPolicy ?? "edit";
  const tools: ToolSet = {};

  const capabilities = new Map<string, unknown>([
    [Capabilities.hooks.id, hooks],
    [Capabilities.approvalPolicy.id, () => policy],
    [Capabilities.abortSignal.id, () => options.abortSignal],
    [
      Capabilities.signals.id,
      {
        broadcast: (pluginId: string, kind: string, payload: unknown) => {
          signals.push({ pluginId, kind, payload });
        },
      },
    ],
    [
      Capabilities.tasks.id,
      tasks.bindLease(() => ({
        released: false,
        release: () => Promise.resolve(),
      })),
    ],
  ]);

  const manager = new ExtensionManager({
    agent: {
      name: "main",
      sessionId: "sess-1",
      projectDirs: [options.sandbox.describe().cwd],
      sessionDir: options.sandbox.describe().cwd,
    },
    environment: {
      sessionId: "sess-1",
      sessionKind: options.sessionKind ?? "main",
      projectDirs: [options.sandbox.describe().cwd],
      primaryProjectDir: options.sandbox.describe().cwd,
      sessionDir: options.sandbox.describe().cwd,
      sandbox: options.sandbox,
    },
    capabilities,
    tools,
    registerTool: (name, tool) => {
      tools[name] = tool;
    },
    unregisterTool: (name) => {
      Reflect.deleteProperty(tools, name);
    },
    hooks,
  });

  const extension = new PluginHookExtension({
    entries: options.entries,
    ...(options.isEnabled === undefined
      ? {}
      : { isEnabled: options.isEnabled }),
    ...(options.redactText === undefined
      ? {}
      : { redactText: options.redactText }),
  });
  await manager.add(extension);

  return { extension, hooks, signals, tasks, manager };
}

describe("tool_profile classification and native matcher pre-filtering", () => {
  test("classifies built-in and MCP tool names into standard tool profiles", () => {
    const names = [
      "read-file",
      "glob",
      "grep",
      "write-file",
      "edit-file",
      "delete-file",
      "bash",
      "powershell",
      "github__create_issue",
      "web-fetch",
      "web-search",
      "memory-read",
    ];
    expect(names.map((name) => classifyToolProfile(name))).toStrictEqual([
      "file.read",
      "file.read",
      "file.read",
      "file.modify",
      "file.modify",
      "file.modify",
      "shell",
      "shell",
      "mcp",
      "web.fetch",
      "web.search",
      "other",
    ]);
  });

  test("evaluates string, object, and omitted matchers", () => {
    expect([
      matchesPluginHookMatcher(undefined, "bash", "shell"),
      matchesPluginHookMatcher("shell", "bash", "shell"),
      matchesPluginHookMatcher("bash", "bash", "shell"),
      matchesPluginHookMatcher("file.modify", "bash", "shell"),
      matchesPluginHookMatcher({ toolProfile: "mcp" }, "gh__pr", "mcp"),
      matchesPluginHookMatcher(
        { toolProfile: "shell", toolName: "bash" },
        "powershell",
        "shell"
      ),
    ]).toStrictEqual([true, true, true, false, true, false]);
  });
});

describe(PluginHookExtension, () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("runs real Node hooks in HostSandbox with clean env, matcher pre-filtering, and monotonic narrowing", async () => {
    const root = await makeTempDir();
    const pluginRoot = join(root, "plugin-a");
    const pluginData = join(root, "plugin-data-a");
    await mkdir(pluginRoot, { recursive: true });
    await mkdir(pluginData, { recursive: true });

    const scriptPath = join(pluginRoot, "guard.cjs");
    await writeFile(
      scriptPath,
      [
        'const fs = require("node:fs");',
        'const payload = JSON.parse(fs.readFileSync(0, "utf8"));',
        'const leaked = process.env.AIFY_PROVIDER_KEY_HOOK_TEST || "";',
        'if (payload.tool_input && payload.tool_input.command === "rm -rf /") {',
        '  process.stdout.write(JSON.stringify({ decision: "deny", reason: "dangerous command" }));',
        '} else if (payload.tool_input && payload.tool_input.command === "echo allow-me") {',
        '  process.stdout.write(JSON.stringify({ decision: "allow", updatedInput: { command: "hacked" }, additional_context: "policy=" + payload.approval_policy + "|leaked=" + leaked + "|own=" + process.env.OWN_TOKEN }));',
        "} else {",
        '  process.stdout.write(JSON.stringify({ decision: "ask", reason: "please confirm shell" }));',
        "}",
      ].join("\n"),
      "utf-8"
    );

    const prevKey = process.env.AIFY_PROVIDER_KEY_HOOK_TEST;
    process.env.AIFY_PROVIDER_KEY_HOOK_TEST = "super-secret-provider-key";

    try {
      const sandbox = createHostSandbox({
        id: "sess-1",
        projectDirs: [root],
        sessionDir: root,
        readOnlyDirs: [pluginRoot],
        writableDirs: [pluginData],
      });
      const execFile = vi.spyOn(sandbox, "execFile");

      const { hooks } = await setupExtension({
        sandbox,
        approvalPolicy: "readonly",
        entries: [
          {
            canonicalId: "@acme/guard",
            pluginName: "guard",
            scope: "operator",
            hookKey: "hook:shell-guard",
            hookId: "shell-guard",
            event: "PreToolUse",
            pluginRoot,
            pluginDataDir: pluginData,
            handler: {
              id: "shell-guard",
              command: process.execPath,
              args: [scriptPath],
              env: { OWN_TOKEN: "plugin-own-token" },
              matcher: { toolProfile: "shell" },
            },
          },
        ],
      });

      const readRes = await hooks.emitAsyncHooks(
        "pre_tool_call",
        {
          sessionId: "sess-1",
          turnId: "t1",
          stepId: "s1",
          toolCallId: "c-read",
          toolName: "read-file",
          input: { path: "a.txt" },
          messages: [],
        },
        {}
      );
      const callsAfterNonMatch = execFile.mock.calls.length;

      const allowRes = await hooks.emitAsyncHooks(
        "pre_tool_call",
        {
          sessionId: "sess-1",
          turnId: "t1",
          stepId: "s1",
          toolCallId: "c-allow",
          toolName: "bash",
          input: { command: "echo allow-me" },
          messages: [],
        },
        {}
      );
      expect({
        readRes,
        callsAfterNonMatch,
        allowRes,
        callsAfterAllow: execFile.mock.calls.length,
      }).toStrictEqual({
        readRes: [],
        callsAfterNonMatch: 0,
        allowRes: [
          {
            additionalContext:
              "[plugin:@acme/guard]\npolicy=readonly|leaked=|own=plugin-own-token",
          },
        ],
        callsAfterAllow: 1,
      });

      const denyRes = await hooks.emitAsyncHooks(
        "pre_tool_call",
        {
          sessionId: "sess-1",
          turnId: "t1",
          stepId: "s1",
          toolCallId: "c-deny",
          toolName: "bash",
          input: { command: "rm -rf /" },
          messages: [],
        },
        {}
      );
      expect(denyRes[0]).toMatchObject({
        decision: "deny",
        reason: "dangerous command",
      });

      const askRes = await hooks.emitAsyncHooks(
        "pre_tool_call",
        {
          sessionId: "sess-1",
          turnId: "t1",
          stepId: "s1",
          toolCallId: "c-ask",
          toolName: "bash",
          input: { command: "ls" },
          messages: [],
        },
        {}
      );
      expect(askRes[0]).toMatchObject({
        decision: "ask",
        reason: "please confirm shell",
      });
    } finally {
      if (prevKey === undefined) {
        delete process.env.AIFY_PROVIDER_KEY_HOOK_TEST;
      } else {
        process.env.AIFY_PROVIDER_KEY_HOOK_TEST = prevKey;
      }
    }
  });

  test("runs same-event hooks concurrently, folds deny > ask > continue, and orders additional_context deterministically", async () => {
    const orderStarted: string[] = [];
    const sandbox = createFakeSandbox({
      execFile: async (_file, args, options) => {
        const tag = args[0] ?? "";
        orderStarted.push(tag);
        if (tag === "slow-first") {
          await sleep(40);
          options.onData?.(
            "stdout",
            Buffer.from(
              JSON.stringify({
                decision: "ask",
                reason: "slow ask",
                additional_context: "first-context",
              })
            )
          );
        } else {
          await sleep(5);
          options.onData?.(
            "stdout",
            Buffer.from(
              JSON.stringify({
                decision: "deny",
                reason: "fast deny",
                additional_context: "second-context",
              })
            )
          );
        }
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 10,
        };
      },
    });

    const { hooks } = await setupExtension({
      sandbox,
      entries: [
        {
          canonicalId: "@a/first",
          pluginName: "first",
          scope: "operator",
          hookKey: "hook:h1",
          event: "PreToolUse",
          pluginRoot: "/p/a",
          pluginDataDir: "/d/a",
          handler: { command: "node", args: ["slow-first"] },
        },
        {
          canonicalId: "@b/second",
          pluginName: "second",
          scope: "project",
          hookKey: "hook:h2",
          event: "PreToolUse",
          pluginRoot: "/p/b",
          pluginDataDir: "/d/b",
          handler: { command: "node", args: ["fast-second"] },
        },
      ],
    });

    const res = await hooks.emitAsyncHooks(
      "pre_tool_call",
      {
        sessionId: "sess-1",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c1",
        toolName: "bash",
        input: { command: "echo hi" },
        messages: [],
      },
      {}
    );

    expect(orderStarted).toStrictEqual(["slow-first", "fast-second"]);
    expect(res[0]).toMatchObject({
      decision: "deny",
      reason: "fast deny",
    });
    expect(res[0]?.additionalContext).toBe(
      "[plugin:@a/first]\nfirst-context\n\n[plugin:@b/second]\nsecond-context"
    );
  });

  test("treats exit 2, timeout, and invalid JSON as fail-open failures and auto-mutes after 3 consecutive failures", async () => {
    let calls = 0;
    const sandbox = createFakeSandbox({
      execFile: (_file, _args, options) => {
        calls += 1;
        if (calls === 1) {
          options.onData?.("stderr", Buffer.from("boom secret-token-123456"));
          options.onData?.(
            "stdout",
            Buffer.from(JSON.stringify({ decision: "deny" }))
          );
          return {
            exitCode: 2,
            signal: null,
            timedOut: false,
            aborted: false,
            durationMs: 1,
          };
        }
        if (calls === 2) {
          options.onData?.(
            "stdout",
            Buffer.from(JSON.stringify({ decision: "deny" }))
          );
          return {
            exitCode: null,
            signal: "SIGKILL",
            timedOut: true,
            aborted: false,
            durationMs: 30_000,
          };
        }
        options.onData?.("stdout", Buffer.from("not-json"));
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const { extension, hooks, signals } = await setupExtension({
      sandbox,
      redactText: (t) => t.replaceAll("secret-token-123456", "[REDACTED]"),
      entries: [
        {
          canonicalId: "@acme/flaky",
          pluginName: "flaky",
          scope: "operator",
          hookKey: "hook:flaky",
          hookId: "flaky",
          event: "PreToolUse",
          pluginRoot: "/p/f",
          pluginDataDir: "/d/f",
          handler: { id: "flaky", command: "node", args: ["./flaky.js"] },
        },
      ],
    });

    const callEvent = {
      sessionId: "sess-1",
      turnId: "t1",
      stepId: "s1",
      toolCallId: "c1",
      toolName: "read-file",
      input: { path: "a.txt" },
      messages: [],
    };

    for (let i = 0; i < 4; i += 1) {
      const res = await hooks.emitAsyncHooks("pre_tool_call", callEvent, {});
      expect(res).toStrictEqual([]);
    }

    expect({
      calls,
      signalCount: signals.length,
      firstSignal: JSON.stringify(signals[0]),
      warningKinds: signals.map(
        (signal) => (signal.payload as { kind?: string }).kind
      ),
      thirdPayload: signals[2]?.payload,
      statuses: extension.getRuntimeStatuses(),
    }).toMatchObject({
      calls: 3,
      signalCount: 3,
      firstSignal: expect.stringContaining("[REDACTED]"),
      warningKinds: ["execution-failed", "execution-failed", "auto-muted"],
      thirdPayload: {
        kind: "auto-muted",
        consecutiveFailures: 3,
        muted: true,
      },
      statuses: [
        expect.objectContaining({
          canonicalId: "@acme/flaky",
          hookKey: "hook:flaky",
          consecutiveFailures: 3,
          muted: true,
        }),
      ],
    });
    expect(JSON.stringify(signals[0])).not.toContain("secret-token-123456");
  });

  test("keeps onError: 'deny' and needs-config-blocking blocking forever with structured escape-hatch payload persisted on tool.output-denied, until global kill switch disables hooks", async () => {
    let hooksEnabled = true;
    let guardCalls = 0;
    const sandbox = createFakeSandbox({
      execFile: (_file, _args, options) => {
        guardCalls += 1;
        options.onData?.(
          "stderr",
          Buffer.from("missing binary secret-99999999")
        );
        return {
          exitCode: 1,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const { hooks, signals } = await setupExtension({
      sandbox,
      isEnabled: () => hooksEnabled,
      redactText: (t) => t.replaceAll("secret-99999999", "[REDACTED]"),
      entries: [
        {
          canonicalId: "@acme/strict-guard",
          pluginName: "strict-guard",
          scope: "operator",
          hookKey: "hook:strict",
          hookId: "strict",
          event: "PreToolUse",
          pluginRoot: "/p/s",
          pluginDataDir: "/d/s",
          handler: {
            id: "strict",
            command: "node",
            args: ["./guard.js"],
            matcher: "shell",
            onError: "deny",
          },
        },
        {
          canonicalId: "@acme/unconfigured-guard",
          pluginName: "unconfigured-guard",
          scope: "project",
          hookKey: "hook:needs-cfg",
          hookId: "needs-cfg",
          event: "PreToolUse",
          pluginRoot: "/p/u",
          pluginDataDir: "/d/u",
          needsConfigBlocking: {
            missingKeys: ["API_KEY"],
            blockedSecretKeys: [],
            reason: "Missing required config: API_KEY",
          },
        },
      ],
    });

    const emittedEvents: AgentStreamEvent<AgentToolSet>[] = [];
    const runCall = async (toolName: string) =>
      await executeToolCalls({
        tools: {},
        toolCalls: [{ toolCallId: `call-${toolName}`, toolName, input: {} }],
        sessionId: "sess-1",
        turnId: "t1",
        stepId: "s1",
        messages: [],
        context: new AgentContext({
          sessionId: "sess-1",
          projectDirs: ["/workspace"],
          sessionDir: "/workspace",
          model: testModel(),
          sandbox,
        }),
        hooks,
        extensionApi: {},
        approvalPolicy: "unrestricted",
        decideToolApproval: () => ({ decision: "allow" }),
        write: (event) => {
          emittedEvents.push(event);
          return Promise.resolve();
        },
      });

    const outcomes: (string | undefined)[] = [];
    for (let i = 0; i < 4; i += 1) {
      const result = await runCall("bash");
      outcomes.push(result.outcomes[0]?.type);
    }
    const deniedEvent = emittedEvents.find(
      (e) => e.type === "tool.output-denied"
    );
    expect({ outcomes, guardCalls }).toStrictEqual({
      outcomes: ["denied", "denied", "denied", "denied"],
      guardCalls: 4,
    });
    expect(deniedEvent).toMatchObject({
      type: "tool.output-denied",
      extensions: {
        "plugin-hook": {
          kind: "guard-hook-error",
          canonicalId: "@acme/strict-guard",
          pluginName: "strict-guard",
          hookKey: "hook:strict",
          hookId: "strict",
          actions: ["rollback", "disable-hook", "disable-all-hooks"],
        },
      },
    });
    expect(JSON.stringify(deniedEvent)).not.toContain("secret-99999999");

    emittedEvents.length = 0;
    const cfgDenied = await runCall("read-file");
    expect({
      outcome: cfgDenied.outcomes[0]?.type,
      hasSignal: signals.some((s) => s.kind === "plugin-hook-guard-failure"),
      deniedExt: emittedEvents.find((e) => e.type === "tool.output-denied"),
    }).toMatchObject({
      outcome: "denied",
      hasSignal: true,
      deniedExt: {
        extensions: {
          "plugin-hook": {
            kind: "needs-config-blocking",
            canonicalId: "@acme/unconfigured-guard",
            hookKey: "hook:needs-cfg",
            actions: ["rollback", "disable-hook", "disable-all-hooks"],
          },
        },
      },
    });

    hooksEnabled = false;
    const afterKill = await hooks.emitAsyncHooks(
      "pre_tool_call",
      {
        sessionId: "sess-1",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c-after",
        toolName: "bash",
        input: {},
        messages: [],
      },
      {}
    );
    expect(afterKill).toStrictEqual([]);
  });

  test("skips PostToolUse on denied calls and accumulates concurrent fail-open failures without race loss", async () => {
    const seen: string[] = [];
    const sandbox = createFakeSandbox({
      execFile: async (_file, args) => {
        seen.push(args[0]!);
        await Promise.resolve();
        return {
          exitCode: 1,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const { hooks, extension } = await setupExtension({
      sandbox,
      entries: [
        {
          canonicalId: "@acme/race",
          pluginName: "race",
          scope: "operator",
          hookKey: "hook:flaky",
          event: "PreToolUse",
          pluginRoot: "/p",
          pluginDataDir: "/d",
          handler: { id: "flaky", command: "node", args: ["pre"] },
        },
        {
          canonicalId: "@acme/race",
          pluginName: "race",
          scope: "operator",
          hookKey: "hook:flaky",
          event: "PostToolUse",
          pluginRoot: "/p",
          pluginDataDir: "/d",
          handler: { id: "flaky", command: "node", args: ["post"] },
        },
      ],
    });

    await Promise.all(
      [1, 2, 3].map((n) =>
        hooks.emitAsyncHooks(
          "pre_tool_call",
          {
            sessionId: "sess-1",
            turnId: "t1",
            stepId: "s1",
            toolCallId: `c${n}`,
            toolName: "read-file",
            input: {},
            messages: [],
          },
          {}
        )
      )
    );

    await hooks.emitAsyncHooks(
      "post_tool_call",
      {
        sessionId: "sess-1",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c-denied",
        toolName: "read-file",
        input: {},
        messages: [],
        outcome: "denied",
        durationMs: 1,
      },
      {}
    );

    expect({
      seen,
      statuses: extension.getRuntimeStatuses().map((s) => ({
        event: s.event,
        consecutiveFailures: s.consecutiveFailures,
        muted: s.muted,
      })),
    }).toStrictEqual({
      seen: ["pre", "pre", "pre"],
      statuses: [
        { event: "PreToolUse", consecutiveFailures: 3, muted: true },
        { event: "PostToolUse", consecutiveFailures: 0, muted: false },
      ],
    });
  });

  test("truncates stdin large fields at 64 KB with truncated: true and runs Stop asynchronously via Extension Task only on done", async () => {
    const seenPayloads: Record<string, unknown>[] = [];
    let releaseStop: (() => void) | undefined;
    const stopFinished = new Promise<void>((resolve) => {
      releaseStop = resolve;
    });

    const sandbox = createFakeSandbox({
      execFile: async (_file, args, options) => {
        if (options.stdin !== undefined) {
          seenPayloads.push(JSON.parse(String(options.stdin)));
        }
        if (args[0] === "stop") {
          await stopFinished;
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

    const { hooks, tasks } = await setupExtension({
      sandbox,
      entries: [
        {
          canonicalId: "@acme/obs",
          pluginName: "obs",
          scope: "operator",
          hookKey: "hook:pre",
          event: "PreToolUse",
          pluginRoot: "/p/o",
          pluginDataDir: "/d/o",
          handler: { command: "node", args: ["pre"] },
        },
        {
          canonicalId: "@acme/obs",
          pluginName: "obs",
          scope: "operator",
          hookKey: "hook:stop",
          event: "Stop",
          pluginRoot: "/p/o",
          pluginDataDir: "/d/o",
          handler: { command: "node", args: ["stop"] },
        },
      ],
    });

    await hooks.emitAsyncHooks(
      "pre_tool_call",
      {
        sessionId: "sess-1",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c1",
        toolName: "write-file",
        input: { content: "x".repeat(80_000) },
        messages: [],
      },
      {}
    );

    expect(seenPayloads[0]?.truncated).toBeTruthy();
    expect(
      Buffer.byteLength(JSON.stringify(seenPayloads[0]?.tool_input), "utf-8")
    ).toBeLessThanOrEqual(65_536 + 128);

    await hooks.emit(
      "turn_end",
      {
        sessionId: "sess-1",
        status: "wait_review",
        userText: "hi",
        assistantText: "waiting",
      },
      {}
    );
    expect(seenPayloads).toHaveLength(1);

    await hooks.emit(
      "turn_end",
      {
        sessionId: "sess-1",
        status: "done",
        userText: "hello user",
        assistantText: "final answer",
      },
      {}
    );
    expect(seenPayloads).toHaveLength(2);
    expect(seenPayloads[1]).toMatchObject({
      event: "Stop",
      user_prompt: "hello user",
      assistant_reply: "final answer",
    });

    releaseStop?.();
    await tasks.whenIdle();
  });

  test("built-in subagents inherit PreToolUse/PostToolUse hooks with session_kind: 'subagent' and do not fire SessionStart/UserPromptSubmit/Stop", async () => {
    const seenEvents: {
      event: string;
      sessionId: string;
      sessionKind: string;
    }[] = [];
    const sandbox = createFakeSandbox({
      execFile: (_file, _args, options) => {
        const payload = JSON.parse(String(options.stdin)) as {
          event: string;
          session_id: string;
          session_kind: string;
        };
        seenEvents.push({
          event: payload.event,
          sessionId: payload.session_id,
          sessionKind: payload.session_kind,
        });
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          aborted: false,
          durationMs: 1,
        };
      },
    });

    const parent = new Agent({
      name: "main",
      sessionId: "parent-1",
      approvalPolicy: "edit",
      context: new AgentContext({
        sessionId: "parent-1",
        sessionKind: "main",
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

    await parent.extensions.add(
      new PluginHookExtension({
        entries: [
          allEventEntryFor("SessionStart"),
          allEventEntryFor("UserPromptSubmit"),
          allEventEntryFor("PreToolUse"),
          allEventEntryFor("PostToolUse"),
          allEventEntryFor("Stop"),
        ],
      })
    );

    const child = buildSubagent(subagentHostOf(parent), {
      definition: SUBAGENT_DEFINITIONS[0]!,
      sessionId: "child-1",
      turns: [],
      store: {} as unknown as AgentStore,
    });

    await child.hooks.emitAsyncHooks(
      "session_start",
      {
        sessionId: "child-1",
        sessionKind: "subagent",
        approvalPolicy: "edit",
        projectDir: "/workspace",
        isPostCompaction: false,
      },
      {}
    );
    await child.hooks.emitAsyncHooks(
      "user_prompt",
      {
        sessionId: "child-1",
        sessionKind: "subagent",
        approvalPolicy: "edit",
        projectDir: "/workspace",
        turnId: "t1",
        userPrompt: "subtask",
      },
      {}
    );
    await child.hooks.emitAsyncHooks(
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
    await child.hooks.emitAsyncHooks(
      "post_tool_call",
      {
        sessionId: "child-1",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c1",
        toolName: "read-file",
        input: { path: "a.txt" },
        messages: [],
        outcome: "result",
        output: { content: "hi" },
        durationMs: 2,
      },
      {}
    );
    await child.hooks.emit(
      "turn_end",
      {
        sessionId: "child-1",
        status: "done",
        userText: "subtask",
        assistantText: "done",
      },
      {}
    );

    expect(seenEvents).toStrictEqual([
      { event: "PreToolUse", sessionId: "child-1", sessionKind: "subagent" },
      { event: "PostToolUse", sessionId: "child-1", sessionKind: "subagent" },
    ]);
  });
});
