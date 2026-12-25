import { describe, expect, test } from "vitest";

import {
  intervalSecondsForInput,
  isAutomationWindowEnded,
} from "../src/automation";
import type { RecurrenceRule } from "../src/automation";
import {
  nextAutomationFiring,
  nextOccurrence,
  recurrenceDraftSchema,
  renderRecurrence,
  resolveRecurrence,
  sameRecurrence,
} from "../src/automation-recurrence";
import { hostTimeZone, isTimeZone } from "../src/time-zone";

/** Write the expected value as an ISO instant, so a reader does not decode milliseconds. */
const instant = (iso: string): number => Date.parse(iso);

const SHANGHAI = "Asia/Shanghai";

const daily = (at = "09:00", timeZone = SHANGHAI): RecurrenceRule => ({
  type: "daily",
  at,
  timeZone,
});

const hourly = (minute = 30, timeZone = SHANGHAI): RecurrenceRule => ({
  type: "hourly",
  minute,
  timeZone,
});

describe(nextOccurrence, () => {
  test("picks today when the clock time is still ahead", () => {
    // At 08:30 in Shanghai, "daily at nine" means today at nine.
    const next = nextOccurrence(daily(), {
      from: instant("2026-11-17T00:30:00Z"),
      after: instant("2026-11-17T00:30:00Z"),
    });

    expect(next).toBe(instant("2026-11-17T09:00:00+08:00"));
  });

  test("is strict, so the current occurrence does not count", () => {
    const nine = instant("2026-11-17T09:00:00+08:00");

    expect(nextOccurrence(daily(), { from: nine, after: nine })).toBe(
      instant("2026-11-18T09:00:00+08:00")
    );
  });

  test("moves to tomorrow when the clock time has passed", () => {
    const next = nextOccurrence(daily(), {
      from: instant("2026-11-17T09:00:00+08:00"),
      after: instant("2026-11-17T10:00:00+08:00"),
    });

    expect(next).toBe(instant("2026-11-18T09:00:00+08:00"));
  });

  test("follows the local calendar across a spring-forward gap", () => {
    // 2026-03-08 in New York has no 02:30, so it moves to 03:30 (-04:00 = 07:30Z).
    const next = nextOccurrence(daily("02:30", "America/New_York"), {
      from: instant("2026-03-07T17:00:00Z"),
      after: instant("2026-03-07T17:00:00Z"),
    });

    expect(next).toBe(instant("2026-03-08T07:30:00Z"));
  });

  test("takes the first of two repeated local times", () => {
    // 2026-11-01 in New York has 01:30 twice; take the first (-04:00 = 05:30Z).
    const next = nextOccurrence(daily("01:30", "America/New_York"), {
      from: instant("2026-11-01T04:00:00Z"),
      after: instant("2026-11-01T04:00:00Z"),
    });

    expect(next).toBe(instant("2026-11-01T05:30:00Z"));
  });

  test("hourly lands on the next minute of the hour", () => {
    // At 08:30 in Shanghai, "hourly at :30" means today at 09:30.
    expect(
      nextOccurrence(hourly(30), {
        from: instant("2026-11-17T00:30:00Z"),
        after: instant("2026-11-17T00:30:00Z"),
      })
    ).toBe(instant("2026-11-17T09:30:00+08:00"));
  });

  test("hourly is strict, so the current minute does not count", () => {
    const nineThirty = instant("2026-11-17T09:30:00+08:00");

    expect(
      nextOccurrence(hourly(30), {
        from: nineThirty,
        after: nineThirty,
      })
    ).toBe(instant("2026-11-17T10:30:00+08:00"));
  });

  test("hourly follows the local clock across a spring-forward gap", () => {
    // 2026-03-08 in New York has no 02:30, so it moves to 03:30 (-04:00 = 07:30Z).
    expect(
      nextOccurrence(hourly(30, "America/New_York"), {
        from: instant("2026-03-08T06:45:00Z"),
        after: instant("2026-03-08T06:45:00Z"),
      })
    ).toBe(instant("2026-03-08T07:30:00Z"));
  });

  test("hourly takes the first of two repeated local times", () => {
    // 2026-11-01 in New York has 01:30 twice; take the first (-04:00 = 05:30Z).
    expect(
      nextOccurrence(hourly(30, "America/New_York"), {
        from: instant("2026-11-01T05:00:00Z"),
        after: instant("2026-11-01T05:00:00Z"),
      })
    ).toBe(instant("2026-11-01T05:30:00Z"));
  });

  test("weekly lands on the next listed weekday", () => {
    // 2026-11-17 is a Tuesday, and the rule accepts Monday only.
    const next = nextOccurrence(
      {
        type: "weekly",
        at: "09:00",
        weekdays: [1],
        timeZone: SHANGHAI,
      },
      {
        from: instant("2026-11-17T00:00:00Z"),
        after: instant("2026-11-17T00:00:00Z"),
      }
    );

    expect(next).toBe(instant("2026-11-23T09:00:00+08:00"));
  });

  test("monthly lands on its day, and clamps a missing day to the month end", () => {
    const monthly = (day: number): RecurrenceRule => ({
      type: "monthly",
      at: "09:00",
      day,
      timeZone: SHANGHAI,
    });

    expect(
      nextOccurrence(monthly(15), {
        from: instant("2026-11-17T00:00:00Z"),
        after: instant("2026-11-17T00:00:00Z"),
      })
    ).toBe(instant("2026-12-15T09:00:00+08:00"));
    expect(
      nextOccurrence(monthly(31), {
        from: instant("2026-02-01T00:00:00Z"),
        after: instant("2026-02-01T00:00:00Z"),
      })
    ).toBe(instant("2026-02-28T09:00:00+08:00"));
  });

  test("weekly with weekdays skips the weekend", () => {
    // 2026-11-20 is Friday 18:00, so the next working day is Monday.
    const next = nextOccurrence(
      {
        type: "weekly",
        at: "09:00",
        weekdays: [1, 2, 3, 4, 5],
        timeZone: SHANGHAI,
      },
      {
        from: instant("2026-11-20T10:00:00Z"),
        after: instant("2026-11-20T10:00:00Z"),
      }
    );

    expect(next).toBe(instant("2026-11-23T09:00:00+08:00"));
  });

  test("interval starts one step after the first occurrence", () => {
    expect(
      nextOccurrence(
        { type: "interval", everySeconds: 600 },
        { from: 1000, after: 1000 }
      )
    ).toBe(1000 + 600_000);
  });

  test("interval keeps its phase after several missed firings", () => {
    const step = 600_000;
    const from = 1000;

    expect(
      nextOccurrence(
        { type: "interval", everySeconds: 600 },
        { from, after: from + 3 * step }
      )
    ).toBe(from + 4 * step);

    // Half a step late does not move the phase.
    expect(
      nextOccurrence(
        { type: "interval", everySeconds: 600 },
        { from, after: from + 3 * step + step / 2 }
      )
    ).toBe(from + 4 * step);
  });

  test("interval keeps a due time that is still ahead of after", () => {
    const dueAt = 1000 + 600_000;

    expect(
      nextOccurrence(
        { type: "interval", everySeconds: 600 },
        { from: dueAt, after: 1000 }
      )
    ).toBe(dueAt);
  });
});

