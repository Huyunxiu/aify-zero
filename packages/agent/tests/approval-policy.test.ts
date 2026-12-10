import { APPROVAL_POLICIES } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import {
  policyAnswer,
  strictestApprovalPolicy,
} from "../src/approval-policy.js";

describe(policyAnswer, () => {
  test("the default has no static allow; the fast path decides", () => {
    expect(policyAnswer("edit", "mutate")).toBeUndefined();
    expect(policyAnswer("edit", "read")).toBeUndefined();
  });

  test("no policy asks before a change", () => {
    for (const policy of APPROVAL_POLICIES) {
      expect(policyAnswer(policy, "mutate")).not.toStrictEqual({
        decision: "ask",
      });
    }
  });

  test("no policy closes a questionnaire, full access included", () => {
    for (const policy of APPROVAL_POLICIES) {
      expect(policyAnswer(policy, "interact")).toStrictEqual({
        decision: "ask",
      });
    }
  });

  test("read-only refuses a mutation and a command, and says why", () => {
    expect(policyAnswer("readonly", "mutate")).toStrictEqual({
      decision: "deny",
      reason: "This session's approval policy refuses writes to disk.",
    });
    expect(policyAnswer("readonly", "exec")).toStrictEqual({
      decision: "deny",
      reason: "This session's approval policy refuses shell commands.",
    });
  });
});

describe(strictestApprovalPolicy, () => {
  test("readonly is stricter than edit, edit is stricter than auto, and auto is stricter than unrestricted", () => {
    expect(strictestApprovalPolicy("unrestricted", "auto")).toBe("auto");
    expect(strictestApprovalPolicy("auto", "edit")).toBe("edit");
    expect(strictestApprovalPolicy("edit", "readonly")).toBe("readonly");
    expect(strictestApprovalPolicy("unrestricted", "readonly")).toBe(
      "readonly"
    );
  });

  test("the same policy on both sides is that policy", () => {
    for (const policy of APPROVAL_POLICIES) {
      expect(strictestApprovalPolicy(policy, policy)).toBe(policy);
    }
  });
});
