/** The trigger a person is editing in the prototype. */

export type TriggerKind = "interval" | "daily" | "weekly" | "monthly";

export type IntervalUnit = "minute" | "hour";

export type TriggerDraft = {
  kind: TriggerKind;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  at: string;
  weekdays: number[];
  monthlyDay: number;
  windowEnabled: boolean;
  startsAt: string;
  endsAt: string;
};

/** Which fields of a draft are not valid. */
export type TriggerProblems = {
  interval: boolean;
  at: boolean;
  weekdays: boolean;
  monthlyDay: boolean;
  window: boolean;
};

const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

const DAY_MS = 86_400_000;

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

const pad = (value: number): string => String(value).padStart(2, "0");

/** A Date as the value of a datetime-local input, in the browser time zone. */
export function localDateTimeValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The first draft: weekdays at nine, with an unused window ready to open. */
export function createTriggerDraft(now: number): TriggerDraft {
  const start = new Date(now);
  start.setDate(start.getDate() + 1);
  start.setHours(9, 0, 0, 0);

  const end = new Date(now);
  end.setDate(end.getDate() + 30);
  end.setHours(18, 0, 0, 0);

  return {
    kind: "weekly",
    intervalValue: 2,
    intervalUnit: "hour",
    at: "09:00",
    weekdays: [1, 2, 3, 4, 5],
    monthlyDay: 15,
    windowEnabled: false,
    startsAt: localDateTimeValue(start),
    endsAt: localDateTimeValue(end),
  };
}

export function triggerProblems(draft: TriggerDraft): TriggerProblems {
  const interval =
    draft.kind === "interval" &&
    (!Number.isInteger(draft.intervalValue) || draft.intervalValue < 1);

  const at = draft.kind !== "interval" && !CLOCK_TIME.test(draft.at);

  const weekdays = draft.kind === "weekly" && draft.weekdays.length === 0;

  const monthlyDay =
    draft.kind === "monthly" &&
    (!Number.isInteger(draft.monthlyDay) ||
      draft.monthlyDay < 1 ||
      draft.monthlyDay > 31);

  let window = false;

  if (draft.windowEnabled) {
    const start = dateTimeValue(draft.startsAt);
    const end = dateTimeValue(draft.endsAt);
    window = start !== null && end !== null && start > end;
  }

  return { interval, at, weekdays, monthlyDay, window };
}

export function hasTriggerProblem(problems: TriggerProblems): boolean {
  return (
    problems.interval ||
    problems.at ||
    problems.weekdays ||
    problems.monthlyDay ||
    problems.window
  );
}

const dateTimeValue = (value: string): number | null => {
  if (value === "") {
    return null;
  }

  const timestamp = new Date(value).getTime();

  return Number.isNaN(timestamp) ? null : timestamp;
};

const parseClockTime = (
  at: string
): { hour: number; minute: number } | null => {
  const match = CLOCK_TIME.exec(at);

  if (match === null) {
    return null;
  }

  const [hour, minute] = at.split(":").map(Number);

  if (hour === undefined || minute === undefined) {
    return null;
  }

  return { hour, minute };
};

/** The next wall-clock firing of daily, weekly, and monthly rules. */
const nextCalendarRun = (draft: TriggerDraft, after: number): number | null => {
  const clock = parseClockTime(draft.at);

  if (clock === null) {
    return null;
  }

  const { hour, minute } = clock;
  const base = new Date(after);

  if (draft.kind === "daily") {
    for (let offset = 0; offset <= 2; offset += 1) {
      const candidate = new Date(
        base.getFullYear(),
        base.getMonth(),
        base.getDate() + offset,
        hour,
        minute,
        0,
        0
      ).getTime();

      if (candidate > after) {
        return candidate;
      }
    }

    return null;
  }

  if (draft.kind === "weekly") {
    for (let offset = 0; offset <= 7; offset += 1) {
      const date = new Date(
        base.getFullYear(),
        base.getMonth(),
        base.getDate() + offset
      );
      const weekday = date.getDay() === 0 ? 7 : date.getDay();

      if (!draft.weekdays.includes(weekday)) {
        continue;
      }

      const candidate = new Date(
        base.getFullYear(),
        base.getMonth(),
        base.getDate() + offset,
        hour,
        minute,
        0,
        0
      ).getTime();

      if (candidate > after) {
        return candidate;
      }
    }

    return null;
  }

  if (draft.kind === "monthly") {
    for (let offset = 0; offset <= 2; offset += 1) {
      const first = new Date(base.getFullYear(), base.getMonth() + offset, 1);
      const year = first.getFullYear();
      const month = first.getMonth();
      const lastDay = new Date(year, month + 1, 0).getDate();
      const day = Math.min(draft.monthlyDay, lastDay);
      const candidate = new Date(
        year,
        month,
        day,
        hour,
        minute,
        0,
        0
      ).getTime();

      if (candidate > after) {
        return candidate;
      }
    }

    return null;
  }

  return null;
};

