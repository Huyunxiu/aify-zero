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

export const formatDate = (value: number, language: string): string =>
  new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "short",
  }).format(value);

export const formatLongDate = (value: number, language: string): string =>
  new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "long",
    weekday: "long",
  }).format(value);

export const formatLastActivity = (value: number, language: string): string =>
  new Intl.DateTimeFormat(language, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(value);

export type ScheduleParts = {
  readonly primary: string;
  readonly secondary: string | null;
};

export const scheduleParts = (
  rule: RecurrenceRule,
  words: RecurrenceWords,
  copy: PrototypeCopy
): ScheduleParts => {
  switch (rule.type) {
    case "daily": {
      return {
        primary: `${words.daily} ${rule.at}`,
        secondary: rule.timeZone,
      };
    }
    case "weekly": {
      const days = rule.weekdays.map((day) => words.weekday(day)).join(", ");

      return {
        primary: `${words.weekly} ${days} ${rule.at}`,
        secondary: rule.timeZone,
      };
    }
    case "interval": {
      return {
        primary:
          rule.everySeconds % 3600 === 0
            ? copy.everyHours(rule.everySeconds / 3600)
            : `${words.interval} ${rule.everySeconds}s`,
        secondary: null,
      };
    }
    default: {
      return { primary: "", secondary: null };
    }
  }
};
