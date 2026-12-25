import { Temporal } from "temporal-polyfill";
import { z } from "zod";

import {
  AUTOMATION_CLOCK_TIME_PATTERN,
  MIN_AUTOMATION_INTERVAL_SECONDS,
} from "./automation";
import type {
  RecurrenceDraft as RecurrenceDraftShape,
  RecurrenceRule,
} from "./automation";
import { isTimeZone } from "./time-zone";

/**
 * A recurrence rule and its arithmetic.
 *
 * The rule of an Automation does one thing: it gives the first occurrence that
 * is strictly later than an instant. One catch-up firing after downtime and a
 * steady interval phase both come from that one function (ADR 0031).
 */

/** The weekday number follows ISO: 1 is Monday, 7 is Sunday. */
const weekdaySchema = z.number().int().min(1).max(7);

const clockTimeSchema = z
  .string()
  .regex(AUTOMATION_CLOCK_TIME_PATTERN, 'expected a local time like "09:00"');

const timeZoneSchema = z
  .string()
  .min(1)
  .refine(isTimeZone, "unknown IANA time zone")
  .describe("IANA time zone, for example Asia/Shanghai");

const dailyRuleSchema = z
  .object({
    type: z.literal("daily"),
    at: clockTimeSchema,
    timeZone: timeZoneSchema,
  })
  .strict();

const hourlyRuleSchema = z
  .object({
    type: z.literal("hourly"),
    minute: z.number().int().min(0).max(59),
    timeZone: timeZoneSchema,
  })
  .strict();

const weeklyRuleSchema = z
  .object({
    type: z.literal("weekly"),
    at: clockTimeSchema,
    weekdays: z.array(weekdaySchema).min(1),
    timeZone: timeZoneSchema,
  })
  .strict();

const monthlyRuleSchema = z
  .object({
    type: z.literal("monthly"),
    at: clockTimeSchema,
    day: z.number().int().min(1).max(31),
    timeZone: timeZoneSchema,
  })
  .strict();

const intervalRuleSchema = z
  .object({
    type: z.literal("interval"),
    everySeconds: z.number().int().min(MIN_AUTOMATION_INTERVAL_SECONDS),
  })
  .strict();

/**
 * The recurrence rule as it is stored.
 *
 * A calendar rule always carries its time zone: the resolved value is frozen at
 * write time, so the meaning of the row does not drift with the setting later
 * (ADR 0031).
 */
export const recurrenceRuleSchema = z.discriminatedUnion("type", [
  hourlyRuleSchema,
  dailyRuleSchema,
  weeklyRuleSchema,
  monthlyRuleSchema,
  intervalRuleSchema,
]) satisfies z.ZodType<RecurrenceRule>;

/**
 * The recurrence rule as a caller writes it.
 *
 * The one difference from {@link recurrenceRuleSchema} is that a calendar rule may
 * omit its time zone: the caller that assembles fills it in, so the caller does not
 * have to know where the setting is.
 */
export const recurrenceDraftSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z
        .literal("hourly")
        .describe("Fire once every hour at a chosen minute."),
      minute: z
        .number()
        .int()
        .min(0)
        .max(59)
        .describe("Minute of the hour, 0 to 59."),
      timeZone: timeZoneSchema
        .optional()
        .describe("IANA time zone. Omit it to use the user's own."),
    })
    .strict(),
  z
    .object({
      type: z.literal("daily").describe("Fire once every day."),
      at: clockTimeSchema.describe(
        'Local time of day, 24-hour "HH:MM", for example "09:00".'
      ),
      timeZone: timeZoneSchema
        .optional()
        .describe("IANA time zone. Omit it to use the user's own."),
    })
    .strict(),
  z
    .object({
      type: z.literal("weekly").describe("Fire on some days of every week."),
      at: clockTimeSchema.describe(
        'Local time of day, 24-hour "HH:MM", for example "09:00".'
      ),
      weekdays: z
        .array(weekdaySchema)
        .min(1)
        .describe(
          "ISO weekdays: 1 is Monday, 7 is Sunday. [1,2,3,4,5] is every weekday."
        ),
      timeZone: timeZoneSchema
        .optional()
        .describe("IANA time zone. Omit it to use the user's own."),
    })
    .strict(),
  z
    .object({
      type: z.literal("monthly").describe("Fire on one day of every month."),
      at: clockTimeSchema.describe(
        'Local time of day, 24-hour "HH:MM", for example "09:00".'
      ),
      day: z
        .number()
        .int()
        .min(1)
        .max(31)
        .describe(
          "Day of the month, 1 to 31. A month without that day uses its last day."
        ),
      timeZone: timeZoneSchema
        .optional()
        .describe("IANA time zone. Omit it to use the user's own."),
    })
    .strict(),
  z
    .object({
      type: z
        .literal("interval")
        .describe("Fire on an absolute cadence, not on the wall clock."),
      everySeconds: z
        .number()
        .int()
        .min(MIN_AUTOMATION_INTERVAL_SECONDS)
        .describe(
          `Cadence in seconds, at least ${MIN_AUTOMATION_INTERVAL_SECONDS}. It does not follow a local time, so a daylight-saving change shifts it.`
        ),
    })
    .strict(),
]) satisfies z.ZodType<RecurrenceDraftShape>;

