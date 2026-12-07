/**
 * The text format of a system notice.
 *
 * A notice reaches the transcript as text, not as structured fields. The
 * producer and the interface therefore share these markers: a change to one
 * side changes the other side too.
 */

/** The marker that starts the output section of a job notice. */
export const JOB_NOTICE_OUTPUT_HEADER = "\nOutput:\n";

/** The prefix of the status line that a job notice carries. */
export const JOB_NOTICE_STATUS_PREFIX = "[status: ";

/** The prefix of the settlement line that a subagent notice carries. */
export const SUBAGENT_NOTICE_SETTLED_PREFIX = "settled: ";

/** A job notice opens with one of these words. A subagent report cannot. */
const JOB_NOTICE_HEAD_PATTERN = /^(?:background job|job) /u;

const JOB_NOTICE_STATUS_PATTERN = /\[status: ([a-z-]+)/u;
const SUBAGENT_NOTICE_SETTLED_PATTERN = /settled: ([a-z-]+)/u;
const TIMER_NOTICE_FIRED_PATTERN = /\bfired\b/u;

/** Tells whether a notice text came from a job. */
export const isJobNoticeText = (text: string): boolean =>
  JOB_NOTICE_HEAD_PATTERN.test(text);

/** Reads the status word a notice carries, whichever source wrote it. */
export const readNoticeStatus = (text: string): string | undefined => {
  const reported =
    JOB_NOTICE_STATUS_PATTERN.exec(text)?.[1] ??
    SUBAGENT_NOTICE_SETTLED_PATTERN.exec(text)?.[1];

  if (reported !== undefined) {
    return reported;
  }

  return TIMER_NOTICE_FIRED_PATTERN.test(text) ? "fired" : undefined;
};
