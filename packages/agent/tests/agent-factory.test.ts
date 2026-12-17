import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AllowRule, InboxItem } from "@workspace/agent-client";
import { tool } from "ai";
import type { Tool } from "ai";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { createSessionAgent } from "../src/agent-factory.js";
import { AgentSession } from "../src/agent-session.js";
import { resolvePolicy } from "../src/compaction/policy.js";
import { Capabilities } from "../src/extensions/capabilities.js";
import type {
  AutomationToolsPort,
  BotToolsPort,
} from "../src/extensions/capabilities.js";
import { renderSections } from "../src/extensions/manager.js";
import type { ExtensionAPI } from "../src/extensions/types.js";
import { Extension } from "../src/extensions/types.js";
import type { ToolCallHookEvent } from "../src/hooks-manager.js";
import type { NoticeWriter } from "../src/inbox/notice-writer.js";
import type { CompactionStrategy } from "../src/kernel/compaction-strategy.js";
import type { AgentStore } from "../src/storage/index.js";
import type { TimerStore } from "../src/timers/types.js";
import { evaluateToolApproval } from "../src/tool-approval.js";
import { catalogEntries } from "../src/tool-catalog/catalog.js";
import { testModel, testResolveModel } from "./helpers/model-target.js";
import { testSandbox } from "./helpers/sandbox.js";
import { unusedSubagents } from "./helpers/unused-subagents.js";

/**
 * The project directory every agent in this file runs in.
 *
 * The suggestion repeats the directory the sandbox resolved, so the fixture and
 * the assertions read one value.
 */
const PROJECT_DIR = realpathSync(mkdtempSync(join(tmpdir(), "agent-factory-")));
const SESSION_DIR = join(PROJECT_DIR, "session-1");

const makeAgent = (
  options: Partial<Parameters<typeof createSessionAgent>[0]> = {}
) =>
  createSessionAgent({
    sessionId: "session-1",
    store: {} as AgentStore,
    session: new AgentSession({ turns: [] }),
    model: { ref: testModel() },
    resolveModel: testResolveModel,
    projectDirs: [PROJECT_DIR],
    sessionDir: SESSION_DIR,
    sandbox: testSandbox(PROJECT_DIR, SESSION_DIR),
    // The subagent tool group is on by default; these tests never start a
    // child, so a factory that refuses to run keeps the assembly honest.
    subagentFactory: unusedSubagents(),
    ...options,
  });

const markerTool = (): Tool =>
  tool({
    description: "Marks the host extension.",
    inputSchema: z.object({}),
    execute: () => ({ ok: true }),
  });

/** 一个没有内容的定时器存储面：这里只关心工具是否注册。 */
const idleTimerStore = (): TimerStore => ({
  insertTimer: () => Promise.reject(new Error("not used")),
  listTimers: () => Promise.resolve([]),
  cancelTimer: () => Promise.resolve(false),
  fireDueTimers: () => Promise.resolve([]),
  timerCounts: () => Promise.resolve({ pending: 0 }),
});

/** 一个只注册工具的宿主扩展。 */
class HostExtension extends Extension {
  init(api: ExtensionAPI): void {
    api.tool("host-tool", markerTool());
  }
}

/** 一个常驻工具加一个只进目录的宿主扩展。 */
class DeferredExtension extends Extension {
  init(api: ExtensionAPI): void {
    api.tool("resident-tool", markerTool());
    api.tool("hidden-tool", markerTool(), { exposure: "deferred" });
  }
}

const approvalRequest = (
  toolName: string,
  input: unknown = {}
): ToolCallHookEvent => ({
  sessionId: "session-1",
  turnId: "turn-1",
  stepId: "step-1",
  toolCallId: "call-1",
  toolName,
  input,
  messages: [],
});

const decide = async (
  agent: Awaited<ReturnType<typeof createSessionAgent>>,
  toolName: string,
  input: unknown = {}
) =>
  await evaluateToolApproval(
    agent.toolApprovalPattern,
    approvalRequest(toolName, input)
  );

describe("the approval notice in the prompt", () => {
  test("a read-only session tells the model what it refuses", async () => {
    const agent = await makeAgent({ approvalPolicy: "readonly" });
    const rendered = renderSections(agent.context.instructionsSections);

    expect(rendered).toContain(
      "This session refuses writes to disk and shell commands"
    );
  });
});