describe("the recurrence draft schema", () => {
  test("enforces the 60 second floor", () => {
    expect(
      recurrenceDraftSchema.safeParse({
        type: "interval",
        everySeconds: 59,
      }).success
    ).toBeFalsy();
    expect(
      recurrenceDraftSchema.safeParse({
        type: "interval",
        everySeconds: 60,
      }).success
    ).toBeTruthy();
  });

  test("accepts a minute of the hour and rejects one outside the hour", () => {
    expect(
      recurrenceDraftSchema.safeParse({ type: "hourly", minute: 0 }).success
    ).toBeTruthy();
    expect(
      recurrenceDraftSchema.safeParse({ type: "hourly", minute: 59 }).success
    ).toBeTruthy();
    expect(
      recurrenceDraftSchema.safeParse({ type: "hourly", minute: 60 }).success
    ).toBeFalsy();
    expect(
      recurrenceDraftSchema.safeParse({ type: "hourly", minute: 1.5 }).success
    ).toBeFalsy();
  });

  test("rejects empty weekdays, an impossible day, and a malformed time", () => {
    expect(
      recurrenceDraftSchema.safeParse({
        type: "weekly",
        at: "09:00",
        weekdays: [],
      }).success
    ).toBeFalsy();
    expect(
      recurrenceDraftSchema.safeParse({
        type: "monthly",
        at: "09:00",
        day: 32,
      }).success
    ).toBeFalsy();
    expect(
      recurrenceDraftSchema.safeParse({
        type: "daily",
        at: "9:00",
      }).success
    ).toBeFalsy();
  });
});

