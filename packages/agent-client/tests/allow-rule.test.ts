import { describe, expect, test } from "vitest";

import {
  allowRuleKey,
  allowRuleSchema,
  isAllShellRule,
  normalizeCommandText,
  readApprovalRequestDescriptor,
} from "../src/allow-rule";

describe(normalizeCommandText, () => {
  test("removes padding around one command", () => {
    expect(normalizeCommandText("  pnpm test  ")).toBe("pnpm test");
    expect(normalizeCommandText("\n pnpm test \n")).toBe("pnpm test");
  });
});

describe("the command rule schema", () => {
  test("stores the canonical command text", () => {
    const parsed = allowRuleSchema.parse({
      kind: "command",
      tool: "bash",
      command: "  pnpm test  ",
      cwd: "/repo",
    });

    expect(parsed).toStrictEqual({
      kind: "command",
      tool: "bash",
      command: "pnpm test",
      cwd: "/repo",
    });
  });

  test("rejects a command that is only padding", () => {
    const parsed = allowRuleSchema.safeParse({
      kind: "command",
      tool: "bash",
      command: "   ",
      cwd: "/repo",
    });

    expect(parsed.success).toBeFalsy();
  });
});

describe(isAllShellRule, () => {
  test("is true only for a shell tool rule", () => {
    expect(isAllShellRule({ kind: "tool", toolName: "bash" })).toBeTruthy();
    expect(
      isAllShellRule({ kind: "tool", toolName: "powershell" })
    ).toBeTruthy();
    expect(isAllShellRule({ kind: "tool", toolName: "read-file" })).toBeFalsy();
    expect(
      isAllShellRule({
        kind: "command",
        tool: "bash",
        command: "pnpm test",
        cwd: "/repo",
      })
    ).toBeFalsy();
  });
});

describe(readApprovalRequestDescriptor, () => {
  test("drops a shell tool trust, which no approval card offers", () => {
    const descriptor = readApprovalRequestDescriptor({
      suggestion: {
        rule: { kind: "tool", toolName: "bash" },
        persistentScope: "project",
      },
    });

    expect(descriptor).toBeUndefined();
  });

  test("keeps a tool rule that is not a shell trust", () => {
    const descriptor = readApprovalRequestDescriptor({
      suggestion: {
        rule: { kind: "tool", toolName: "read-file" },
        persistentScope: "bot",
      },
    });

    expect(descriptor?.suggestion).toStrictEqual({
      rule: { kind: "tool", toolName: "read-file" },
      persistentScope: "bot",
    });
  });

  test("drops a malformed suggestion but keeps a judge escalation", () => {
    const descriptor = readApprovalRequestDescriptor({
      suggestion: { rule: { kind: "command" }, persistentScope: "project" },
      judgeEscalation: "error",
    });

    expect(descriptor).toStrictEqual({ judgeEscalation: "error" });
  });
});

describe("MCP allow rule identity and key", () => {
  test("parses optional serverIdentity and transportDigest and separates keys by identity", () => {
    const legacy = allowRuleSchema.parse({
      kind: "mcp",
      serverName: "github",
      toolName: "github__create_issue",
    });
    const hostBound = allowRuleSchema.parse({
      kind: "mcp",
      serverName: "github",
      toolName: "github__create_issue",
      serverIdentity: "host:gh-1",
      transportDigest: "abcd1234",
    });
    const pluginBound = allowRuleSchema.parse({
      kind: "mcp",
      serverName: "github",
      toolName: "github__create_issue",
      serverIdentity: "install:p-1:github",
      transportDigest: "abcd1234",
    });

    expect(allowRuleKey(legacy)).not.toBe(allowRuleKey(hostBound));
    expect(allowRuleKey(hostBound)).not.toBe(allowRuleKey(pluginBound));
  });
});
