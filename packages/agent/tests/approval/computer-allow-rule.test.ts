import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AllowRule } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { createApprovalPattern } from "../../src/approval/index.js";
import type { ToolCallHookEvent } from "../../src/hooks-manager.js";
import { testModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import { scriptedGateway } from "../helpers/scripted-gateway.js";

const WORKSPACE = realpathSync(
  mkdtempSync(join(tmpdir(), "approval-computer-"))
);
const SESSION_DIR = join(WORKSPACE, "session-1");
const sandbox = testSandbox(WORKSPACE, SESSION_DIR);

const call = (toolName: string, input: unknown): ToolCallHookEvent => ({
  sessionId: "session-1",
  turnId: "turn-1",
  stepId: "step-1",
  toolCallId: "call-1",
  toolName,
  input,
  messages: [],
});

describe("computer-scoped Bot Allow Rules", () => {
  test("command rule granted on one computer matches that computer and never matches another", async () => {
    const linuxRule: AllowRule = {
      kind: "command",
      tool: "bash",
      command: "ls -la",
      cwd: WORKSPACE,
      computerId: "comp-linux",
    };

    const onLinux = createApprovalPattern({
      policy: "edit",
      sandbox,
      projectDirs: [WORKSPACE],
      computerId: "comp-linux",
      allowRules: [linuxRule],
      persistentRuleScope: "bot",
      gateway: scriptedGateway(),
      resolveJudgeModel: () => testModel(),
    });
    const onMac = createApprovalPattern({
      policy: "edit",
      sandbox,
      projectDirs: [WORKSPACE],
      computerId: "comp-mac",
      allowRules: [linuxRule],
      persistentRuleScope: "bot",
      gateway: scriptedGateway(),
      resolveJudgeModel: () => testModel(),
    });

    await expect(
      onLinux(call("bash", { command: "ls -la", workdir: WORKSPACE }))
    ).resolves.toStrictEqual({ decision: "allow" });

    const macDecision = await onMac(
      call("bash", { command: "ls -la", workdir: WORKSPACE })
    );
    expect(macDecision).toStrictEqual({
      decision: "ask",
      descriptor: {
        suggestion: {
          persistentScope: "bot",
          rule: {
            kind: "command",
            tool: "bash",
            command: "ls -la",
            cwd: WORKSPACE,
            computerId: "comp-mac",
          },
        },
      },
    });
  });

  test("path rule granted on one computer matches that computer and never matches another", async () => {
    const outsideDir = realpathSync(
      mkdtempSync(join(tmpdir(), "approval-outside-"))
    );
    const outsideFile = join(outsideDir, "notes.txt");
    const linuxPathRule: AllowRule = {
      kind: "path",
      tool: "write-file",
      dir: outsideDir,
      computerId: "comp-linux",
    };

    const onLinux = createApprovalPattern({
      policy: "edit",
      sandbox,
      projectDirs: [WORKSPACE],
      computerId: "comp-linux",
      allowRules: [linuxPathRule],
      persistentRuleScope: "bot",
      gateway: scriptedGateway(),
      resolveJudgeModel: () => testModel(),
    });
    const onLocal = createApprovalPattern({
      policy: "edit",
      sandbox,
      projectDirs: [WORKSPACE],
      computerId: "local",
      allowRules: [linuxPathRule],
      persistentRuleScope: "bot",
      gateway: scriptedGateway(),
      resolveJudgeModel: () => testModel(),
    });

    await expect(
      onLinux(call("write-file", { path: outsideFile, content: "ok" }))
    ).resolves.toStrictEqual({ decision: "allow" });

    const localDecision = await onLocal(
      call("write-file", { path: outsideFile, content: "ok" })
    );
    expect(localDecision).toStrictEqual({
      decision: "ask",
      descriptor: {
        suggestion: {
          persistentScope: "bot",
          rule: {
            kind: "path",
            tool: "write-file",
            dir: outsideDir,
            computerId: "local",
          },
        },
      },
    });
  });
});