describe(resolveRecurrence, () => {
  test("fills the session time zone when the model omits one", () => {
    expect(
      resolveRecurrence({ type: "daily", at: "09:00" }, SHANGHAI)
    ).toStrictEqual({ type: "daily", at: "09:00", timeZone: SHANGHAI });
  });

  test("fills the time zone of an hourly rule", () => {
    expect(
      resolveRecurrence({ type: "hourly", minute: 30 }, SHANGHAI)
    ).toStrictEqual({ type: "hourly", minute: 30, timeZone: SHANGHAI });
  });

  test("keeps an explicit time zone", () => {
    expect(
      resolveRecurrence(
        { type: "daily", at: "09:00", timeZone: "Europe/Berlin" },
        SHANGHAI
      )
    ).toMatchObject({ timeZone: "Europe/Berlin" });
  });

  test("sorts and dedupes the weekdays", () => {
    expect(
      resolveRecurrence(
        { type: "weekly", at: "09:00", weekdays: [5, 1, 5] },
        SHANGHAI
      )
    ).toMatchObject({ weekdays: [1, 5] });
  });

  test("interval carries no time zone", () => {
    expect(
      resolveRecurrence({ type: "interval", everySeconds: 600 }, SHANGHAI)
    ).toStrictEqual({ type: "interval", everySeconds: 600 });
  });

  test("monthly fills the session time zone and keeps the day", () => {
    expect(
      resolveRecurrence({ type: "monthly", at: "09:00", day: 15 }, SHANGHAI)
    ).toStrictEqual({
      type: "monthly",
      at: "09:00",
      day: 15,
      timeZone: SHANGHAI,
    });
  });
});

