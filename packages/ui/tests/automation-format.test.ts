import { describe, expect, test } from "vitest";

import {
  describeNextRun,
  describeRule,
} from "../src/blocks/automations/automation-format";
import type {
  NextRunWords,
  RecurrenceWords,
} from "../src/blocks/automations/automation-format";

const words: RecurrenceWords = {
  hourly: (minute) => `Hourly at :${minute}`,
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  interval: "Interval",
  weekday: (day) => `D${day}`,
};

const every = (unit: "hour" | "minute", count: number): string =>
  unit === "hour" ? `Every ${count} hours` : `Every ${count} minutes`;

const nextRunWords: NextRunWords = {
  today: "Today",
  tomorrow: "Tomorrow",
};

describe(describeRule, () => {
  test("names an hourly rule with its minute of the hour", () => {
    expect(
      describeRule(
        { type: "hourly", minute: 5, timeZone: "Asia/Shanghai" },
        words,
        every
      )
    ).toBe("Hourly at :05");
  });

  test("names a daily rule without the clock time or time zone", () => {
    expect(
      describeRule(
        { type: "daily", at: "09:00", timeZone: "Asia/Shanghai" },
        words,
        every
      )
    ).toBe("Daily");
  });

  test("names a weekly rule with its weekdays", () => {
    expect(
      describeRule(
        {
          type: "weekly",
          at: "09:00",
          weekdays: [1, 4],
          timeZone: "Asia/Shanghai",
        },
        words,
        every
      )
    ).toBe("Weekly D1, D4");
  });

  test("names a monthly rule with its day", () => {
    expect(
      describeRule(
        {
          type: "monthly",
          at: "09:00",
          day: 15,
          timeZone: "Asia/Shanghai",
        },
        words,
        every
      )
    ).toBe("Monthly 15");
  });

  test("names whole-hour, whole-minute, and second intervals", () => {
    expect(
      describeRule({ type: "interval", everySeconds: 21_600 }, words, every)
    ).toBe("Every 6 hours");
    expect(
      describeRule({ type: "interval", everySeconds: 300 }, words, every)
    ).toBe("Every 5 minutes");
    expect(
      describeRule({ type: "interval", everySeconds: 90 }, words, every)
    ).toBe("Interval 90s");
  });
});

describe(describeNextRun, () => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();

  test("names today and tomorrow, then shows the clock time", () => {
    const today = new Date(2026, 11, 18, 22, 0, 0).getTime();
    const tomorrow = new Date(2026, 11, 19, 9, 30, 0).getTime();

    expect(describeNextRun(today, now, "en-US", nextRunWords)).toBe(
      "Today 22:00"
    );
    expect(describeNextRun(tomorrow, now, "en-US", nextRunWords)).toBe(
      "Tomorrow 09:30"
    );
  });

  test("names a later day by date and shows the clock time", () => {
    const later = new Date(2026, 11, 25, 8, 30, 0).getTime();

    expect(describeNextRun(later, now, "en-US", nextRunWords)).toBe(
      "Fri, Dec 25 08:30"
    );
  });
});
