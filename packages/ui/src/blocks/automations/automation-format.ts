import { deriveAutomationName } from "@workspace/agent-client";
import type {
  Automation,
  AutomationOutputMode,
  RecurrenceRule,
} from "@workspace/agent-client";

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

/** The keys that name one output mode. */
export const OUTPUT_MODE_KEYS = {
  merged: "automations.form.outputMerged",
  isolated: "automations.form.outputIsolated",
} as const satisfies Record<AutomationOutputMode, string>;

/** The words that describe a rule, already translated by the caller. */
export type RecurrenceWords = {
  daily: string;
  weekly: string;
  interval: string;
  weekday: (day: number) => string;
};

/** The name a row shows: the Operator's, or the one the protocol derives. */
export const automationName = (automation: Automation): string =>
  automation.name ?? deriveAutomationName(automation.prompt);

/**
 * The rule in words, from the translation of its parts.
 *
 * The rule is stored with its time zone, so the words carry that zone: a reader
 * who travels still sees what the row will do.
 * @param rule - The stored rule.
 * @param words - The translated words a rule is built from.
 * @returns For example `Daily 09:00 Asia/Shanghai`.
 */
export function describeRecurrence(
  rule: RecurrenceRule,
  words: RecurrenceWords
): string {
  switch (rule.type) {
    case "daily": {
      return `${words.daily} ${rule.at} ${rule.timeZone}`;
    }
    case "weekly": {
      const days = rule.weekdays.map((day) => words.weekday(day)).join(", ");

      return `${words.weekly} ${days} ${rule.at} ${rule.timeZone}`;
    }
    case "interval": {
      return `${words.interval} ${rule.everySeconds}s`;
    }
    default: {
      return "";
    }
  }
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