describe("a memory-dreaming assembly", () => {
  test("mounts CompactionExtension and host extensions without built-in workspace tools", async () => {
    const agent = await makeAgent({ purpose: "memory-dreaming" });

    expect(agent.tools.bash).toBeUndefined();
    expect(agent.tools["read-file"]).toBeUndefined();
    expect(agent.tools["create-subagent"]).toBeUndefined();
    expect(agent.extensions.capability(Capabilities.compaction)).toBeDefined();
    expect(agent.instructions).toBe("");
  });
});

describe("the notice writer a session is assembled with", () => {
  test("is the one the host handed over, not a second one made here", async () => {
    // A notice nobody can queue: this test is about which writer arrives, not
    // what it does.
    const nothing = undefined as InboxItem | undefined;
    const notices: NoticeWriter = {
      write: () => Promise.resolve(nothing),
      canDeliver: () => false,
      resetBudget: () => {},
    };

    const agent = await makeAgent({ notices });

    expect(agent.extensions.capability(Capabilities.notices)).toBe(notices);
  });
});

describe(createSessionAgent, () => {
  test("refuses a subagent tool group with no factory", async () => {
    await expect(
      createSessionAgent({
        sessionId: "session-1",
        store: {} as AgentStore,
        session: new AgentSession({ turns: [] }),
        model: { ref: testModel() },
        resolveModel: testResolveModel,
        projectDirs: [PROJECT_DIR],
        sessionDir: SESSION_DIR,
        sandbox: testSandbox(PROJECT_DIR, SESSION_DIR),
      })
    ).rejects.toThrow("subagentFactory");
  });

  test("mounts only the compaction extension for a compaction assembly", async () => {
    const agent = await makeAgent({
      purpose: "compaction",
      enabledToolGroups: { subagent: false },
    });

    // No turn tools, no catalog, no title: a summary needs none of them.
    expect(Object.keys(agent.tools)).toStrictEqual([]);
    expect(agent.extensions.capability(Capabilities.compaction)).toBeDefined();
    expect(
      agent.extensions.capability(Capabilities.catalogUnavailable)
    ).toBeUndefined();
    expect(agent.context.instructionsSections).toStrictEqual([]);

    await agent.dispose();
  });

  test("keeps the host extensions in a compaction assembly", async () => {
    const agent = await makeAgent({
      purpose: "compaction",
      enabledToolGroups: { subagent: false },
      extensions: [new HostExtension({ id: "host" })],
    });

    expect(Object.keys(agent.tools)).toStrictEqual(["host-tool"]);

    await agent.dispose();
  });

  test("assembles without a factory when the subagent group is off", async () => {
    const agent = await createSessionAgent({
      sessionId: "session-1",
      store: {} as AgentStore,
      session: new AgentSession({ turns: [] }),
      model: { ref: testModel() },
      resolveModel: testResolveModel,
      projectDirs: [PROJECT_DIR],
      sessionDir: SESSION_DIR,
      sandbox: testSandbox(PROJECT_DIR, SESSION_DIR),
      enabledToolGroups: { subagent: false },
    });

    expect(agent.tools["create-subagent"]).toBeUndefined();
    await agent.dispose();
  });

  test("registers the default tool extensions", async () => {
    const agent = await makeAgent();

    expect(Object.keys(agent.tools)).toStrictEqual(
      expect.arrayContaining([
        "read-file",
        "write-file",
        "web-fetch",
        "create-subagent",
        "list-agents",
        "send-message",
        "stop-agent",
        "questionnaire",
      ])
    );

    // Default edit passes workspace writes; questionnaires still ask.
    await expect(
      decide(agent, "write-file", { path: "notes.md" })
    ).resolves.toStrictEqual({
      decision: "allow",
    });
    await expect(
      decide(agent, "edit-file", { path: "notes.md" })
    ).resolves.toStrictEqual({
      decision: "allow",
    });
    await expect(decide(agent, "delete-file")).resolves.toStrictEqual({
      decision: "ask",
    });
    await expect(decide(agent, "questionnaire")).resolves.toStrictEqual({
      decision: "ask",
    });
  });

  test("registers the timer tools only when the session has timers", async () => {
    const without = await makeAgent();
    expect(Object.keys(without.tools)).not.toContain("timer-set");

    const withTimers = await makeAgent({ timers: idleTimerStore() });

    expect(Object.keys(withTimers.tools)).toStrictEqual(
      expect.arrayContaining(["timer-set", "timer-list", "timer-cancel"])
    );
  });

  test("registers host rules for its own tools", async () => {
    const agent = await makeAgent({
      toolApprovalPattern: ({ toolName }) =>
        toolName === "host-tool" ? { decision: "deny" } : undefined,
    });

    await expect(decide(agent, "host-tool")).resolves.toStrictEqual({
      decision: "deny",
    });
    await expect(decide(agent, "read-file")).resolves.toStrictEqual({
      decision: "allow",
    });
  });

  test("adds host extensions after the defaults", async () => {
    const agent = await makeAgent({
      extensions: [new HostExtension({ id: "host" })],
    });

    expect(agent.tools["host-tool"]).toBeDefined();
  });

  test("keeps a deferred tool registered but out of the declared set", async () => {
    const agent = await makeAgent({
      extensions: [new DeferredExtension({ id: "host" })],
    });

    // 注册照旧：转调要按名字找到它。
    expect(agent.tools["hidden-tool"]).toBeDefined();
    expect(agent.toolExposure.get("hidden-tool")).toBe("deferred");
    // 目录读的是同一份注册信息，所以宿主扩展后注册的工具也在里面。
    expect(
      catalogEntries(agent.tools, agent.toolExposure).map((entry) => entry.name)
    ).toStrictEqual(["hidden-tool"]);
  });

  test("registers the two catalog tools and the paragraph that points at them", async () => {
    const agent = await makeAgent();

    // 两个常驻工具由目录扩展自己注册。
    expect(agent.tools["search-tools"]).toBeDefined();
    expect(agent.tools["call-tool"]).toBeDefined();
    // 没有目录条目时这个片段什么都不加；别的片段照常写自己的段落。
    expect(agent.extensions.renderInstructions("base")).not.toContain(
      "## Tool catalog"
    );
  });

  test("names the server in the paragraph once it has hidden tools", async () => {
    const agent = await makeAgent({
      extensions: [new DeferredExtension({ id: "host" })],
    });

    expect(agent.extensions.renderInstructions("base")).toContain(
      "## Tool catalog"
    );
  });

  test("provides the default compaction strategy", async () => {
    const agent = await makeAgent();
    const strategy = agent.extensions.capability(Capabilities.compaction);

    expect(strategy).toBeDefined();
    // 窗口来自上下文：没有配置窗口时自动压缩关闭，而不是猜一个阈值。
    expect(strategy?.policy().thresholdTokens).toBeUndefined();
    expect(
      strategy?.policy({ contextWindow: 100_000 }).thresholdTokens
    ).toBeGreaterThan(0);
  });

  test("lets a host extension replace the compaction strategy", async () => {
    const custom: CompactionStrategy = {
      policy: () => resolvePolicy({ overrides: { auto: false } }),
      summarize: () => {
        throw new Error("not used");
      },
    };

    class CompactExtension extends Extension {
      init(api: ExtensionAPI): void {
        api.provide(Capabilities.compaction, custom, { override: true });
      }
    }

    const agent = await makeAgent({
      extensions: [new CompactExtension({ id: "host-compaction" })],
    });

    expect(agent.extensions.capability(Capabilities.compaction)).toBe(custom);
  });

  test("releases the extensions when setup fails", async () => {
    let disposed = false;

    class GoodExtension extends Extension {
      dispose(): void {
        disposed = true;
      }
    }

    class BrokenExtension extends Extension {
      init(): void {
        throw new Error("boom");
      }
    }

    await expect(
      makeAgent({
        extensions: [
          new GoodExtension({ id: "good" }),
          new BrokenExtension({ id: "broken" }),
        ],
      })
    ).rejects.toThrow("boom");

    // 已经注册的扩展在装配失败时也要收掉，半成品 agent 不留在内存里。
    expect(disposed).toBeTruthy();
  });
});

