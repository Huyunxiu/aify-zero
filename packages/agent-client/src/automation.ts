import type { ModelRef } from "@workspace/shared/model";

import type { ApprovalPolicy } from "./approval-policy";
import type { AutomationRunGuardOverride } from "./run-guard";
import type { SessionStatus } from "./transcript";

/**
 * How an Automation writes its runs.
 *
 * `merged` reuses one session for every firing, so the runs share context.
 * `isolated` starts a clean session per firing, so no run reads another one.
 */
export const AUTOMATION_OUTPUT_MODES = ["merged", "isolated"] as const;

export type AutomationOutputMode = (typeof AUTOMATION_OUTPUT_MODES)[number];

/** A new Automation shares one session until the Operator says otherwise. */
export const DEFAULT_AUTOMATION_OUTPUT_MODE: AutomationOutputMode = "merged";

/** The most characters a prompt may hold; it is the whole instruction of a run. */
export const AUTOMATION_PROMPT_MAX_LENGTH = 4000;

/** The most characters a name may hold; an empty name falls back to the prompt. */
export const AUTOMATION_NAME_MAX_LENGTH = 80;

/** The widest a name derived from the prompt may be; it sits in a sidebar row. */
export const AUTOMATION_DERIVED_NAME_MAX_LENGTH = 40;

/**
 * The smallest fixed interval an Automation accepts, in seconds.
 *
 * The scan runs once a minute, so a shorter cadence buys no accuracy.
 */
export const MIN_AUTOMATION_INTERVAL_SECONDS = 60;

/** A local time of day, `09:00`, as a calendar rule writes it. */
export const AUTOMATION_CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/u;

/** The units in which the interface writes an interval. */
export type IntervalUnit = "minute" | "hour";

const INTERVAL_UNIT_SECONDS: Record<IntervalUnit, number> = {
  hour: 3600,
  minute: 60,
};

/**
 * The seconds of one interval input, and whether it falls on a whole second.
 *
 * A minute or hour value that comes from a stored Recurrence Rule can carry
 * floating-point noise. The relative tolerance accepts that noise only.
 * @param value - The number the interface shows.
 * @param unit - The unit the interface shows.
 * @returns The nearest whole second and whether the input is a whole second.
 */
export const intervalSecondsForInput = (
  value: number,
  unit: IntervalUnit
): { seconds: number; whole: boolean } => {
  const exact = value * INTERVAL_UNIT_SECONDS[unit];
  const seconds = Math.round(exact);
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(exact)) * 8;

  return {
    seconds,
    whole: Number.isFinite(exact) && Math.abs(exact - seconds) <= tolerance,
  };
};

/** Counts what a reader calls one character, so a name never cuts a grapheme. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The name a row shows when the Operator wrote none.
 *
 * The prompt is the only thing the row has, so the name is its first line. A
 * prompt is not a check: whitespace folds, and the text cuts on a character
 * boundary. This is the one authority for the rule; the server and the interface
 * both call it.
 * @param prompt - The instruction of the Automation.
 * @returns One short line.
 */
export function deriveAutomationName(prompt: string): string {
  const firstLine = prompt.trim().split("\n")[0] ?? "";
  const folded = firstLine.replace(/\s+/gu, " ").trim();

  if (folded === "") {
    return "Automation";
  }

  return [...GRAPHEMES.segment(folded)]
    .slice(0, AUTOMATION_DERIVED_NAME_MAX_LENGTH)
    .map(({ segment }) => segment)
    .join("")
    .trimEnd();
}

/**
 * The two halves of a run title, written once.
 *
 * A run is titled `YYYY-MM-DD HH:mm · <line>`: the firing stamp orders the folder,
 * and the line says what the run is about. The store writes the opening line, the
 * title pass replaces it with a summary, and a merged run moves the stamp forward
 * and keeps the summary. All three read the separator here, so a reader and a
 * writer cannot drift apart.
 */
const RUN_TITLE_SEPARATOR = " · ";

/** The firing stamp of a run title, or an empty text when the title has none. */
function titleHeading(title: string): string {
  return title.split(RUN_TITLE_SEPARATOR)[0]?.trim() ?? "";
}

/** The line after the stamp, or an empty text when the title has none. */
function titleLine(title: string): string {
  const [, ...rest] = title.split(RUN_TITLE_SEPARATOR);

  return rest.join(RUN_TITLE_SEPARATOR).trim();
}

/**
 * The title of a run that just started.
 * @param stamp - The firing time, `YYYY-MM-DD HH:mm` in the user's time zone.
 * @param line - What the run is about, usually the first line of the Prompt.
 * @returns For example `2026-12-09 09:00 · Check the nightly build`.
 */
