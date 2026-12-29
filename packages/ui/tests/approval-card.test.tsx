import type { ApprovalRequestDescriptor } from "@workspace/agent-client";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import {
  ApprovalCard,
  approvalPayloadOf,
  approvalReply,
  approvalRows,
  rowForDigit,
} from "../src/blocks/approval/approval-card";
import { i18n } from "../src/i18n";

const commandDescriptor = (
  persistentScope: "project" | "bot"
): ApprovalRequestDescriptor => ({
  suggestion: {
    rule: {
      kind: "command",
      tool: "bash",
      command: "git status",
      cwd: "/repo",
    },
    persistentScope,
  },
});

const draw = (
  props: Partial<React.ComponentProps<typeof ApprovalCard>> = {}
): string =>
  renderToStaticMarkup(
    <ApprovalCard onRespond={vi.fn<() => void>()} toolName="bash" {...props} />
  );

describe(approvalRows, () => {
  test("lists the actions in the order the card draws them", () => {
    expect(approvalRows(commandDescriptor("project"))).toStrictEqual([
      { kind: "once" },
      { kind: "session" },
      { kind: "persistent", scope: "project" },
      { kind: "deny" },
    ]);
  });

  test("keeps only approve once and deny without a suggestion", () => {
    expect(approvalRows()).toStrictEqual([{ kind: "once" }, { kind: "deny" }]);
  });

  test("never offers the all-shell trust", () => {
    expect(
      approvalRows({
        suggestion: {
          rule: { kind: "tool", toolName: "bash" },
          persistentScope: "project",
        },
      })
    ).toStrictEqual([{ kind: "once" }, { kind: "deny" }]);
  });
});

describe(rowForDigit, () => {
  test("names the row a digit points at", () => {
    expect(rowForDigit("1", 4)).toBe(0);
    expect(rowForDigit("4", 4)).toBe(3);
  });

  test("ignores a digit the card has no row for", () => {
    expect(rowForDigit("0", 4)).toBeNull();
    expect(rowForDigit("5", 4)).toBeNull();
    expect(rowForDigit("3", 2)).toBeNull();
  });

  test("ignores a key that is not a digit", () => {
    expect(rowForDigit("Enter", 4)).toBeNull();
    expect(rowForDigit("a", 4)).toBeNull();
  });
});

describe(approvalPayloadOf, () => {
  test("shows a command rule with the directory it runs in", () => {
    const payload = approvalPayloadOf(
      commandDescriptor("project"),
      { command: "git status" },
      i18n.t
    );

    expect(payload.text).toBe("git status");
    expect(payload.note).toBe("Runs in: /repo");
  });

  test("cuts a long command rule and says so", () => {
    const command = "x".repeat(2100);
    const payload = approvalPayloadOf(
      {
        suggestion: {
          rule: { kind: "command", tool: "bash", command, cwd: "/repo" },
          persistentScope: "project",
        },
      },
      { command },
      i18n.t
    );

    expect(payload.truncated).toBeTruthy();
    expect(payload.text.endsWith("…")).toBeTruthy();
    expect(payload.text.length).toBeLessThan(command.length);
    expect(payload.note).toBe("Runs in: /repo");
  });

  test("shows the input of a call the card can save no rule for", () => {
    const payload = approvalPayloadOf(undefined, { q: "step chain" }, i18n.t);

    expect(payload.text).toContain('"q": "step chain"');
    expect(payload.note).toBeUndefined();
  });
});

describe(ApprovalCard, () => {
  test("numbers one row per action, in order", () => {
    const html = draw({ descriptor: commandDescriptor("project") });

    expect(html).toContain(">1</span>");
    expect(html).toContain(">2</span>");
    expect(html).toContain(">3</span>");
    expect(html.match(/aria-keyshortcuts=/gu)).toHaveLength(3);
  });

  test("names each action in one short line", () => {
    const html = draw({ descriptor: commandDescriptor("project") });

    expect(html).toContain(">Allow once<");
    expect(html).toContain("Always allow this command in this session");
    expect(html).toContain("Always allow this command in this Project");
    expect(html).toContain('placeholder="No, tell the agent what to do"');
  });

  test("names the Bot when the rule saves to the Bot", () => {
    const html = draw({ descriptor: commandDescriptor("bot") });

    expect(html).toContain("Always allow this command in this Bot");
    expect(html).not.toContain("in this Project");
  });

  test("names the rule a suggestion carries", () => {
    const html = draw({
      descriptor: {
        suggestion: {
          rule: { kind: "path", tool: "edit-file", dir: "/repo/src" },
          persistentScope: "project",
        },
      },
    });

    expect(html).toContain(
      "&#x27;edit-file (/repo/src/**)&#x27; in this Project"
    );
  });

  test("asks a question about the tool", () => {
    expect(draw()).toContain("Allow this bash call?");
  });

  test("draws the input where it is the evidence", () => {
    const html = draw({
      payload: { note: "Runs in: /repo", text: "git status" },
    });

    expect(html).toContain("git status");
    expect(html).toContain("Runs in: /repo");
  });

  test("draws no input where the body already shows it", () => {
    expect(draw()).not.toContain("<pre");
  });

  test("marks an input the card cut", () => {
    const html = draw({ payload: { text: "git status", truncated: true } });

    expect(html).toContain("This call carries more input than the card shows.");
  });

  test("repeats the reason the host gave", () => {
    expect(draw({ requestReason: "This command deletes files." })).toContain(
      "This command deletes files."
    );
  });

  test("states the granted scope after the answer", () => {
    const html = draw({
      approved: true,
      outcome: { allowRuleScope: "session" },
    });

    expect(html).toContain("Approved");
    expect(html).toContain("This session");
    expect(html).not.toContain("Allow once");
  });

  test("locks every answer while the answer is in flight", () => {
    const html = draw({
      descriptor: commandDescriptor("project"),
      disabled: true,
    });

    expect(html.match(/<button[^>]*disabled/gu) ?? []).toHaveLength(3);
    expect(html).toContain('disabled=""');
  });

  test("keeps the reason of a denial", () => {
    const html = draw({ approved: false, reason: "use the staging branch" });

    expect(html).toContain("Denied");
    expect(html).toContain("use the staging branch");
  });
});

describe(approvalReply, () => {
  test("sends the session action with a session scope and the persistent one with its own scope", () => {
    expect(approvalReply({ action: "approve-once" })).toStrictEqual({
      approved: true,
    });
    expect(approvalReply({ action: "approve-session-rule" })).toStrictEqual({
      approved: true,
      answer: { allowRuleScope: "session" },
    });
    expect(
      approvalReply({
        action: "approve-persistent-rule",
        persistentScope: "project",
      })
    ).toStrictEqual({ approved: true, answer: { allowRuleScope: "project" } });
    expect(
      approvalReply({
        action: "approve-persistent-rule",
        persistentScope: "bot",
      })
    ).toStrictEqual({ approved: true, answer: { allowRuleScope: "bot" } });
  });

  test("carries the guidance on a deny and nothing else", () => {
    expect(
      approvalReply({ action: "deny", reason: "  use the staging branch  " })
    ).toStrictEqual({
      approved: false,
      answer: { reason: "use the staging branch" },
    });
    expect(approvalReply({ action: "deny" })).toStrictEqual({
      approved: false,
    });
    expect(approvalReply({ action: "deny", reason: "   " })).toStrictEqual({
      approved: false,
    });
  });
});
