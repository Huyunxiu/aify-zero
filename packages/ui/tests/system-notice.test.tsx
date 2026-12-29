import type {
  AgentUserPart,
  AgentUserTurn,
  StepSource,
} from "@workspace/agent-client";
import {
  JOB_NOTICE_STEP_SOURCE,
  SUBAGENT_NOTICE_STEP_SOURCE,
  TIMER_STEP_SOURCE,
} from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  NOTICE_INLINE_MAX_CHARS,
  SystemNotice,
} from "../src/blocks/transcript/system-notice";
import type { SystemNoticeLabelKey } from "../src/blocks/transcript/system-notice";
import { UserMessage } from "../src/blocks/transcript/user-message";
import { i18n } from "../src/i18n";

const textPart = (text: string): AgentUserPart => ({
  createdAt: 1,
  text,
  type: "text",
});

const noticeTurn = (text: string, source?: StepSource): AgentUserTurn => {
  const step = {
    content: [textPart(text)],
    createdAt: 1,
    id: "step",
    status: "done" as const,
    type: "user" as const,
    ...(source === undefined ? {} : { source }),
  };

  return {
    content: [step],
    createdAt: 1,
    id: "turn",
    status: "done",
    type: "user",
  };
};

const renderNotice = (
  text: string,
  labelKey: SystemNoticeLabelKey = "jobNotice.marker"
): string =>
  renderToStaticMarkup(
    <SystemNotice labelKey={labelKey} parts={[textPart(text)]} />
  );

const SHORT_NOTICE =
  "background job bash-6f1c2a9d4e07 (bash: pnpm test) finished [status: completed, exit code: 0].";

const FAILED_NOTICE =
  "background job bash-9c4d1e7a2f68 (bash: pnpm lint) finished [status: failed, exit code: 1]. Read its output with job-output.";

const OUTPUT_NOTICE = `background job bash-2b7e41c9f0a3 (bash: pnpm build) finished [status: completed, exit code: 0].\nOutput:\nbuild line one\nbuild line two`;