export function automationRunTitle(stamp: string, line: string): string {
  const text = line.trim();

  return text === "" ? stamp : `${stamp}${RUN_TITLE_SEPARATOR}${text}`;
}

/**
 * The title of a run whose first turn settled: the same stamp, a summary instead.
 * @param current - The title the store wrote.
 * @param summary - What the model said the run was about.
 */
export function automationRunSummary(current: string, summary: string): string {
  const heading = titleHeading(current);
  const text = summary.trim();

  if (heading === "") {
    return text;
  }

  return text === "" ? heading : `${heading}${RUN_TITLE_SEPARATOR}${text}`;
}

/**
 * The title of a merged run after another firing: the new stamp, the same line.
 * @param current - The title the run has now.
 * @param stamp - The firing time of the newest firing.
 */
export function automationRunStamp(current: string, stamp: string): string {
  const line = titleLine(current);

  return line === "" ? stamp : `${stamp}${RUN_TITLE_SEPARATOR}${line}`;
}

/**
 * A stored recurrence rule.
 *
 * A calendar rule carries the IANA time zone it was written with: the rule keeps
 * a copy, and that copy does not follow the setting (ADR 0031).
 */
export type RecurrenceRule =
  | { type: "hourly"; minute: number; timeZone: string }
  | { type: "daily"; at: string; timeZone: string }
  | { type: "weekly"; at: string; weekdays: number[]; timeZone: string }
  | { type: "monthly"; at: string; day: number; timeZone: string }
  | { type: "interval"; everySeconds: number };

/**
 * The rule a caller writes.
 *
 * A calendar rule may omit the time zone: the store freezes the user's setting
 * into it at write time, so the caller never has to know the setting.
 */
export type RecurrenceDraft =
  | { type: "hourly"; minute: number; timeZone?: string }
  | { type: "daily"; at: string; timeZone?: string }
  | { type: "weekly"; at: string; weekdays: number[]; timeZone?: string }
  | { type: "monthly"; at: string; day: number; timeZone?: string }
  | { type: "interval"; everySeconds: number };

/**
 * The bounds of one Firing Window, as epoch milliseconds.
 *
 * A null bound is open on its side.
 */
export type AutomationWindow = {
  startsAt: number | null;
  endsAt: number | null;
};

/** Whether the bounds of a Firing Window are in a valid order. */
export const isValidAutomationWindow = (window: AutomationWindow): boolean =>
  window.startsAt === null ||
  window.endsAt === null ||
  window.startsAt <= window.endsAt;

/**
 * One recurring task, owned by a Bot.
 *
 * It is not bound to a chat session: deleting the session that created it leaves
 * it in place. Each firing runs in an `automation` session, and the folder of
 * those sessions is what the sidebar shows.
 */
export type Automation = {
  id: string;
  /** The Operator's name; null falls back to a name derived from the prompt. */
  name: string | null;
  prompt: string;
  botId: string;
  projectId: string | null;
  /** Optional explicit Computer for a project-less Automation; null follows Project or Bot default. */
  computerId: string | null;
  /** The model of the run; null uses the Bot default. */
  model: ModelRef | null;
  modelEffort: string | null;
  approvalPolicy: ApprovalPolicy;
  outputMode: AutomationOutputMode;
  recurrence: RecurrenceRule;
  /** The optional start of the Firing Window, as epoch milliseconds. */
  startsAt: number | null;
  /** The optional end of the Firing Window, as epoch milliseconds. */
  endsAt: number | null;
  enabled: boolean;
  runGuard: AutomationRunGuardOverride | null;
  /** The next scheduled firing; a `Run Now` does not move it. */
  dueAt: number;
  /** The merged session a `merged` Automation currently writes into. */
  mergedSessionId: string | null;
  /** The chat session it was created from; provenance only. */
  sourceSessionId: string | null;
  createdAt: number;
  updatedAt: number;
};

/** Whether the Firing Window has ended at `now`. */
export const isAutomationWindowEnded = (
  automation: Pick<Automation, "endsAt">,
  now: number
): boolean => automation.endsAt !== null && automation.endsAt < now;

/** One run session of an Automation, as a folder row shows it. */
export type AutomationSessionSummary = {
  id: string;
  title: string;
  status: SessionStatus;
  createdAt: number;
  /** The Session `Last Activity`: what the folder sorts on. */
  lastActivity: number;
};

/** One Automation that has at least one run session, with its folder summary. */
export type AutomationFolder = {
  automation: Automation;
  sessionCount: number;
  lastActivity: number;
  /** The runs that wait for a decision; the badge shows this first. */
  waitReview: number;
  /** The settled runs that nobody read yet. */
  unread: number;
};

/** What the sidebar `Automations` button shows. */
export type AutomationBadge = {
  waitReview: number;
  unread: number;
};
