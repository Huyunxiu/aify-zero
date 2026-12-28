import { describe, expect, test } from "vitest";

import {
  isJobNoticeText,
  isSubagentNoticeText,
  isTimerNoticeText,
  jobNoticeHead,
  readJobNoticeCommand,
  readNoticeStatus,
  readSubagentNoticeInterruptReason,
  readSubagentNoticeReport,
  readSubagentNoticeRole,
  splitLegacyRunGuardParagraph,
  subagentNoticeHead,
} from "../src/notice";

describe("the notice text format", () => {
  test("builds and reads a job head", () => {
    const head = `${jobNoticeHead({
      command: "pnpm build",
      id: "bash-1",
      kind: "bash",
    })} [status: completed, exit code: 0]`;

    expect(head).toBe(
      "background job bash-1 (bash: pnpm build) finished [status: completed, exit code: 0]"
    );
    expect(readJobNoticeCommand(head)).toBe("pnpm build");
    expect(readNoticeStatus(head)).toBe("completed");
  });

  test("reads a job status only after finished", () => {
    const head = `${jobNoticeHead({
      command: "echo [status: failed]",
      id: "bash-1",
      kind: "bash",
    })} [status: completed]`;

    expect(readNoticeStatus(head)).toBe("completed");
  });

  test("builds and reads a subagent head and report", () => {
    const text = `${subagentNoticeHead({
      name: "AGENT-1",
      role: "explore",
      status: "done",
    })}\n\nThe router is ready.`;

    expect(readNoticeStatus(text)).toBe("done");
    expect(readSubagentNoticeReport(text)).toBe("The router is ready.");
  });

  test("reads the role that names a subagent notice", () => {
    const head = subagentNoticeHead({
      name: "AGENT-1",
      role: "delegated Bot Reviewer",
      status: "done",
    });

    expect(readSubagentNoticeRole(head)).toBe("delegated Bot Reviewer");
  });

  test("does not read a status word from a report", () => {
    const text = `${subagentNoticeHead({
      name: "AGENT-1",
      role: "explore",
      status: "done",
    })}\n\n[status: failed] settled: failed`;

    expect(readNoticeStatus(text)).toBe("done");
  });

  test("keeps a timer fired when its note quotes another status", () => {
    const text =
      "timer timer-1 fired. You set it 5 minutes ago: [status: failed] settled: failed. Continue the work it was set for.";

    expect(isTimerNoticeText(text)).toBeTruthy();
    expect(readNoticeStatus(text)).toBe("fired");
  });

  test("carries a Run Guard reason beside the settled status", () => {
    const text = `${subagentNoticeHead({
      name: "AGENT-1",
      role: "explore",
      status: "interrupted",
      interruptReason: "step_fuse",
    })}\n\nPartial report.`;

    expect(readNoticeStatus(text)).toBe("interrupted");
    expect(readSubagentNoticeInterruptReason(text.split("\n")[0] ?? "")).toBe(
      "step_fuse"
    );
    expect(readSubagentNoticeRole(text.split("\n")[0] ?? "")).toBe("explore");
    expect(readSubagentNoticeReport(text)).toBe("Partial report.");
  });

  test("splits a pre-marker Run Guard paragraph from the report", () => {
    expect(
      splitLegacyRunGuardParagraph(
        "Stopped by Run Guard (loop): Repeated the same tool call.\n\nThe child found two files."
      )
    ).toStrictEqual({
      reason: "loop",
      report: "The child found two files.",
    });
    expect(
      splitLegacyRunGuardParagraph(
        "Stopped by Run Guard.\n\nThe child found one file."
      )
    ).toStrictEqual({ report: "The child found one file." });
    expect(
      splitLegacyRunGuardParagraph("Stopped by Run Guard (budget).")
    ).toStrictEqual({ reason: "budget" });
    expect(
      splitLegacyRunGuardParagraph("Stopped by Run Guard is the report title.")
    ).toStrictEqual({ report: "Stopped by Run Guard is the report title." });
  });

  test("names each source from its own head", () => {
    expect(isJobNoticeText("background job bash-1 finished.")).toBeTruthy();
    expect(isSubagentNoticeText("subagent AGENT-1 settled: done")).toBeTruthy();
    expect(isTimerNoticeText("timer timer-1 fired.")).toBeTruthy();
    expect(
      isTimerNoticeText('automation "Nightly" fired (daily).')
    ).toBeTruthy();
  });
});
