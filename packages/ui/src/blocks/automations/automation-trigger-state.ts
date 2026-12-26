import {
  intervalSecondsForInput,
  isValidAutomationWindow,
  recurrenceDraftSchema,
} from "@workspace/agent-client";
import type {
  Automation,
  AutomationWindow,
  IntervalUnit,
  RecurrenceDraft,
} from "@workspace/agent-client";

/** The recurrence the editor builds, including the two interval units. */
export type TriggerKind =
  | "interval"
  | "hourly"
  | "daily"
  | "weekly"
  | "monthly";

/** The trigger fields of one Automation edit. */
export type TriggerDraft = {
  recurrenceKind: TriggerKind;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  /** The minute of the hour of an hourly rule. */
  minute: number;
  at: string;
  weekdays: number[];
  monthlyDay: number;
  windowEnabled: boolean;
  /** A datetime-local value; an empty string is an open bound. */
  startsAt: string;
  /** A datetime-local value; an empty string is an open bound. */
  endsAt: string;
};

/** The trigger fields a new Automation starts with. */
export const DEFAULT_TRIGGER_DRAFT: TriggerDraft = {
  recurrenceKind: "daily",
  intervalValue: 1,
  intervalUnit: "hour",
  minute: 0,
  at: "09:00",
  weekdays: [1, 2, 3, 4, 5],
  monthlyDay: 15,
  windowEnabled: false,
  startsAt: "",
  endsAt: "",
};

/** What the editor cannot accept in a trigger draft. */
export type TriggerProblem =
  | "interval"
  | "minute"
  | "at"
  | "weekdays"
  | "monthlyDay"
  | "window";

const RULE_PROBLEMS: Readonly<Record<string, TriggerProblem>> = {
  everySeconds: "interval",
  minute: "minute",
  at: "at",
  weekdays: "weekdays",
  day: "monthlyDay",
};

const pad = (value: number): string => String(value).padStart(2, "0");