/**
 * The next firing after `after`, in the browser time zone.
 *
 * The prototype reads a new interval with no start as starting now. A given
 * start anchors an interval, and both ends of a window count.
 */
export function nextTriggerRun(
  draft: TriggerDraft,
  after: number
): number | null {
  if (hasTriggerProblem(triggerProblems(draft))) {
    return null;
  }

  const startsAt = draft.windowEnabled ? dateTimeValue(draft.startsAt) : null;
  const endsAt = draft.windowEnabled ? dateTimeValue(draft.endsAt) : null;

  let candidate: number | null;

  if (draft.kind === "interval") {
    const step =
      draft.intervalValue *
      (draft.intervalUnit === "hour" ? 3_600_000 : 60_000);
    const anchor = startsAt ?? after;

    candidate =
      anchor > after
        ? anchor
        : anchor + (Math.floor((after - anchor) / step) + 1) * step;
  } else {
    const searchAfter =
      startsAt !== null && startsAt > after ? startsAt - 1 : after;

    candidate = nextCalendarRun(draft, searchAfter);
  }

  if (candidate === null) {
    return null;
  }

  if (startsAt !== null && candidate < startsAt) {
    return null;
  }

  if (endsAt !== null && candidate > endsAt) {
    return null;
  }

  return candidate;
}

/** The next `count` firings of the draft, in order. */
export function upcomingTriggerRuns(
  draft: TriggerDraft,
  now: number,
  count: number
): number[] {
  const runs: number[] = [];
  let after = now;

  for (let index = 0; index < count; index += 1) {
    const next = nextTriggerRun(draft, after);

    if (next === null) {
      break;
    }

    runs.push(next);
    after = next;
  }

  return runs;
}

const dayStart = (value: number): number => {
  const date = new Date(value);

  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate()
  ).getTime();
};

/** One firing as a reader says it: a relative day and a clock time. */
export function formatRunTime(
  timestamp: number,
  now: number,
  language: string,
  today: string,
  tomorrow: string
): string {
  const dayDifference = Math.round(
    (dayStart(timestamp) - dayStart(now)) / DAY_MS
  );

  const day =
    dayDifference === 0
      ? today
      : dayDifference === 1
        ? tomorrow
        : new Intl.DateTimeFormat(language, {
            day: "numeric",
            month: "short",
            weekday: "short",
          }).format(timestamp);

  const clock = new Intl.DateTimeFormat(language, {
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
  }).format(timestamp);

  return `${day} ${clock}`;
}

/** The seven days of the week that contains `now`, Monday first. */
export function currentWeekDays(
  now: number
): { weekday: number; date: number }[] {
  const base = new Date(now);
  const weekday = base.getDay() === 0 ? 7 : base.getDay();
  const monday = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() - (weekday - 1)
  );

  return WEEKDAYS.map((day) => {
    const date = new Date(
      monday.getFullYear(),
      monday.getMonth(),
      monday.getDate() + (day - 1)
    );

    return { date: date.getDate(), weekday: day };
  });
}

/** The month of `now`: the leading blank cells and the day count. */
export function currentMonth(now: number): {
  leading: number;
  days: number;
  year: number;
  month: number;
} {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = date.getMonth();
  const firstWeekday = new Date(year, month, 1).getDay();
  const leading = firstWeekday === 0 ? 6 : firstWeekday - 1;
  const days = new Date(year, month + 1, 0).getDate();

  return { days, leading, month, year };
}
