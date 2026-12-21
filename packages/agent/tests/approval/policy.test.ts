import { APPROVAL_POLICIES } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import {
  renderApprovalNotice,
  strictestApprovalPolicy,
} from "../../src/approval/index.js";

describe(strictestApprovalPolicy, () => {
  test("the stricter policy wins in either argument order", () => {
    expect(strictestApprovalPolicy("unrestricted", "auto")).toBe("auto");
    expect(strictestApprovalPolicy("auto", "unrestricted")).toBe("auto");
    expect(strictestApprovalPolicy("auto", "edit")).toBe("edit");
    expect(strictestApprovalPolicy("edit", "auto")).toBe("edit");
    expect(strictestApprovalPolicy("edit", "readonly")).toBe("readonly");
  });

  test("readonly wins over edit and unrestricted in either argument order", () => {
    expect(strictestApprovalPolicy("readonly", "edit")).toBe("readonly");
    expect(strictestApprovalPolicy("unrestricted", "readonly")).toBe(
      "readonly"
    );
    expect(strictestApprovalPolicy("readonly", "unrestricted")).toBe(
      "readonly"
    );
  });

  test("the same policy on both sides is that policy", () => {
    for (const policy of APPROVAL_POLICIES) {
      expect(strictestApprovalPolicy(policy, policy)).toBe(policy);
    }
  });
});

describe(renderApprovalNotice, () => {
  test("names the classes a read-only session refuses", () => {
    const notice = renderApprovalNotice("readonly");

    expect(notice).toContain(
      "This session refuses writes to disk and shell commands before the call runs."
    );
    expect(notice).toContain(
      "When a call is refused, tell the user what stopped it."
    );
    expect(notice).toContain(
      "Reads, searches, and the questionnaire still work."
    );
  });

  test("drops the questionnaire promise when a subagent reads the notice", () => {
    const notice = renderApprovalNotice("readonly", { subagent: true });

    expect(notice).toContain("Reads and searches still work.");
    expect(notice).not.toContain("questionnaire");
  });

  test("says nothing about a session that refuses nothing", () => {
    expect(renderApprovalNotice("edit")).toBeUndefined();
    expect(renderApprovalNotice("auto")).toBeUndefined();
    expect(renderApprovalNotice("unrestricted")).toBeUndefined();
  });
});
