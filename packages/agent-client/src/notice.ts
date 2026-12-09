/**
 * The text format of a system notice.
 *
 * A notice reaches the transcript as text, not as structured fields. The
 * producer and the interface therefore share these markers and builders: a
 * change to one side changes the other side too.
 */

/** The marker that starts the output section of a job notice. */
export const JOB_NOTICE_OUTPUT_HEADER = "\nOutput:\n";

/** The prefix of the status line that a job notice carries. */
export const JOB_NOTICE_STATUS_PREFIX = "[status: ";

/** The prefix of the settlement line that a subagent notice carries. */
export const SUBAGENT_NOTICE_SETTLED_PREFIX = "settled: ";

/** The prefix of the role that a Delegated Bot answers under. */
export const DELEGATED_BOT_ROLE_PREFIX = "delegated Bot ";

/** A job notice opens with one of these words. A subagent report cannot. */
const JOB_NOTICE_HEAD_PATTERN = /^(?:background job|job) /u;
/** A timer or an Automation notice opens with one of these words. */
const TIMER_NOTICE_HEAD_PATTERN = /^(?:automation|timer) /u;

/**
 * The status sits after `finished`, not anywhere in the head: a command can
 * quote a status word, and the command comes before this point.
 */
const JOB_NOTICE_STATUS_PATTERN = / finished \[status: ([a-z-]+)/u;
const SUBAGENT_NOTICE_SETTLED_PATTERN = / settled: ([a-z-]+)/u;

/** The head of a job notice, before its status line. */
export const jobNoticeHead = (input: {
  readonly command: string;
  readonly id: string;
  readonly kind: string;
}): string =>
  `background job ${input.id} (${input.kind}: ${input.command}) finished`;

/** Reads the command from the head of a job notice. */
export const readJobNoticeCommand = (head: string): string | undefined =>
  /\([a-z0-9_-]+: (.*)\) finished/u.exec(head)?.[1];

/** The head of a subagent notice, before its report. */
export const subagentNoticeHead = (input: {
  readonly name: string;
  readonly role: string;
  readonly status: string;
}): string =>
  `subagent ${input.name} (${input.role}) ${SUBAGENT_NOTICE_SETTLED_PREFIX}${input.status}`;

/** Reads the report after the blank line of a subagent notice. */
export const readSubagentNoticeReport = (text: string): string | undefined => {
  const blank = text.indexOf("\n\n");

  if (blank === -1) {
    return undefined;
  }

  const report = text.slice(blank + 2).trim();

  return report.length > 0 ? report : undefined;
};

/** Reads the role that names a subagent notice, before its report. */
export const readSubagentNoticeRole = (head: string): string | undefined =>
  /^subagent .*? \((.*)\) settled: /u.exec(head)?.[1];

/** Tells whether a notice text came from a job. */
export const isJobNoticeText = (text: string): boolean =>
  JOB_NOTICE_HEAD_PATTERN.test(text);

/** Tells whether a notice text came from a subagent. */
export const isSubagentNoticeText = (text: string): boolean =>
  text.startsWith("subagent ");

/** Tells whether a notice text came from a timer or an Automation. */
export const isTimerNoticeText = (text: string): boolean =>
  TIMER_NOTICE_HEAD_PATTERN.test(text);

/**
 * Reads the status word a notice carries.
 *
 * The source decides the format. A note or a report can quote another source's
 * status word, and a loose search would let that quote replace the real one.
 */
export const readNoticeStatus = (text: string): string | undefined => {
  if (isJobNoticeText(text)) {
    return JOB_NOTICE_STATUS_PATTERN.exec(text)?.[1];
  }

  if (isSubagentNoticeText(text)) {
    return SUBAGENT_NOTICE_SETTLED_PATTERN.exec(text)?.[1];
  }

  return isTimerNoticeText(text) ? "fired" : undefined;
};
