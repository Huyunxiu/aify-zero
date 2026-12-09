import type { AgentUserPart } from "@workspace/agent-client";
import {
  JOB_NOTICE_OUTPUT_HEADER,
  jobNoticeHead,
  subagentNoticeHead,
} from "@workspace/agent-client";

/**
 * The fixture texts of a system notice.
 *
 * Each text uses the same builders that the producers use, so a story cannot
 * drift from the notice protocol. A job notice ends with a status line, and a
 * subagent notice holds its report after a blank line.
 */

/**
 * The status line that ends a job notice.
 *
 * `statusLine` in `packages/agent/src/jobs/render.ts` writes it. A story must
 * not load the agent package, so this copy stays near the fixtures.
 */
const jobStatusLine = (status: string, qualifier: string): string =>
  `[status: ${status}, ${qualifier}]`;

/** The parts of a notice. A notice is one text part of a user turn. */
export const noticeParts = (text: string): AgentUserPart[] => [
  { createdAt: 1, text, type: "text" },
];

/** A job that finished clean with nothing new to read: one row. */
export const shortJobNotice = `${jobNoticeHead({
  command: "pnpm test",
  id: "bash-6f1c2a9d",
  kind: "bash",
})} ${jobStatusLine("completed", "exit code: 0")}. No new output.`;

/** A job that failed: the status line carries the failure. */
export const failedJobNotice = `${jobNoticeHead({
  command: "pnpm lint",
  id: "bash-9c4d1e7a",
  kind: "bash",
})} ${jobStatusLine("failed", "exit code: 1")}. Read its output with job-output.`;

const BUILD_LINES = [
  "vite v8.0.0 building for production...",
  "transforming (1284) src/index.tsx",
  "✓ 1284 modules transformed.",
  "dist/assets/index-8c1f2a.css   42.31 kB │ gzip:   8.12 kB",
  "dist/assets/index-1d7b9e.js   318.44 kB │ gzip: 102.77 kB",
  "✓ built in 4.82s",
];

/** A job that kept its output in the notice: the row opens a dialog. */
export const jobOutputNotice = `${jobNoticeHead({
  command: "pnpm build",
  id: "bash-2b7e41c9",
  kind: "bash",
})} ${jobStatusLine("completed", "exit code: 0")}.${JOB_NOTICE_OUTPUT_HEADER}${BUILD_LINES.join("\n")}`;

/** A short report from a Delegated Bot: the reader must know which Bot answered. */
export const subagentReportNotice = `${subagentNoticeHead({
  name: "AGENT-1",
  role: "delegated Bot Reviewer",
  status: "done",
})}\n\nThe router is in apps/server/src/router.ts.`;

/** A subagent that was stopped: it settles without a report. */
export const subagentCanceledNotice = `${subagentNoticeHead({
  name: "AGENT-2",
  role: "explore",
  status: "canceled",
})}\n\nIt finished without a report.`;

/** A timer that fired: the text is the sentence it was written as. */
export const timerNotice =
  "timer timer-1 fired. You set it 15 minutes ago: check the build. Continue the work it was set for.";

const FAILED_TEST_LINES = [
  "FAIL  packages/ui/tests/system-notice.test.tsx > the system notice",
  "AssertionError: expected the status line to report a failure",
  " ❯ packages/ui/tests/system-notice.test.tsx:88:5",
  " ❯ process.processTicksAndRejections node:internal/process/task_queues:105:5",
];

/** A command with a token that has no place to break. */
const LONG_COMMAND =
  "node_modules/.pnpm/@workspace+agent-client@file+packages+agent-client+src/notice.ts --check";

const LONG_OUTPUT = [
  ...BUILD_LINES,
  ...FAILED_TEST_LINES,
  ...Array.from(
    { length: 30 },
    (_value, index) => `  at step ${index + 1} of the notice protocol`
  ),
];

/** A job notice past the inline limit: a long command, a failure, and output. */
export const worstCaseNotice = `${jobNoticeHead({
  command: LONG_COMMAND,
  id: "bash-7d3e9f1a",
  kind: "bash",
})} ${jobStatusLine("failed", "exit code: 1")}.${JOB_NOTICE_OUTPUT_HEADER}${LONG_OUTPUT.join("\n")}`;
