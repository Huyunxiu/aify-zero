import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AllowRule, ApprovalPolicy } from "@workspace/agent-client";
import { APPROVAL_POLICIES } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import type {
  ApprovalAdapter,
  ApprovalPatternOptions,
  ToolApprovalPattern,
} from "../../src/approval/index.js";
import { createApprovalPattern } from "../../src/approval/index.js";
import type { ToolCallHookEvent } from "../../src/hooks-manager.js";
import type { ModelGateway } from "../../src/kernel/model-gateway.js";
import { testModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import { scriptedGateway, usage } from "../helpers/scripted-gateway.js";

const PROJECT = realpathSync(mkdtempSync(join(tmpdir(), "approval-decision-")));
const SESSION_DIR = join(PROJECT, "session-1");
const sandbox = testSandbox(PROJECT, SESSION_DIR);

const WRITES_REFUSED = "This session's approval policy refuses writes to disk.";
const SHELL_REFUSED = "This session's approval policy refuses shell commands.";

const request = (toolName: string, input: unknown = {}): ToolCallHookEvent => ({
  sessionId: "session-1",
  turnId: "turn-1",
  stepId: "step-1",
  toolCallId: "call-1",
  toolName,
  input,
  messages: [],
});

const unusedGateway: ModelGateway = scriptedGateway();

function judgeGateway(answer: string): ReturnType<typeof scriptedGateway> {
  return scriptedGateway({
    async generateText(_ref, judgeRequest) {
      const text = answer;
      const output = await judgeRequest.output?.parseCompleteOutput(
        { text },
        {
          response: { id: "r1", timestamp: new Date(0), modelId: "m1" },
          usage: usage(),
          finishReason: "stop",
        }
      );
      return {
        text,
        usage: usage(),
        finishReason: "stop",
        ...(output === undefined ? {} : { output }),
      };
    },
  });
}

function build(
  options: Partial<ApprovalPatternOptions> & { policy: ApprovalPolicy }
): ToolApprovalPattern {
  return createApprovalPattern({
    sandbox,
    projectDirs: [PROJECT],
    allowRules: [],
    persistentRuleScope: "project",
    gateway: unusedGateway,
    resolveJudgeModel: () => testModel(),
    ...options,
  });
}

describe("approval pattern precedence", () => {
  test("asks for a questionnaire under every policy, before a host refusal or an Allow Rule", async () => {
    const questionnaireRule: AllowRule = {
      kind: "tool",
      toolName: "questionnaire",
    };

    for (const policy of APPROVAL_POLICIES) {
      const decide = build({
        policy,
        adapter: { decide: () => ({ decision: "deny", reason: "host" }) },
        allowRules: [questionnaireRule],
      });

      await expect(decide(request("questionnaire"))).resolves.toStrictEqual({
        decision: "ask",
      });
    }
  });

  test("keeps a host refusal over every policy and every Allow Rule", async () => {
    for (const policy of APPROVAL_POLICIES) {
      const decide = build({
        policy,
        adapter: {
          decide: (req) =>
            req.toolName === "bash"
              ? { decision: "deny", reason: "host" }
              : undefined,
        },
        allowRules: [{ kind: "tool", toolName: "bash" }],
      });

      await expect(
        decide(request("bash", { command: "pnpm test" }))
      ).resolves.toStrictEqual({
        decision: "deny",
        reason: "host",
      });
    }
  });

  test("a host ask is closed by unrestricted, kept by read-only and edit, and sent to the judge by auto", async () => {
    const hostAsk: ApprovalAdapter = {
      decide: () => ({ decision: "ask" }),
    };

    await expect(
      build({ policy: "unrestricted", adapter: hostAsk })(request("host-tool"))
    ).resolves.toStrictEqual({ decision: "allow" });

    const hostAskVerdict = {
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: { kind: "tool", toolName: "host-tool" },
          persistentScope: "project",
        },
      },
    };
    await expect(
      build({ policy: "readonly", adapter: hostAsk })(request("host-tool"))
    ).resolves.toStrictEqual(hostAskVerdict);
    await expect(
      build({ policy: "edit", adapter: hostAsk })(request("host-tool"))
    ).resolves.toStrictEqual(hostAskVerdict);

    const gateway = judgeGateway(
      JSON.stringify({ decision: "allow", reason: "Safe host Tool." })
    );
    await expect(
      build({ policy: "auto", adapter: hostAsk, gateway })(request("host-tool"))
    ).resolves.toStrictEqual({ decision: "allow" });
    expect(gateway.generateCalls).toHaveLength(1);
  });

  test("a host allow stands over an edit ask", async () => {
    const decide = build({
      policy: "edit",
      adapter: {
        decide: (req) =>
          req.toolName === "host-tool" ? { decision: "allow" } : undefined,
      },
    });

    await expect(decide(request("host-tool"))).resolves.toStrictEqual({
      decision: "allow",
    });
  });

  test("read-only refuses mutations and commands, before Allow Rules and host allows", async () => {
    const hostAllow: ApprovalAdapter = {
      decide: () => ({ decision: "allow" }),
    };

    for (const adapter of [undefined, hostAllow]) {
      const decide = build({
        policy: "readonly",
        ...(adapter === undefined ? {} : { adapter }),
        allowRules: [
          { kind: "tool", toolName: "automation-create" },
          { kind: "command", tool: "bash", command: "pnpm test", cwd: PROJECT },
        ],
      });

      for (const toolName of [
        "write-file",
        "edit-file",
        "delete-file",
        "create-bot",
        "update-bot",
        "automation-create",
        "automation-update",
        "automation-delete",
      ]) {
        await expect(decide(request(toolName))).resolves.toStrictEqual({
          decision: "deny",
          reason: WRITES_REFUSED,
        });
      }

      for (const toolName of ["bash", "powershell"]) {
        await expect(decide(request(toolName))).resolves.toStrictEqual({
          decision: "deny",
          reason: SHELL_REFUSED,
        });
      }
    }
  });

  test("read-only lets a matching Allow Rule pass a class it does not refuse before a host ask", async () => {
    const hostAsk: ApprovalAdapter = { decide: () => ({ decision: "ask" }) };
    const withoutRule = build({ policy: "readonly", adapter: hostAsk });
    await expect(withoutRule(request("unknown-tool"))).resolves.toStrictEqual({
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: { kind: "tool", toolName: "unknown-tool" },
          persistentScope: "project",
        },
      },
    });

    const withRule = build({
      policy: "readonly",
      adapter: hostAsk,
      allowRules: [{ kind: "tool", toolName: "unknown-tool" }],
    });
    await expect(withRule(request("unknown-tool"))).resolves.toStrictEqual({
      decision: "allow",
    });

    const hostAllow = build({
      policy: "readonly",
      adapter: { decide: () => ({ decision: "allow" }) },
    });
    await expect(hostAllow(request("web-fetch"))).resolves.toStrictEqual({
      decision: "allow",
    });
  });

  test("read-only keeps reads, Memory Tools, coordination Tools, and the Automation list usable", async () => {
    const decide = build({ policy: "readonly" });

    for (const toolName of [
      "read-file",
      "glob",
      "grep",
      "list-bots",
      "get-bot",
      "present-deliverable",
      "load-skill",
      "search-tools",
      "automation-list",
      "call-tool",
      "web-fetch",
      "memory-list",
      "memory-read",
      "memory-write",
      "memory-edit",
      "memory-delete",
      "search-transcripts",
      "read-transcript",
      "timer-list",
      "timer-set",
      "timer-cancel",
      "job-list",
      "job-output",
      "job-kill",
      "list-agents",
      "create-subagent",
      "send-message",
      "stop-agent",
    ]) {
      await expect(decide(request(toolName))).resolves.toBeUndefined();
    }
  });

  test("unrestricted allows every non-interact call and closes a host ask", async () => {
    const decide = build({
      policy: "unrestricted",
      adapter: { decide: () => ({ decision: "ask" }) },
    });

    for (const toolName of [
      "bash",
      "write-file",
      "edit-file",
      "automation-create",
      "automation-update",
      "automation-delete",
      "web-fetch",
      "unknown-tool",
    ]) {
      await expect(decide(request(toolName))).resolves.toStrictEqual({
        decision: "allow",
      });
    }
  });
});