describe("approval policy", () => {
  test("edit approves workspace edits, asks commands/external writes, and asks the interview", async () => {
    const agent = await makeAgent({ approvalPolicy: "edit" });

    await expect(
      decide(agent, "write-file", { path: "notes.md" })
    ).resolves.toStrictEqual({
      decision: "allow",
    });
    await expect(
      decide(agent, "write-file", { path: ".git/hooks/pre-commit" })
    ).resolves.toMatchObject({ decision: "ask" });
    await expect(
      decide(agent, "bash", { command: "pnpm test" })
    ).resolves.toMatchObject({
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: {
            kind: "command",
            tool: "bash",
            command: "pnpm test",
            cwd: PROJECT_DIR,
          },
        },
      },
    });
    await expect(decide(agent, "questionnaire")).resolves.toStrictEqual({
      decision: "ask",
    });
    await expect(decide(agent, "read-file")).resolves.toStrictEqual({
      decision: "allow",
    });
  });

  test("allow rules outrank edit ask but never override readonly refusal", async () => {
    const allowBash = {
      kind: "command" as const,
      tool: "bash" as const,
      command: "pnpm test",
      cwd: PROJECT_DIR,
    };

    const editAgent = await makeAgent({
      approvalPolicy: "edit",
      allowRules: [allowBash],
    });
    await expect(
      decide(editAgent, "bash", { command: "pnpm test" })
    ).resolves.toStrictEqual({ decision: "allow" });
    await expect(
      decide(editAgent, "bash", { command: "pnpm test packages/agent" })
    ).resolves.toMatchObject({ decision: "ask" });

    const readonlyAgent = await makeAgent({
      approvalPolicy: "readonly",
      allowRules: [allowBash],
    });
    await expect(
      decide(readonlyAgent, "bash", { command: "pnpm test" })
    ).resolves.toStrictEqual({
      decision: "deny",
      reason: "This session's approval policy refuses shell commands.",
    });
  });

  test("fails closed to ask when the approval engine throws", async () => {
    const throwingRule = {
      get kind(): never {
        throw new Error("boom");
      },
    } as unknown as AllowRule;
    const agent = await makeAgent({ allowRules: [throwingRule] });

    await expect(
      decide(agent, "bash", { command: "echo hi" })
    ).resolves.toMatchObject({
      decision: "ask",
      reason: "The approval engine failed, so this call needs your review.",
    });
  });

  test("read-only denies a mutation and a command", async () => {
    const agent = await makeAgent({ approvalPolicy: "readonly" });

    await expect(decide(agent, "write-file")).resolves.toStrictEqual({
      decision: "deny",
      reason: "This session's approval policy refuses writes to disk.",
    });
    await expect(decide(agent, "bash")).resolves.toStrictEqual({
      decision: "deny",
      reason: "This session's approval policy refuses shell commands.",
    });
    await expect(decide(agent, "read-file")).resolves.toBeUndefined();
  });

  test("unrestricted relaxes the host's ask but not its denial", async () => {
    const agent = await makeAgent({
      approvalPolicy: "unrestricted",
      toolApprovalPattern: ({ toolName }) => {
        if (toolName === "host-ask") {
          return { decision: "ask" };
        }

        return toolName === "host-deny"
          ? { decision: "deny", reason: "blocked" }
          : undefined;
      },
    });

    await expect(decide(agent, "host-ask")).resolves.toStrictEqual({
      decision: "allow",
    });
    await expect(decide(agent, "host-deny")).resolves.toStrictEqual({
      decision: "deny",
      reason: "blocked",
    });
  });

  test("spawning a subagent is not an interview", async () => {
    const agent = await makeAgent();

    await expect(decide(agent, "create-subagent")).resolves.toStrictEqual({
      decision: "allow",
    });
  });

  test("unrestricted closes the host's ask for a destructive tool", async () => {
    const destructive = "mcp__linear__delete_issue";
    const agent = await makeAgent({
      approvalPolicy: "unrestricted",
      toolApprovalPattern: ({ toolName }) =>
        toolName === destructive ? { decision: "ask" } : undefined,
      resolveApprovalClass: ({ toolName }) =>
        toolName === destructive ? "mutate" : "unknown",
    });

    // The policy leads where it speaks: "never ask" also covers a tool the
    // server itself calls destructive. A refusal would still stand.
    await expect(decide(agent, destructive)).resolves.toStrictEqual({
      decision: "allow",
    });
  });

  test("a read-only session refuses a call the host allowed", async () => {
    const agent = await makeAgent({
      approvalPolicy: "readonly",
      toolApprovalPattern: ({ toolName }) =>
        toolName === "write-file" ? { decision: "allow" } : undefined,
    });

    await expect(decide(agent, "write-file")).resolves.toStrictEqual({
      decision: "deny",
      reason: "This session's approval policy refuses writes to disk.",
    });
  });
});