const normalizeWeekdays = (days: readonly number[]): number[] =>
  [...new Set(days)].toSorted((left, right) => left - right);

/**
 * Complete a written rule into the one that is stored.
 *
 * The time zone is filled in at one place only: a calendar rule takes
 * `fallbackTimeZone` when it names none.
 * @param draft - The rule the caller wrote.
 * @param fallbackTimeZone - The zone to use when none is named.
 * @returns The rule with a known time zone.
 */
export const resolveRecurrence = (
  draft: RecurrenceDraftShape,
  fallbackTimeZone: string
): RecurrenceRule => {
  switch (draft.type) {
    case "hourly": {
      return {
        type: "hourly",
        minute: draft.minute,
        timeZone: draft.timeZone ?? fallbackTimeZone,
      };
    }
    case "daily": {
      return {
        type: "daily",
        at: draft.at,
        timeZone: draft.timeZone ?? fallbackTimeZone,
      };
    }
    case "weekly": {
      return {
        type: "weekly",
        at: draft.at,
        weekdays: normalizeWeekdays(draft.weekdays),
        timeZone: draft.timeZone ?? fallbackTimeZone,
      };
    }
    case "monthly": {
      return {
        type: "monthly",
        at: draft.at,
        day: draft.day,
        timeZone: draft.timeZone ?? fallbackTimeZone,
      };
    }
    case "interval": {
      return { type: "interval", everySeconds: draft.everySeconds };
    }
    default: {
      throw new Error(`unknown recurrence rule: ${JSON.stringify(draft)}`);
    }
  }
};

/** Split `09:00` into hours and minutes; throw on bad input instead of passing NaN. */
const parseClockTime = (at: string): { hour: number; minute: number } => {
  const [hour, minute] = at.split(":").map(Number);

  if (
    hour === undefined ||
    minute === undefined ||
    Number.isNaN(hour) ||
    Number.isNaN(minute)
  ) {
    throw new Error(`invalid clock time: ${JSON.stringify(at)}`);
  }

  return { hour, minute };
};

/** Two digits of a clock field, as a clock time writes them. */
const padClockPart = (value: number): string => String(value).padStart(2, "0");

/** The local calendar date of one instant in one zone. */
const localDateOf = (epochMs: number, timeZone: string): Temporal.PlainDate =>
  Temporal.Instant.fromEpochMilliseconds(epochMs)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();

/**
 * The instant of the `at` wall-clock time on one local date.
 *
 * Both daylight-saving conventions live here: a time in the gap moves past it
 * (02:30 becomes 03:30), and a time in the repeated hour takes the first one.
 * `compatible` is exactly those two rules.
 */
const wallClockInstant = (
  date: Temporal.PlainDate,
  at: string,
  timeZone: string
): number => {
  const { hour, minute } = parseClockTime(at);

  return Temporal.ZonedDateTime.from({
    timeZone,
    year: date.year,
    month: date.month,
    day: date.day,
    hour,
    minute,
  }).epochMilliseconds;
};