describe("edit and auto policy behavior", () => {
  test("edit allows reads, Memory Tools, coordination Tools, and workspace edits on the Fast Path", async () => {
    const decide = build({ policy: "edit" });

    for (const toolName of [
      "read-file",
      "glob",
      "grep",
      "list-bots",
      "get-bot",
      "present-deliverable",
      "load-skill",
      "search-tools",
      "automation-list",
      "memory-list",
      "memory-read",
      "memory-write",
      "memory-edit",
      "memory-delete",
      "search-transcripts",
      "read-transcript",
      "timer-list",
      "timer-set",
      "timer-cancel",
      "job-list",
      "job-output",
      "job-kill",
      "list-agents",
      "create-subagent",
      "send-message",
      "stop-agent",
    ]) {
      await expect(decide(request(toolName))).resolves.toStrictEqual({
        decision: "allow",
      });
    }

    for (const [toolName, input] of [
      ["write-file", { path: "notes.md" }],
      ["edit-file", { path: "notes.md" }],
      ["write-file", { path: "nested/new.txt" }],
    ] as const) {
      await expect(decide(request(toolName, input))).resolves.toStrictEqual({
        decision: "allow",
      });
    }
  });

  test("edit asks outside the Fast Path and attaches the Allow Rule suggestion when one exists", async () => {
    const decide = build({ policy: "edit" });

    await expect(
      decide(request("bash", { command: "pnpm test" }))
    ).resolves.toStrictEqual({
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: {
            kind: "command",
            tool: "bash",
            command: "pnpm test",
            cwd: PROJECT,
          },
          persistentScope: "project",
        },
      },
    });

    await expect(
      decide(request("write-file", { path: ".git/hooks/pre-commit" }))
    ).resolves.toStrictEqual({ decision: "ask" });

    await expect(
      decide(request("write-file", { path: "../escape.txt" }))
    ).resolves.toMatchObject({
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: { kind: "path", tool: "write-file" },
          persistentScope: "project",
        },
      },
    });

    await expect(
      decide(request("delete-file", { path: "notes.md" }))
    ).resolves.toMatchObject({
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: { kind: "path", tool: "delete-file", dir: PROJECT },
        },
      },
    });

    await expect(
      decide(request("web-fetch", { url: "https://example.com/path" }))
    ).resolves.toMatchObject({
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: { kind: "host", tool: "web-fetch", host: "example.com" },
        },
      },
    });

    for (const toolName of [
      "automation-create",
      "automation-update",
      "automation-delete",
      "create-bot",
      "unknown-tool",
    ]) {
      await expect(decide(request(toolName))).resolves.toStrictEqual({
        decision: "ask",
        descriptor: {
          suggestion: {
            rule: { kind: "tool", toolName },
            persistentScope: "project",
          },
        },
      });
    }
  });

  test("an Allow Rule passes edit and auto, and never overrides a read-only refusal", async () => {
    const allowBash: AllowRule = {
      kind: "command",
      tool: "bash",
      command: "pnpm test",
      cwd: PROJECT,
    };

    for (const policy of ["edit", "auto"] as const) {
      const decide = build({ policy, allowRules: [allowBash] });
      await expect(
        decide(request("bash", { command: "pnpm test" }))
      ).resolves.toStrictEqual({ decision: "allow" });
    }

    const edit = build({ policy: "edit", allowRules: [allowBash] });
    await expect(
      edit(request("bash", { command: "pnpm test packages/agent" }))
    ).resolves.toMatchObject({ decision: "ask" });

    const readonly = build({ policy: "readonly", allowRules: [allowBash] });
    await expect(
      readonly(request("bash", { command: "pnpm test" }))
    ).resolves.toStrictEqual({
      decision: "deny",
      reason: SHELL_REFUSED,
    });

    const trustAllShell = build({
      policy: "edit",
      allowRules: [{ kind: "tool", toolName: "bash" }],
    });
    await expect(
      trustAllShell(request("bash", { command: "rm -rf build" }))
    ).resolves.toStrictEqual({ decision: "allow" });
  });

  test("auto passes the Fast Path and Allow Rules without calling the judge", async () => {
    const gateway = scriptedGateway();
    const decide = build({
      policy: "auto",
      gateway,
      allowRules: [
        { kind: "command", tool: "bash", command: "pnpm test", cwd: PROJECT },
      ],
    });

    for (const [toolName, input] of [
      ["read-file", {}],
      ["write-file", { path: "notes.md" }],
      ["edit-file", { path: "notes.md" }],
      ["memory-write", {}],
      ["timer-list", {}],
      ["create-subagent", {}],
      ["automation-list", {}],
      ["bash", { command: "pnpm test" }],
    ] as const) {
      await expect(decide(request(toolName, input))).resolves.toStrictEqual({
        decision: "allow",
      });
    }

    expect(gateway.generateCalls).toHaveLength(0);
  });

  test("auto accepts a host allow outside the Fast Path and Allow Rules without calling the judge", async () => {
    const gateway = scriptedGateway();
    const decide = build({
      policy: "auto",
      gateway,
      adapter: {
        decide: (req) =>
          req.toolName === "host-tool" ? { decision: "allow" } : undefined,
      },
    });

    await expect(decide(request("host-tool"))).resolves.toStrictEqual({
      decision: "allow",
    });
    expect(gateway.generateCalls).toHaveLength(0);
  });

  test("auto sends calls outside the Fast Path and Allow Rules to the Approval Judge", async () => {
    const gateway = judgeGateway(
      JSON.stringify({ decision: "allow", reason: "Runs the project tests." })
    );
    const decide = build({ policy: "auto", gateway });

    await expect(
      decide(request("bash", { command: "pnpm test" }))
    ).resolves.toStrictEqual({ decision: "allow" });
    expect(gateway.generateCalls).toHaveLength(1);
    expect(gateway.generateCalls[0]?.request.prompt).toContain("Tool: bash");
  });

  test("auto sends every automation write outside the Fast Path to the judge", async () => {
    const gateway = judgeGateway(
      JSON.stringify({
        decision: "allow",
        reason: "Manages the Bot's own Automations.",
      })
    );
    const decide = build({ policy: "auto", gateway });

    for (const toolName of [
      "automation-create",
      "automation-update",
      "automation-delete",
    ]) {
      await expect(decide(request(toolName))).resolves.toStrictEqual({
        decision: "allow",
      });
    }

    expect(gateway.generateCalls).toHaveLength(3);
  });

  test("auto applies the judge's refusal and fails closed when the judge is unavailable", async () => {
    const denying = judgeGateway(
      JSON.stringify({ decision: "deny", reason: "Deletes build output." })
    );
    await expect(
      build({ policy: "auto", gateway: denying })(
        request("bash", { command: "rm -rf build" })
      )
    ).resolves.toStrictEqual({
      decision: "deny",
      reason: "Blocked by auto approval: Deletes build output.",
    });

    const failing = scriptedGateway({
      generateText: () => Promise.reject(new Error("judge down")),
    });
    await expect(
      build({ policy: "auto", gateway: failing })(
        request("bash", { command: "pnpm test" })
      )
    ).resolves.toMatchObject({
      decision: "ask",
      reason: "Auto approval judge unavailable: judge down",
      descriptor: {
        judgeEscalation: "error",
        suggestion: {
          rule: {
            kind: "command",
            tool: "bash",
            command: "pnpm test",
            cwd: PROJECT,
          },
        },
      },
    });
  });

  test("fails closed to ask when a rule throws inside the approval engine", async () => {
    const throwingRule = {
      get kind(): never {
        throw new Error("boom");
      },
    } as unknown as AllowRule;
    const decide = build({ policy: "edit", allowRules: [throwingRule] });

    await expect(
      decide(request("bash", { command: "echo hi" }))
    ).resolves.toStrictEqual({
      decision: "ask",
      reason: "The approval engine failed, so this call needs your review.",
    });

    const throwingAdapter = build({
      policy: "edit",
      adapter: {
        classifyTool: () => {
          throw new Error("boom");
        },
      },
    });
    await expect(throwingAdapter(request("read-file"))).resolves.toStrictEqual({
      decision: "ask",
      reason: "The approval engine failed, so this call needs your review.",
    });
  });
});