/** A stored epoch time as the value of a datetime-local input. */
const localDateTimeValue = (epochMs: number): string => {
  const date = new Date(epochMs);

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const timeInputValue = (value: string): number | null => {
  if (value === "") {
    return null;
  }

  const timestamp = new Date(value).getTime();

  return Number.isNaN(timestamp) ? null : timestamp;
};

/** The stored bounds that an unchanged window input can keep. */
type StoredWindow = Pick<Automation, "startsAt" | "endsAt">;

/**
 * The epoch of one window input.
 *
 * An input that still shows the stored value keeps the stored instant, so a
 * sub-minute bound survives an unrelated edit.
 */
const windowBoundValue = (
  value: string,
  stored: number | null
): number | null => {
  if (value === "") {
    return null;
  }

  if (stored !== null && value === localDateTimeValue(stored)) {
    return stored;
  }

  return timeInputValue(value);
};

/** The trigger fields of one stored Automation. */
export const triggerDraftFromAutomation = (
  automation: Automation | null
): TriggerDraft => {
  if (automation === null) {
    return DEFAULT_TRIGGER_DRAFT;
  }

  const { recurrence } = automation;

  let intervalUnit: IntervalUnit = "hour";
  let intervalValue = 1;

  if (recurrence.type === "interval") {
    if (recurrence.everySeconds % 3600 === 0) {
      intervalUnit = "hour";
      intervalValue = recurrence.everySeconds / 3600;
    } else {
      intervalUnit = "minute";
      intervalValue = recurrence.everySeconds / 60;
    }
  }

  const startsAt =
    automation.startsAt === null ? "" : localDateTimeValue(automation.startsAt);
  const endsAt =
    automation.endsAt === null ? "" : localDateTimeValue(automation.endsAt);

  return {
    recurrenceKind: recurrence.type,
    intervalValue,
    intervalUnit,
    minute: recurrence.type === "hourly" ? recurrence.minute : 0,
    at:
      recurrence.type === "daily" ||
      recurrence.type === "weekly" ||
      recurrence.type === "monthly"
        ? recurrence.at
        : "09:00",
    weekdays:
      recurrence.type === "weekly" ? recurrence.weekdays : [1, 2, 3, 4, 5],
    monthlyDay: recurrence.type === "monthly" ? recurrence.day : 15,
    windowEnabled: startsAt !== "" || endsAt !== "",
    startsAt,
    endsAt,
  };
};

/** The rule one trigger draft writes. */
export const triggerDraftRecurrence = (
  draft: TriggerDraft,
  timeZone: string
): RecurrenceDraft => {
  if (draft.recurrenceKind === "interval") {
    return {
      type: "interval",
      everySeconds: intervalSecondsForInput(
        draft.intervalValue,
        draft.intervalUnit
      ).seconds,
    };
  }

  if (draft.recurrenceKind === "hourly") {
    return {
      type: "hourly",
      minute: draft.minute,
      timeZone,
    };
  }

  if (draft.recurrenceKind === "weekly") {
    return {
      type: "weekly",
      at: draft.at,
      weekdays: draft.weekdays,
      timeZone,
    };
  }

  if (draft.recurrenceKind === "monthly") {
    return {
      type: "monthly",
      at: draft.at,
      day: draft.monthlyDay,
      timeZone,
    };
  }

  return { type: "daily", at: draft.at, timeZone };
};

/** The Firing Window one trigger draft writes. */
export const triggerDraftWindow = (
  draft: TriggerDraft,
  stored: StoredWindow | null
): AutomationWindow => {
  if (!draft.windowEnabled) {
    return { startsAt: null, endsAt: null };
  }

  return {
    startsAt: windowBoundValue(draft.startsAt, stored?.startsAt ?? null),
    endsAt: windowBoundValue(draft.endsAt, stored?.endsAt ?? null),
  };
};

/**
 * The trigger patch that turns the firing window on.
 *
 * When no bound is set, both bounds start at the current local minute.
 */
export const triggerDraftWindowOn = (
  draft: TriggerDraft,
  now: number
): Partial<TriggerDraft> => {
  if (draft.startsAt !== "" || draft.endsAt !== "") {
    return { windowEnabled: true };
  }

  const current = localDateTimeValue(now);

  return { endsAt: current, startsAt: current, windowEnabled: true };
};

/** What the trigger draft cannot accept. */
export const triggerDraftProblems = (
  draft: TriggerDraft,
  stored: StoredWindow | null
): TriggerProblem[] => {
  const problems = new Set<TriggerProblem>();

  if (
    draft.recurrenceKind === "interval" &&
    !intervalSecondsForInput(draft.intervalValue, draft.intervalUnit).whole
  ) {
    problems.add("interval");
  }

  const rule = recurrenceDraftSchema.safeParse(
    triggerDraftRecurrence(draft, "UTC")
  );

  if (!rule.success) {
    for (const issue of rule.error.issues) {
      const [field] = issue.path;
      const problem =
        typeof field === "string" ? RULE_PROBLEMS[field] : undefined;

      if (problem !== undefined) {
        problems.add(problem);
      }
    }
  }

  if (draft.windowEnabled) {
    const startsInvalid =
      draft.startsAt !== "" && timeInputValue(draft.startsAt) === null;
    const endsInvalid =
      draft.endsAt !== "" && timeInputValue(draft.endsAt) === null;

    if (
      startsInvalid ||
      endsInvalid ||
      !isValidAutomationWindow(triggerDraftWindow(draft, stored))
    ) {
      problems.add("window");
    }
  }

  return [...problems];
};

/** The due time an interval preview starts from. */
export const triggerPreviewFrom = (
  draft: TriggerDraft,
  automation: Automation | null,
  now: number
): number => {
  const interval = intervalSecondsForInput(
    draft.intervalValue,
    draft.intervalUnit
  );

  if (
    automation !== null &&
    automation.recurrence.type === "interval" &&
    draft.recurrenceKind === "interval" &&
    interval.whole &&
    interval.seconds === automation.recurrence.everySeconds
  ) {
    return automation.dueAt;
  }

  return now;
};