/** A Bot management port that refuses everything: these cases only register tools. */
const refusingBots = (): BotToolsPort => ({
  list: () => Promise.reject(new Error("not used")),
  get: () => Promise.reject(new Error("not used")),
  create: () => Promise.reject(new Error("not used")),
  update: () => Promise.reject(new Error("not used")),
});

describe("the Bot management tool group", () => {
  test("registers the four tools and their guidance when the host supplies the port", async () => {
    const agent = await makeAgent({
      bots: refusingBots(),
      enabledToolGroups: { bots: true },
    });
    const names = Object.keys(agent.tools);

    expect(names).toStrictEqual(
      expect.arrayContaining([
        "list-bots",
        "get-bot",
        "create-bot",
        "update-bot",
      ])
    );
    expect(
      agent.context.instructionsSections.some(
        (section) => section.id === "bots-tools:guidance"
      )
    ).toBeTruthy();
  });

  test("registers nothing when the host supplies no port", async () => {
    const agent = await makeAgent({ enabledToolGroups: { bots: true } });

    expect(Object.hasOwn(agent.tools, "list-bots")).toBeFalsy();
    expect(
      agent.context.instructionsSections.some(
        (section) => section.id === "bots-tools:guidance"
      )
    ).toBeFalsy();
  });

  test("a Subagent never gets the tools, even with the group on and a port", async () => {
    const agent = await makeAgent({
      role: "subagent",
      bots: refusingBots(),
      enabledToolGroups: { bots: true },
    });

    expect(Object.hasOwn(agent.tools, "list-bots")).toBeFalsy();
    expect(Object.hasOwn(agent.tools, "update-bot")).toBeFalsy();
    expect(agent.instructions).not.toContain("## Bot management");
  });
});