describe("the host adapter seam", () => {
  test("reads the adapter's class for host-owned Tools and falls back to the built-in table", async () => {
    const adapter: ApprovalAdapter = {
      classifyTool: (toolName) =>
        toolName.startsWith("mcp__") ? "mutate" : undefined,
      serverInfo: (toolName) =>
        toolName.startsWith("mcp__") ? { name: "linear" } : undefined,
      decide: (req) =>
        req.toolName.startsWith("mcp__") ? { decision: "ask" } : undefined,
    };

    const readonly = build({ policy: "readonly", adapter });
    await expect(
      readonly(request("mcp__linear__delete_issue"))
    ).resolves.toStrictEqual({
      decision: "deny",
      reason: WRITES_REFUSED,
    });
    await expect(readonly(request("read-file"))).resolves.toBeUndefined();

    const edit = build({ policy: "edit", adapter });
    await expect(
      edit(request("mcp__linear__delete_issue"))
    ).resolves.toMatchObject({
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: {
            kind: "mcp",
            toolName: "mcp__linear__delete_issue",
            serverName: "linear",
          },
        },
      },
    });
  });

  test("an MCP Allow Rule matches the adapter's server name and origin", async () => {
    const adapter: ApprovalAdapter = {
      classifyTool: (toolName) =>
        toolName === "linear__delete_issue" ? "mutate" : undefined,
      serverInfo: (toolName) =>
        toolName.startsWith("linear__")
          ? { name: "linear", origin: "host" }
          : undefined,
      decide: (req) =>
        req.toolName === "linear__delete_issue"
          ? { decision: "ask" }
          : undefined,
    };
    const rule: AllowRule = {
      kind: "mcp",
      toolName: "linear__delete_issue",
      serverName: "linear",
    };

    const edit = build({ policy: "edit", adapter, allowRules: [rule] });
    await expect(edit(request("linear__delete_issue"))).resolves.toStrictEqual({
      decision: "allow",
    });

    const auto = build({ policy: "auto", adapter, allowRules: [rule] });
    await expect(auto(request("linear__delete_issue"))).resolves.toStrictEqual({
      decision: "allow",
    });

    const otherServer = build({
      policy: "edit",
      adapter: { ...adapter, serverInfo: () => ({ name: "github" }) },
      allowRules: [rule],
    });
    await expect(
      otherServer(request("linear__delete_issue"))
    ).resolves.toMatchObject({
      decision: "ask",
      descriptor: {
        suggestion: {
          rule: {
            kind: "mcp",
            toolName: "linear__delete_issue",
            serverName: "github",
          },
        },
      },
    });

    const readonly = build({ policy: "readonly", adapter, allowRules: [rule] });
    await expect(
      readonly(request("linear__delete_issue"))
    ).resolves.toStrictEqual({
      decision: "deny",
      reason: WRITES_REFUSED,
    });
  });

  test("a host rule that throws abstains from the decision", async () => {
    const decide = build({
      policy: "unrestricted",
      adapter: {
        decide: () => {
          throw new Error("host failed");
        },
      },
    });

    await expect(decide(request("host-tool"))).resolves.toStrictEqual({
      decision: "allow",
    });
  });
});
