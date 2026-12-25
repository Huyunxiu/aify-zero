import type { RecurrenceRule } from "@workspace/agent-client";
import type { RecurrenceWords } from "@workspace/ui/blocks/automations/automation-format";

import type { PrototypeCopy } from "./prototype-copy";

const startOfLocalDay = (value: number): number => {
  const date = new Date(value);

  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
};

export const dayLabel = (
  value: number,
  now: number,
  language: string,
  copy: PrototypeCopy
): string => {
  const difference = Math.round(
    (startOfLocalDay(value) - startOfLocalDay(now)) / 86_400_000
  );

  if (difference === 0) {
    return copy.today;
  }

  if (difference === 1) {
    return copy.tomorrow;
  }

  return new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "short",
    weekday: "short",
  }).format(value);
};

export const formatClock = (value: number, language: string): string =>
  new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
  }).format(value);

export type ScheduleParts = {
  readonly primary: string;
  readonly rule: string;
  readonly secondary: string | null;
};

export const scheduleParts = (
  rule: RecurrenceRule,
  words: RecurrenceWords,
  copy: PrototypeCopy
): ScheduleParts => {
  switch (rule.type) {
    case "hourly": {
      const label = words.hourly(String(rule.minute).padStart(2, "0"));

      return {
        primary: label,
        rule: label,
        secondary: rule.timeZone,
      };
    }
    case "daily": {
      return {
        primary: `${words.daily} ${rule.at}`,
        rule: words.daily,
        secondary: rule.timeZone,
      };
    }
    case "weekly": {
      const days = rule.weekdays.map((day) => words.weekday(day)).join(", ");

      return {
        primary: `${words.weekly} ${days} ${rule.at}`,
        rule: `${words.weekly} ${days}`,
        secondary: rule.timeZone,
      };
    }
    case "monthly": {
      return {
        primary: `${words.monthly} ${rule.day} ${rule.at}`,
        rule: `${words.monthly} ${rule.day}`,
        secondary: rule.timeZone,
      };
    }
    case "interval": {
      const label =
        rule.everySeconds % 3600 === 0
          ? copy.everyHours(rule.everySeconds / 3600)
          : `${words.interval} ${rule.everySeconds}s`;

      return {
        primary: label,
        rule: label,
        secondary: null,
      };
    }
    default: {
      return { primary: "", rule: "", secondary: null };
    }
  }
};
