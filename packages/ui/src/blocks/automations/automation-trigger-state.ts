import {
  isValidAutomationWindow,
  recurrenceDraftSchema,
} from "@workspace/agent-client";
import type {
  Automation,
  AutomationWindow,
  RecurrenceDraft,
} from "@workspace/agent-client";

/** The unit of an interval rule, as the editor shows it. */
export type IntervalUnit = "minute" | "hour";

/** The recurrence the editor builds, including the two interval units. */
export type TriggerKind = "interval" | "daily" | "weekly" | "monthly";

/** The trigger fields of one Automation edit. */
export type TriggerDraft = {
  recurrenceKind: TriggerKind;
  intervalValue: number;
  intervalUnit: IntervalUnit;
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
  | "at"
  | "weekdays"
  | "monthlyDay"
  | "window";

const RULE_PROBLEMS: Readonly<Record<string, TriggerProblem>> = {
  everySeconds: "interval",
  at: "at",
  weekdays: "weekdays",
  day: "monthlyDay",
};

const UNIT_SECONDS: Record<IntervalUnit, number> = {
  hour: 3600,
  minute: 60,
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

/** The whole seconds one interval draft describes. */
const triggerIntervalSeconds = (draft: TriggerDraft): number =>
  Math.round(draft.intervalValue * UNIT_SECONDS[draft.intervalUnit]);

/** Whether the draft interval falls on a whole second. */
const hasWholeIntervalSeconds = (draft: TriggerDraft): boolean => {
  const seconds = draft.intervalValue * UNIT_SECONDS[draft.intervalUnit];

  return (
    Number.isFinite(seconds) && Math.abs(seconds - Math.round(seconds)) <= 1e-6
  );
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
    at: recurrence.type === "interval" ? "09:00" : recurrence.at,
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
      everySeconds: triggerIntervalSeconds(draft),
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
export const triggerDraftWindow = (draft: TriggerDraft): AutomationWindow => {
  if (!draft.windowEnabled) {
    return { startsAt: null, endsAt: null };
  }

  return {
    startsAt: timeInputValue(draft.startsAt),
    endsAt: timeInputValue(draft.endsAt),
  };
};

/** What the trigger draft cannot accept. */
export const triggerDraftProblems = (draft: TriggerDraft): TriggerProblem[] => {
  const problems = new Set<TriggerProblem>();

  if (draft.recurrenceKind === "interval" && !hasWholeIntervalSeconds(draft)) {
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
      !isValidAutomationWindow(triggerDraftWindow(draft))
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
  if (
    automation !== null &&
    automation.recurrence.type === "interval" &&
    draft.recurrenceKind === "interval" &&
    triggerIntervalSeconds(draft) === automation.recurrence.everySeconds
  ) {
    return automation.dueAt;
  }

  return now;
};