describe("the system notice", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("draws a short job notice as a command, not a machine head", () => {
    const html = renderNotice(SHORT_NOTICE);

    expect(html).toContain('role="note"');
    expect(html).not.toContain("<button");
    expect(html).toContain("Job finished");
    expect(html).toContain("pnpm test");
    expect(html).not.toContain("background job");
  });

  test("draws a notice with output as a button that keeps the output in the dialog", () => {
    const html = renderNotice(OUTPUT_NOTICE);

    expect(html).toContain("<button");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('role="note"');
    expect(html).toContain("pnpm build");
    expect(html).not.toContain("build line one");
  });

  test("switches from note to button at the inline character limit", () => {
    const atLimit = renderNotice("x".repeat(NOTICE_INLINE_MAX_CHARS));
    const overLimit = renderNotice("x".repeat(NOTICE_INLINE_MAX_CHARS + 1));

    expect(atLimit).toContain('role="note"');
    expect(overLimit).toContain("<button");
  });

  test("keeps the failure word in red and out of a note with no output", () => {
    const html = renderNotice(FAILED_NOTICE);

    expect(html).toContain('role="note"');
    expect(html).toContain("text-destructive");
    expect(html).toContain("Failed");
    expect(html).toContain("pnpm lint");
    expect(html).not.toContain("background job");
  });

  test("keeps the failure word on the long button", () => {
    const html = renderNotice(`${FAILED_NOTICE}\nOutput:\nlint line`);

    expect(html).toContain("<button");
    expect(html).toContain("text-destructive");
    expect(html).toContain("Failed");
  });

  test("reads the status from the head, not from the report", () => {
    const html = renderNotice(
      `subagent AGENT-1 (explore) settled: done\n\n${"[status: failed] ".repeat(10)}`,
      "subagentNotice.marker"
    );

    expect(html).toContain("<button");
    expect(html).not.toContain("text-destructive");
    expect(html).not.toContain("Failed");
  });

  test("shows a short subagent notice as its report, not its settlement line", () => {
    const html = renderNotice(
      "subagent AGENT-1 (explore) settled: done\n\nThe router is in apps/server/src/router.ts.",
      "subagentNotice.marker"
    );

    expect(html).toContain('role="note"');
    expect(html).not.toContain("<button");
    expect(html).toContain("The router is in apps/server/src/router.ts.");
    expect(html).not.toContain("subagent ");
    expect(html).not.toContain("settled:");
  });

  test("names a Delegated Bot in a short subagent notice", () => {
    const html = renderNotice(
      "subagent AGENT-1 (delegated Bot Reviewer) settled: done\n\nThe answer is in notes.md.",
      "subagentNotice.marker"
    );

    expect(html).toContain('role="note"');
    expect(html).toContain("delegated Bot Reviewer");
    expect(html).toContain("The answer is in notes.md.");
    expect(html).not.toContain("settled:");
  });

  test("keeps a short timer notice as the sentence it was written as", () => {
    const html = renderNotice(
      "timer timer-1 fired. You set it 15 minutes ago: check the build. Continue the work it was set for.",
      "timerNotice.marker"
    );

    expect(html).toContain('role="note"');
    expect(html).toContain("check the build");
    expect(html).toContain("You set it 15 minutes ago");
  });

  test("keeps a timer's fired state when its note quotes another status", () => {
    const html = renderNotice(
      "timer timer-1 fired. You set it 5 minutes ago: [status: failed] settled: failed. Continue the work it was set for.",
      "timerNotice.marker"
    );

    expect(html).toContain('role="note"');
    expect(html).not.toContain("text-destructive");
    expect(html).not.toContain("Failed");
  });

  test("shows a long subagent report as its first line, not its settlement line", () => {
    const html = renderNotice(
      `subagent AGENT-1 (explore) settled: done\n\nThe router is in apps/server/src/router.ts.\n\n${"detail ".repeat(40)}`,
      "subagentNotice.marker"
    );

    expect(html).toContain("<button");
    expect(html).toContain("The router is in apps/server/src/router.ts.");
    expect(html).not.toContain("subagent ");
    expect(html).not.toContain("settled:");
  });

  test("marks a timed-out subagent as a failure", () => {
    const html = renderNotice(
      "subagent AGENT-1 (explore) settled: timed-out",
      "subagentNotice.marker"
    );

    expect(html).toContain("text-destructive");
    expect(html).toContain("Timed out");
  });

  test("gives a canceled subagent its own icon", () => {
    const html = renderNotice(
      "subagent AGENT-1 (explore) settled: canceled",
      "subagentNotice.marker"
    );

    expect(html).toContain("circle-slash");
    expect(html).not.toContain("text-destructive");
  });

  test("localizes a Run Guard stopped subagent without showing kernel copy", async () => {
    await i18n.changeLanguage("zh-CN");

    const html = renderNotice(
      [
        "subagent AGENT-3 (plan) settled: interrupted [run-guard:budget]",
        "Run Guard: budget — Reached the Equivalent Tokens budget (11k / 10k).",
        "",
        "The child had already found the router.",
      ].join("\n"),
      "subagentNotice.marker"
    );

    expect({
      label: html.includes("子代理已拦停"),
      localized: html.includes("运行护栏达到等效 Token 单次预算上限。"),
      report: html.includes("The child had already found the router."),
      noFinished: !html.includes("Subagent finished"),
      noKernelSummary: !html.includes("Stopped by Run Guard"),
      noKernelDetail:
        !html.includes("Run Guard:") &&
        !html.includes("Reached the Equivalent Tokens budget"),
    }).toStrictEqual({
      label: true,
      localized: true,
      report: true,
      noFinished: true,
      noKernelSummary: true,
      noKernelDetail: true,
    });
  });

  test("hides the guard paragraph in a pre-marker interrupted notice", async () => {
    await i18n.changeLanguage("zh-CN");

    const html = renderNotice(
      [
        "subagent AGENT-3 (plan) settled: interrupted",
        "",
        "Stopped by Run Guard (loop): Repeated the same tool call (read-file) 3 times in a row.",
        "",
        "The child found two files.",
      ].join("\n"),
      "subagentNotice.marker"
    );

    expect({
      label: html.includes("子代理已拦停"),
      localized: html.includes("运行护栏检测到工具死循环，已停下等待处理。"),
      report: html.includes("The child found two files."),
      noKernelSummary: !html.includes("Stopped by Run Guard"),
      noKernelDetail: !html.includes("Repeated the same tool call"),
    }).toStrictEqual({
      label: true,
      localized: true,
      report: true,
      noKernelSummary: true,
      noKernelDetail: true,
    });
  });

  test("names every source from its own i18n label", async () => {
    const sources: readonly [StepSource, string][] = [
      [JOB_NOTICE_STEP_SOURCE, "任务完成"],
      [SUBAGENT_NOTICE_STEP_SOURCE, "子代理落定"],
      [TIMER_STEP_SOURCE, "定时器到点"],
    ];

    await i18n.changeLanguage("zh-CN");

    for (const [source, label] of sources) {
      const html = renderToStaticMarkup(
        <UserMessage turn={noticeTurn(SHORT_NOTICE, source)} />
      );

      expect(html).toContain(label);
    }
  });
});
