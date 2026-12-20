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

  test("an ask stands over an allow", () => {
    expect(
      resolveToolStartDecision([{ decision: "allow" }, { decision: "ask" }])
    ).toStrictEqual({ decision: "ask" });
  });

  test("an allow is the answer when nothing refused or asked", () => {
    expect(
      resolveToolStartDecision([{ decision: "allow" }, { decision: "allow" }])
    ).toStrictEqual({ decision: "allow" });
  });
});

describe(resolveCallDecision, () => {
  test("an allow from the agent closes a hook's ask", () => {
    expect(
      resolveCallDecision([{ decision: "ask" }], { decision: "allow" })
    ).toStrictEqual({ decision: "allow" });
  });

  test("a refusal from either side stands", () => {
    expect(
      resolveCallDecision([{ decision: "deny", reason: "hook" }], {
        decision: "allow",
      })
    ).toStrictEqual({ decision: "deny", reason: "hook" });
    expect(
      resolveCallDecision([{ decision: "allow" }], { decision: "deny" })
    ).toStrictEqual({ decision: "deny" });
  });

  test("an abstaining agent leaves the hooks' answer", () => {
    expect(resolveCallDecision([{ decision: "ask" }])).toStrictEqual({
      decision: "ask",
    });
    expect(resolveCallDecision([])).toBeUndefined();
  });
});