/** The first interval occurrence strictly later than `after`, on the grid at `anchor`. */
const nextIntervalOccurrence = (
  anchor: number,
  step: number,
  after: number
): number =>
  anchor > after
    ? anchor
    : anchor + (Math.floor((after - anchor) / step) + 1) * step;

/**
 * The first occurrence strictly later than `after`, as a millisecond timestamp.
 *
 * `from` is the current due time of the row, and only `interval` uses it: the
 * phase stays on the original grid, so the next time after several missed
 * occurrences still falls on the same beat. A calendar rule takes its phase from
 * the wall clock, so looking forward from `after` is enough. That is also why
 * several missed occurrences collapse into one catch-up firing.
 * @param rule - The recurrence rule.
 * @param input.from - The current due time.
 * @param input.after - Find the next occurrence after this instant.
 * @returns The next occurrence as a millisecond timestamp.
 */
export const nextOccurrence = (
  rule: RecurrenceRule,
  { from, after }: { from: number; after: number }
): number => {
  switch (rule.type) {
    case "interval": {
      return nextIntervalOccurrence(from, rule.everySeconds * 1000, after);
    }
    case "hourly": {
      const start = localDateOf(after, rule.timeZone);

      // Three days cover a daylight-saving shift and the next local hour.
      for (let offset = 0; offset <= 2; offset += 1) {
        const date = start.add({ days: offset });

        for (let hour = 0; hour < 24; hour += 1) {
          const instant = wallClockInstant(
            date,
            `${padClockPart(hour)}:${padClockPart(rule.minute)}`,
            rule.timeZone
          );

          if (instant > after) {
            return instant;
          }
        }
      }

      throw new Error(`hourly rule produced no instant after ${after}`);
    }
    case "daily": {
      const start = localDateOf(after, rule.timeZone);

      // A day can shift once for daylight saving; three days is enough, with no miss.
      for (let offset = 0; offset <= 2; offset += 1) {
        const instant = wallClockInstant(
          start.add({ days: offset }),
          rule.at,
          rule.timeZone
        );

        if (instant > after) {
          return instant;
        }
      }

      throw new Error(`daily rule produced no instant after ${after}`);
    }
    case "weekly": {
      const start = localDateOf(after, rule.timeZone);

      for (let offset = 0; offset <= 7; offset += 1) {
        const date = start.add({ days: offset });

        if (!rule.weekdays.includes(date.dayOfWeek)) {
          continue;
        }

        const instant = wallClockInstant(date, rule.at, rule.timeZone);

        if (instant > after) {
          return instant;
        }
      }

      throw new Error(`weekly rule produced no instant after ${after}`);
    }
    case "monthly": {
      const start = localDateOf(after, rule.timeZone);

      for (let offset = 0; offset <= 2; offset += 1) {
        const month = start.with({ day: 1 }).add({ months: offset });
        const day = Math.min(rule.day, month.daysInMonth);
        const instant = wallClockInstant(
          month.with({ day }),
          rule.at,
          rule.timeZone
        );

        if (instant > after) {
          return instant;
        }
      }

      throw new Error(`monthly rule produced no instant after ${after}`);
    }
    default: {
      throw new Error(`unknown recurrence rule: ${JSON.stringify(rule)}`);
    }
  }
};

const WEEKDAY_NAMES = [
  "",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const sameDays = (
  days: readonly number[],
  expected: readonly number[]
): boolean =>
  days.length === expected.length &&
  days.every((day, index) => day === expected[index]);

const intervalLabel = (seconds: number): string => {
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;

    return hours === 1 ? "every hour" : `every ${hours} hours`;
  }

  if (seconds % 60 === 0) {
    const minutes = seconds / 60;

    return minutes === 1 ? "every minute" : `every ${minutes} minutes`;
  }

  return seconds === 1 ? "every second" : `every ${seconds} seconds`;
};

/**
 * Write a rule as one sentence.
 *
 * The notice body, the tool output, and the list all use these words: a reader
 * must see the shape of "when does it run again", not a list of field names. The
 * weekdays and the weekend have their own words, because a person says those.
 * @param rule - The recurrence rule.
 * @returns For example `daily 09:00 Asia/Shanghai` or `every weekday 09:00 Asia/Shanghai`.
 */
