import { logger } from "@workspace/shared/logger";
import { describe, expect, test, vi } from "vitest";

import type {
  ToolApprovalDecision,
  ToolApprovalPattern,
} from "../../src/approval/index.js";
import {
  evaluateToolApproval,
  resolveCallDecision,
} from "../../src/approval/index.js";
import type { ToolCallHookEvent } from "../../src/hooks-manager.js";
import { resolveToolStartDecision } from "../../src/hooks-manager.js";

const DEFAULT_INPUT = { path: "notes.md" };

const request = (
  toolName = "write-file",
  input: unknown = DEFAULT_INPUT
): ToolCallHookEvent => ({
  sessionId: "session-1",
  turnId: "turn-1",
  stepId: "step-1",
  toolCallId: "call-1",
  toolName,
  input,
  messages: [],
});

/** An async refusal proves that the function can return a promise. */
const asyncDeny: ToolApprovalPattern = () =>
  Promise.resolve({ decision: "deny", reason: "blocked" });

describe(evaluateToolApproval, () => {
  test("has no opinion without a pattern", async () => {
    await expect(
      evaluateToolApproval(undefined, request())
    ).resolves.toBeUndefined();
  });

  test("asks the pattern about the call and returns its decision", async () => {
    const pattern = vi.fn<(event: ToolCallHookEvent) => ToolApprovalDecision>(
      (event) =>
        event.toolName === "write-file" ? { decision: "ask" } : undefined
    );

    await expect(
      evaluateToolApproval(pattern, request())
    ).resolves.toStrictEqual({ decision: "ask" });
    expect(pattern).toHaveBeenCalledWith(request());
  });

  test("awaits an async pattern", async () => {
    await expect(
      evaluateToolApproval(asyncDeny, request())
    ).resolves.toStrictEqual({ decision: "deny", reason: "blocked" });
  });

  test("treats null as no opinion", async () => {
    await expect(
      evaluateToolApproval(() => null, request())
    ).resolves.toBeUndefined();
  });

  test("treats a pattern that throws as no opinion", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    try {
      await expect(
        evaluateToolApproval(() => {
          throw new Error("boom");
        }, request())
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });
});

describe(resolveToolStartDecision, () => {
  test("abstains when nobody had an opinion", () => {
    expect(resolveToolStartDecision([])).toBeUndefined();
  });

  test("keeps the first refusal whatever else was said", () => {
    expect(
      resolveToolStartDecision([
        { decision: "allow" },
        { decision: "deny", reason: "blocked" },
        { decision: "ask" },
      ])
    ).toStrictEqual({ decision: "deny", reason: "blocked" });
  });

  test("an ask stands over an allow and keeps reason and descriptor", () => {
    const suggestion = {
      rule: { kind: "tool" as const, toolName: "bash" },
      persistentScope: "bot" as const,
    };
    expect(
      resolveToolStartDecision([
        { decision: "allow" },
        {
          decision: "ask",
          reason: "requires operator confirmation",
          descriptor: { suggestion },
        },
      ])
    ).toStrictEqual({
      decision: "ask",
      reason: "requires operator confirmation",
      descriptor: { suggestion },
    });
  });

  test("an allow is the answer when nothing refused or asked", () => {
    expect(
      resolveToolStartDecision([{ decision: "allow" }, { decision: "allow" }])
    ).toStrictEqual({ decision: "allow" });
  });
});

describe(resolveCallDecision, () => {
  test("a hook ask escalates an agent allow under readonly, edit, auto, and default policy without adding Allow Rule suggestions", () => {
    const hookAsk = { decision: "ask" as const, reason: "guard check" };
    for (const policy of ["readonly", "edit", "auto", undefined] as const) {
      expect(
        resolveCallDecision(
          [hookAsk],
          { decision: "allow" },
          policy === undefined ? undefined : { policy }
        )
      ).toStrictEqual(hookAsk);
    }
  });

  test("only unrestricted closes a hook ask when policy allows, without weakening a session ask", () => {
    expect(
      resolveCallDecision(
        [{ decision: "ask", reason: "guard check" }],
        { decision: "allow" },
        { policy: "unrestricted" }
      )
    ).toStrictEqual({ decision: "allow" });
    expect(
      resolveCallDecision(
        [{ decision: "ask", reason: "guard check" }],
        { decision: "ask", reason: "questionnaire" },
        { policy: "unrestricted" }
      )
    ).toStrictEqual({ decision: "ask", reason: "questionnaire" });
  });

  test("when both policy and hook ask, preserves policy Allow Rule suggestion and hook reason", () => {
    const suggestion = {
      rule: { kind: "tool" as const, toolName: "bash" },
      persistentScope: "bot" as const,
    };
    expect(
      resolveCallDecision(
        [{ decision: "ask", reason: "guard check" }],
        { decision: "ask", descriptor: { suggestion } },
        { policy: "edit" }
      )
    ).toStrictEqual({
      decision: "ask",
      reason: "guard check",
      descriptor: { suggestion },
    });
  });

  test("a refusal from either side stands even under unrestricted", () => {
    expect(
      resolveCallDecision(
        [{ decision: "deny", reason: "hook" }],
        { decision: "allow" },
        { policy: "unrestricted" }
      )
    ).toStrictEqual({ decision: "deny", reason: "hook" });
    expect(
      resolveCallDecision(
        [{ decision: "allow" }],
        { decision: "deny", reason: "readonly" },
        { policy: "readonly" }
      )
    ).toStrictEqual({ decision: "deny", reason: "readonly" });
  });

  test("an abstaining agent leaves the hooks' answer", () => {
    expect(resolveCallDecision([{ decision: "ask" }])).toStrictEqual({
      decision: "ask",
    });
    expect(resolveCallDecision([])).toBeUndefined();
  });
});