describe(renderRecurrence, () => {
  test("names the clock time and the time zone", () => {
    expect(renderRecurrence(daily())).toBe("daily 09:00 Asia/Shanghai");
  });

  test("writes an hourly rule with its minute of the hour", () => {
    expect(renderRecurrence(hourly(5))).toBe("every hour at :05 Asia/Shanghai");
  });

  test("calls the working week what the user calls it", () => {
    expect(
      renderRecurrence({
        type: "weekly",
        at: "09:00",
        weekdays: [1, 2, 3, 4, 5],
        timeZone: SHANGHAI,
      })
    ).toBe("every weekday 09:00 Asia/Shanghai");
  });

  test("names the weekend", () => {
    expect(
      renderRecurrence({
        type: "weekly",
        at: "10:00",
        weekdays: [6, 7],
        timeZone: SHANGHAI,
      })
    ).toBe("every weekend 10:00 Asia/Shanghai");
  });

  test("names a single day and a list of days", () => {
    expect(
      renderRecurrence({
        type: "weekly",
        at: "09:00",
        weekdays: [3],
        timeZone: SHANGHAI,
      })
    ).toBe("every Wednesday 09:00 Asia/Shanghai");

    expect(
      renderRecurrence({
        type: "weekly",
        at: "09:00",
        weekdays: [1, 3],
        timeZone: SHANGHAI,
      })
    ).toBe("every Monday, Wednesday 09:00 Asia/Shanghai");
  });

  test("writes an interval in hours, minutes, or seconds", () => {
    expect(renderRecurrence({ type: "interval", everySeconds: 7200 })).toBe(
      "every 2 hours"
    );
    expect(renderRecurrence({ type: "interval", everySeconds: 3600 })).toBe(
      "every hour"
    );
    expect(renderRecurrence({ type: "interval", everySeconds: 5400 })).toBe(
      "every 90 minutes"
    );
    expect(renderRecurrence({ type: "interval", everySeconds: 60 })).toBe(
      "every minute"
    );
    expect(renderRecurrence({ type: "interval", everySeconds: 90 })).toBe(
      "every 90 seconds"
    );
  });

  test("writes a monthly rule", () => {
    expect(
      renderRecurrence({
        type: "monthly",
        at: "09:00",
        day: 15,
        timeZone: SHANGHAI,
      })
    ).toBe("monthly on day 15 at 09:00 Asia/Shanghai");
  });
});

describe(nextAutomationFiring, () => {
  const minute = 60_000;

  test("starts an interval at a future start and keeps a past start as its phase", () => {
    const start = instant("2026-12-25T09:00:00+08:00");
    const rule: RecurrenceRule = { type: "interval", everySeconds: 600 };

    expect(
      nextAutomationFiring(
        { recurrence: rule, startsAt: start, endsAt: null },
        { from: start - minute, after: start - minute }
      )
    ).toStrictEqual({ candidate: start, inWindow: start });
    expect(
      nextAutomationFiring(
        { recurrence: rule, startsAt: start, endsAt: null },
        { from: start, after: start + 25 * minute }
      )
    ).toStrictEqual({
      candidate: start + 30 * minute,
      inWindow: start + 30 * minute,
    });
  });

  test("includes an occurrence exactly at either window bound", () => {
    const rule = daily();
    const start = instant("2026-11-17T09:00:00+08:00");
    const end = instant("2026-11-18T09:00:00+08:00");
    const before = instant("2026-11-16T00:00:00Z");

    expect(
      nextAutomationFiring(
        { recurrence: rule, startsAt: start, endsAt: end },
        { from: before, after: before }
      )
    ).toStrictEqual({ candidate: start, inWindow: start });
    expect(
      nextAutomationFiring(
        { recurrence: rule, startsAt: start, endsAt: start },
        { from: before, after: before }
      )
    ).toStrictEqual({ candidate: start, inWindow: start });
    expect(
      nextAutomationFiring(
        { recurrence: rule, startsAt: start, endsAt: end },
        { from: start, after: end + minute }
      )
    ).toStrictEqual({
      candidate: end + 24 * 60 * minute,
      inWindow: null,
    });
  });

  test("accepts an open window and no window", () => {
    const rule = daily();
    const before = instant("2026-11-17T10:00:00+08:00");
    const next = instant("2026-11-18T09:00:00+08:00");

    expect(
      nextAutomationFiring(
        { recurrence: rule, startsAt: null, endsAt: null },
        { from: before, after: before }
      )
    ).toStrictEqual({ candidate: next, inWindow: next });
  });

  test("keeps a pending interval due time when it is still ahead", () => {
    const rule: RecurrenceRule = { type: "interval", everySeconds: 600 };
    const dueAt = instant("2026-11-17T10:00:00+08:00");

    expect(
      nextAutomationFiring(
        { recurrence: rule, startsAt: null, endsAt: null },
        { from: dueAt, after: dueAt - minute }
      )
    ).toStrictEqual({ candidate: dueAt, inWindow: dueAt });
  });
});