export const renderRecurrence = (rule: RecurrenceRule): string => {
  switch (rule.type) {
    case "hourly": {
      return `every hour at :${padClockPart(rule.minute)} ${rule.timeZone}`;
    }
    case "daily": {
      return `daily ${rule.at} ${rule.timeZone}`;
    }
    case "weekly": {
      const days = rule.weekdays;
      const label = sameDays(days, [1, 2, 3, 4, 5])
        ? "every weekday"
        : sameDays(days, [6, 7])
          ? "every weekend"
          : days.length === 1
            ? `every ${WEEKDAY_NAMES[days[0] ?? 1] ?? "unknown day"}`
            : `every ${days.map((day) => WEEKDAY_NAMES[day] ?? "unknown day").join(", ")}`;

      return `${label} ${rule.at} ${rule.timeZone}`;
    }
    case "monthly": {
      return `monthly on day ${rule.day} at ${rule.at} ${rule.timeZone}`;
    }
    case "interval": {
      return intervalLabel(rule.everySeconds);
    }
    default: {
      // Rendering serves the body, so it must not throw: an unreadable rule comes
      // from an older version, and the body still goes out. Whether it can advance
      // is the next step's question.
      return "an unknown rule";
    }
  }
};

/** Whether two stored rules describe the same schedule. */
export const sameRecurrence = (
  left: RecurrenceRule,
  right: RecurrenceRule
): boolean => {
  if (left.type === "hourly" && right.type === "hourly") {
    return left.minute === right.minute && left.timeZone === right.timeZone;
  }

  if (left.type === "daily" && right.type === "daily") {
    return left.at === right.at && left.timeZone === right.timeZone;
  }

  if (left.type === "weekly" && right.type === "weekly") {
    const leftDays = [...left.weekdays].toSorted((a, b) => a - b);
    const rightDays = [...right.weekdays].toSorted((a, b) => a - b);

    return (
      left.at === right.at &&
      left.timeZone === right.timeZone &&
      leftDays.length === rightDays.length &&
      leftDays.every((day, index) => day === rightDays[index])
    );
  }

  if (left.type === "monthly" && right.type === "monthly") {
    return (
      left.at === right.at &&
      left.day === right.day &&
      left.timeZone === right.timeZone
    );
  }

  if (left.type === "interval" && right.type === "interval") {
    return left.everySeconds === right.everySeconds;
  }

  return false;
};

/** The rule, its Firing Window, and the next firing they allow. */
export type AutomationSchedule = {
  readonly recurrence: RecurrenceRule;
  readonly startsAt: number | null;
  readonly endsAt: number | null;
};

/** The next firing of one Automation. */
export type NextAutomationFiring = {
  /** The next firing inside the Firing Window, or null when none is left in it. */
  readonly inWindow: number | null;
  /** The next firing the rule alone allows; the row keeps it as `dueAt` while paused. */
  readonly candidate: number;
};

/**
 * The next firing of one Automation, with its Firing Window applied.
 *
 * A start bound anchors an interval: a future start is the first firing, and a
 * past start keeps the grid that starts there. Other rules look for the first
 * occurrence at or after the start. Both window ends count.
 * @param schedule - The rule and its optional window bounds.
 * @param input.from - The current due time.
 * @param input.after - Find the next firing after this instant.
 * @returns The next firing inside the window and the next firing of the rule.
 */
export const nextAutomationFiring = (
  schedule: AutomationSchedule,
  { from, after }: { from: number; after: number }
): NextAutomationFiring => {
  const { recurrence, startsAt, endsAt } = schedule;
  let candidate: number;

  if (recurrence.type === "interval") {
    const step = recurrence.everySeconds * 1000;

    candidate =
      startsAt === null
        ? nextOccurrence(recurrence, { from, after })
        : nextIntervalOccurrence(startsAt, step, after);
  } else {
    const searchAfter =
      startsAt !== null && startsAt > after ? startsAt - 1 : after;

    candidate = nextOccurrence(recurrence, { from, after: searchAfter });
  }

  return {
    candidate,
    inWindow: endsAt !== null && candidate > endsAt ? null : candidate,
  };
};
