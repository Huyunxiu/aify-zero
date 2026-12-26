import { deriveAutomationName } from "@workspace/agent-client";
import type { Automation, RecurrenceRule } from "@workspace/agent-client";

// The protocol owns the rule; this file only names the call the interface makes.
export { deriveAutomationName } from "@workspace/agent-client";

/** The label of one ISO weekday, in display order. */
export const WEEKDAY_LABELS = [
  { day: 1, key: "automations.weekdays.mon" },
  { day: 2, key: "automations.weekdays.tue" },
  { day: 3, key: "automations.weekdays.wed" },
  { day: 4, key: "automations.weekdays.thu" },
  { day: 5, key: "automations.weekdays.fri" },
  { day: 6, key: "automations.weekdays.sat" },
  { day: 7, key: "automations.weekdays.sun" },
] as const;

/** The words that describe a rule, already translated by the caller. */
export type RecurrenceWords = {
  hourly: (minute: string) => string;
  daily: string;
  weekly: string;
  monthly: string;
  interval: string;
  weekday: (day: number) => string;
};

/** The words that name the relative days of the next run. */
export type NextRunWords = {
  readonly today: string;
  readonly tomorrow: string;
};

/** The name a row shows: the Operator's, or the one the protocol derives. */
export const automationName = (automation: Automation): string =>
  automation.name ?? deriveAutomationName(automation.prompt);

/**
 * The rule in short words for the overview.
 *
 * The overview does not show the time zone or the clock time of a rule: the next
 * run column carries the firing time.
 * @param rule - The stored rule.
 * @param words - The translated words a rule is built from.
 * @param every - Names an interval in whole hours or minutes.
 * @returns For example `Daily`, `Weekly Thu`, or `Every 6 hours`.
 */
export function describeRule(
  rule: RecurrenceRule,
  words: RecurrenceWords,
  every: (unit: "hour" | "minute", count: number) => string
): string {
  switch (rule.type) {
    case "hourly": {
      return words.hourly(String(rule.minute).padStart(2, "0"));
    }
    case "daily": {
      return words.daily;
    }
    case "weekly": {
      const days = rule.weekdays.map((day) => words.weekday(day)).join(", ");

      return `${words.weekly} ${days}`;
    }
    case "monthly": {
      return `${words.monthly} ${rule.day}`;
    }
    case "interval": {
      if (rule.everySeconds % 3600 === 0) {
        return every("hour", rule.everySeconds / 3600);
      }

      if (rule.everySeconds % 60 === 0) {
        return every("minute", rule.everySeconds / 60);
      }

      return `${words.interval} ${rule.everySeconds}s`;
    }
    default: {
      return "";
    }
  }
}

/** The start of a local calendar day, as a UTC value that only compares days. */
const startOfLocalDay = (value: number): number => {
  const date = new Date(value);

  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
};

/**
 * The next run as a short day and local clock.
 * @param dueAt - The next scheduled firing.
 * @param now - The current time.
 * @param language - The locale for the date and clock words.
 * @param words - The translated words for today and tomorrow.
 * @returns For example `Today 22:00`, `Tomorrow 09:00`, or `Thu, Dec 25 08:30`.
 */
export function describeNextRun(
  dueAt: number,
  now: number,
  language: string,
  words: NextRunWords
): string {
  const dayDifference = Math.round(
    (startOfLocalDay(dueAt) - startOfLocalDay(now)) / 86_400_000
  );
  const day =
    dayDifference === 0
      ? words.today
      : dayDifference === 1
        ? words.tomorrow
        : new Intl.DateTimeFormat(language, {
            day: "numeric",
            month: "short",
            weekday: "short",
          }).format(dueAt);
  const clock = new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
  }).format(dueAt);

  return `${day} ${clock}`;
}

/** The weekday label of one ISO day. */
export function weekdayLabel(
  day: number
): (typeof WEEKDAY_LABELS)[number]["key"] {
  return (
    WEEKDAY_LABELS.find((entry) => entry.day === day)?.key ??
    "automations.weekdays.mon"
  );
}