describe(sameRecurrence, () => {
  test("compares rules by their meaning", () => {
    expect(sameRecurrence(daily(), daily())).toBeTruthy();
    expect(sameRecurrence(daily(), daily("10:00"))).toBeFalsy();
    expect(
      sameRecurrence(
        { type: "weekly", at: "09:00", weekdays: [5, 1], timeZone: SHANGHAI },
        { type: "weekly", at: "09:00", weekdays: [1, 5], timeZone: SHANGHAI }
      )
    ).toBeTruthy();
  });

  test("compares hourly rules by their minute and time zone", () => {
    expect(sameRecurrence(hourly(30), hourly(30))).toBeTruthy();
    expect(sameRecurrence(hourly(30), hourly(31))).toBeFalsy();
    expect(sameRecurrence(hourly(30), hourly(30, "Europe/Berlin"))).toBeFalsy();
  });

  test("compares monthly and interval rules by their fields", () => {
    const monthly = (day: number) =>
      ({ type: "monthly", at: "09:00", day, timeZone: SHANGHAI }) as const;

    expect(sameRecurrence(monthly(15), monthly(15))).toBeTruthy();
    expect(sameRecurrence(monthly(15), monthly(16))).toBeFalsy();
    expect(
      sameRecurrence(
        { type: "interval", everySeconds: 60 },
        { type: "interval", everySeconds: 60 }
      )
    ).toBeTruthy();
    expect(
      sameRecurrence(
        { type: "interval", everySeconds: 60 },
        { type: "interval", everySeconds: 120 }
      )
    ).toBeFalsy();
  });
});

describe(isTimeZone, () => {
  test("accepts a known zone and refuses an unknown one", () => {
    expect(isTimeZone(SHANGHAI)).toBeTruthy();
    expect(isTimeZone("Mars/Olympus")).toBeFalsy();
  });
});

describe(hostTimeZone, () => {
  test("returns a zone the formatter accepts", () => {
    expect(isTimeZone(hostTimeZone())).toBeTruthy();
  });
});

describe(isAutomationWindowEnded, () => {
  test("ends only after the end bound", () => {
    expect(isAutomationWindowEnded({ endsAt: 1000 }, 999)).toBeFalsy();
    expect(isAutomationWindowEnded({ endsAt: 1000 }, 1000)).toBeFalsy();
    expect(isAutomationWindowEnded({ endsAt: 1000 }, 1001)).toBeTruthy();
    expect(isAutomationWindowEnded({ endsAt: null }, 1001)).toBeFalsy();
  });
});

describe(intervalSecondsForInput, () => {
  test("reads whole seconds from a value and its unit", () => {
    expect(intervalSecondsForInput(1, "minute")).toStrictEqual({
      seconds: 60,
      whole: true,
    });
    expect(intervalSecondsForInput(1.5, "hour")).toStrictEqual({
      seconds: 5400,
      whole: true,
    });
  });

  test("accepts the float noise of a stored minute value", () => {
    expect(intervalSecondsForInput(62 / 60, "minute")).toStrictEqual({
      seconds: 62,
      whole: true,
    });
    expect(intervalSecondsForInput(123 / 60, "minute")).toStrictEqual({
      seconds: 123,
      whole: true,
    });
  });

  test("refuses a value between whole seconds", () => {
    expect(intervalSecondsForInput(1.01, "minute").whole).toBeFalsy();
    expect(intervalSecondsForInput(0.999_999_99, "minute").whole).toBeFalsy();
    expect(intervalSecondsForInput(1.000_000_01, "minute").whole).toBeFalsy();
  });

  test("refuses a non-finite value", () => {
    expect(intervalSecondsForInput(Number.NaN, "minute").whole).toBeFalsy();
    expect(
      intervalSecondsForInput(Number.POSITIVE_INFINITY, "minute").whole
    ).toBeFalsy();
  });
});