/** An Automation management port that refuses everything: these cases only register tools. */
const refusingAutomations = (): AutomationToolsPort => ({
  list: () => Promise.reject(new Error("not used")),
  create: () => Promise.reject(new Error("not used")),
  update: () => Promise.reject(new Error("not used")),
  delete: () => Promise.reject(new Error("not used")),
});

describe("the Automation tool group", () => {
  test("registers the four tools and their guidance on a main session", async () => {
    const agent = await makeAgent({
      automations: refusingAutomations(),
      enabledToolGroups: { automations: true },
    });

    expect(Object.keys(agent.tools)).toStrictEqual(
      expect.arrayContaining([
        "automation-create",
        "automation-list",
        "automation-update",
        "automation-delete",
      ])
    );
    expect(
      agent.context.instructionsSections.some(
        (section) => section.id === "automations-tools:guidance"
      )
    ).toBeTruthy();
  });

  test("registers nothing when the group is off", async () => {
    const agent = await makeAgent({
      automations: refusingAutomations(),
      enabledToolGroups: { automations: false },
    });

    expect(Object.hasOwn(agent.tools, "automation-create")).toBeFalsy();
    expect(agent.instructions).not.toContain("## Automations");
  });

  test("a Subagent never gets the tools, even with the group on and a port", async () => {
    const agent = await makeAgent({
      role: "subagent",
      automations: refusingAutomations(),
      enabledToolGroups: { automations: true },
    });

    expect(Object.hasOwn(agent.tools, "automation-create")).toBeFalsy();
    expect(Object.hasOwn(agent.tools, "automation-list")).toBeFalsy();
    expect(agent.instructions).not.toContain("## Automations");
  });
});

describe("enabledToolGroups", () => {
  test("omits disabled files, web, timers, and subagent tools and subagent prompt", async () => {
    const agent = await makeAgent({
      timers: idleTimerStore(),
      instructions: "Custom persona",
      enabledToolGroups: {
        files: false,
        web: false,
        timers: false,
        subagent: false,
      },
    });

    const names = Object.keys(agent.tools);
    expect(names).not.toContain("read-file");
    expect(names).not.toContain("web-fetch");
    expect(names).not.toContain("timer-set");
    expect(names).not.toContain("create-subagent");
    expect(agent.instructions).toBe("Custom persona");
  });

  test("omits jobs when shell is disabled or jobs is disabled, while keeping core tools", async () => {
    const noShell = await makeAgent({
      enabledToolGroups: { shell: false, jobs: true },
    });
    expect(noShell.tools.bash).toBeUndefined();
    expect(noShell.tools["job-output"]).toBeUndefined();
    expect(noShell.context.jobs).toBeUndefined();
    expect(noShell.tools.questionnaire).toBeDefined();
    expect(noShell.tools["search-tools"]).toBeDefined();
  });
});
