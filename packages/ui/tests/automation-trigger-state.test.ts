import type { Automation } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import {
  triggerDraftFromAutomation,
  triggerDraftProblems,
  triggerDraftRecurrence,
  triggerDraftWindow,
  triggerDraftWindowOn,
  triggerPreviewFrom,
} from "../src/blocks/automations/automation-trigger-state";

const fixture = (overrides: Partial<Automation> = {}): Automation => ({
  approvalPolicy: "edit",
  botId: "default",
  createdAt: 0,
  dueAt: Date.parse("2026-12-25T01:00:00Z"),
  enabled: true,
  runGuard: null,
  endsAt: null,
  id: "automation-1",
  mergedSessionId: null,
  model: null,
  modelEffort: null,
  name: null,
  outputMode: "merged",
  projectId: null,
  computerId: null,
  prompt: "Check the build.",
  recurrence: {
    at: "09:00",
    timeZone: "Asia/Shanghai",
    type: "daily",
  },
  sourceSessionId: null,
  startsAt: null,
  updatedAt: 0,
  ...overrides,
});

describe(triggerDraftFromAutomation, () => {
  test("reads a monthly rule and its two window bounds", () => {
    const startsAt = Date.parse("2026-12-01T01:00:00Z");
    const endsAt = Date.parse("2027-01-01T10:00:00Z");
    const automation = fixture({
      endsAt,
      recurrence: {
        at: "10:30",
        day: 15,
        timeZone: "Asia/Shanghai",
        type: "monthly",
      },
      startsAt,
    });
    const draft = triggerDraftFromAutomation(automation);

    expect(draft).toMatchObject({
      at: "10:30",
      monthlyDay: 15,
      recurrenceKind: "monthly",
      windowEnabled: true,
    });
    expect(triggerDraftWindow(draft, automation)).toStrictEqual({
      endsAt,
      startsAt,
    });
    expect(triggerDraftRecurrence(draft, "Asia/Shanghai")).toStrictEqual({
      at: "10:30",
      day: 15,
      timeZone: "Asia/Shanghai",
      type: "monthly",
    });
  });

  test("keeps a legacy interval that is not a whole hour", () => {
    const draft = triggerDraftFromAutomation(
      fixture({
        recurrence: { everySeconds: 450, type: "interval" },
      })
    );

    expect(draft.recurrenceKind).toBe("interval");
    expect(draft.intervalUnit).toBe("minute");
    expect(draft.intervalValue).toBe(7.5);
    expect(triggerDraftRecurrence(draft, "Asia/Shanghai")).toStrictEqual({
      everySeconds: 450,
      type: "interval",
    });
  });

  test("round-trips a stored interval that is not a whole minute", () => {
    const automation = fixture({
      recurrence: { everySeconds: 62, type: "interval" },
    });
    const draft = triggerDraftFromAutomation(automation);
    const now = Date.parse("2026-12-25T02:00:00Z");

    expect(triggerDraftProblems(draft, automation)).toStrictEqual([]);
    expect(triggerDraftRecurrence(draft, "Asia/Shanghai")).toStrictEqual({
      everySeconds: 62,
      type: "interval",
    });
    expect(triggerPreviewFrom(draft, automation, now)).toBe(automation.dueAt);
  });

  test("reads and writes the minute of an hourly rule", () => {
    const automation = fixture({
      recurrence: { minute: 30, timeZone: "Asia/Shanghai", type: "hourly" },
    });
    const draft = triggerDraftFromAutomation(automation);

    expect(draft.recurrenceKind).toBe("hourly");
    expect(draft.minute).toBe(30);
    expect(triggerDraftProblems(draft, automation)).toStrictEqual([]);
    expect(triggerDraftRecurrence(draft, "Asia/Shanghai")).toStrictEqual({
      minute: 30,
      timeZone: "Asia/Shanghai",
      type: "hourly",
    });
  });
});

describe(triggerDraftWindow, () => {
  test("keeps sub-minute bound instants that the input does not change", () => {
    const startsAt = Date.parse("2026-12-01T01:00:30.500Z");
    const endsAt = Date.parse("2026-12-02T03:04:05.600Z");
    const automation = fixture({ endsAt, startsAt });
    const draft = triggerDraftFromAutomation(automation);

    expect(triggerDraftWindow(draft, automation)).toStrictEqual({
      endsAt,
      startsAt,
    });
    expect(
      triggerDraftWindow({ ...draft, endsAt: "2026-12-03T04:05" }, automation)
    ).toStrictEqual({
      endsAt: new Date("2026-12-03T04:05").getTime(),
      startsAt,
    });
    expect(
      triggerDraftWindow({ ...draft, windowEnabled: false }, automation)
    ).toStrictEqual({ endsAt: null, startsAt: null });
  });
});

describe(triggerDraftWindowOn, () => {
  test("starts an empty window at the current local minute", () => {
    const now = new Date(2026, 11, 25, 10, 3, 45).getTime();

    expect(
      triggerDraftWindowOn(triggerDraftFromAutomation(null), now)
    ).toStrictEqual({
      endsAt: "2026-12-25T10:03",
      startsAt: "2026-12-25T10:03",
      windowEnabled: true,
    });
  });

  test("keeps a window that already has a bound", () => {
    const draft = {
      ...triggerDraftFromAutomation(null),
      startsAt: "2026-12-25T09:00",
    };

    expect(triggerDraftWindowOn(draft, Date.now())).toStrictEqual({
      windowEnabled: true,
    });
  });
});

describe(triggerDraftProblems, () => {
  test("accepts one open window end and no window at all", () => {
    const base = triggerDraftFromAutomation(null);

    expect(
      triggerDraftProblems(
        {
          ...base,
          startsAt: "2026-12-25T09:00",
          windowEnabled: true,
        },
        null
      )
    ).toStrictEqual([]);
    expect(triggerDraftProblems(base, null)).toStrictEqual([]);
  });

  test("refuses a window that ends before it starts", () => {
    const base = triggerDraftFromAutomation(null);

    expect(
      triggerDraftProblems(
        {
          ...base,
          endsAt: "2026-12-25T08:00",
          startsAt: "2026-12-25T09:00",
          windowEnabled: true,
        },
        null
      )
    ).toContain("window");
  });

  test("refuses an unreadable window value", () => {
    const base = triggerDraftFromAutomation(null);

    expect(
      triggerDraftProblems(
        {
          ...base,
          startsAt: "not-a-date",
          windowEnabled: true,
        },
        null
      )
    ).toContain("window");
  });

  test("keeps the stored instant when it validates a changed window", () => {
    const automation = fixture({
      endsAt: Date.parse("2026-12-01T02:00:00Z"),
      startsAt: Date.parse("2026-12-01T01:00:30.500Z"),
    });
    const draft = triggerDraftFromAutomation(automation);

    expect(
      triggerDraftProblems({ ...draft, endsAt: draft.startsAt }, automation)
    ).toContain("window");
    expect(
      triggerDraftProblems({ ...draft, endsAt: draft.startsAt }, null)
    ).toStrictEqual([]);
  });

  test("enforces one minute and the monthly day range", () => {
    const base = triggerDraftFromAutomation(null);

    expect(
      triggerDraftProblems(
        {
          ...base,
          intervalUnit: "minute",
          intervalValue: 0.5,
          recurrenceKind: "interval",
        },
        null
      )
    ).toContain("interval");
    expect(
      triggerDraftProblems(
        {
          ...base,
          intervalUnit: "minute",
          intervalValue: 1,
          recurrenceKind: "interval",
        },
        null
      )
    ).toStrictEqual([]);
    expect(
      triggerDraftProblems(
        {
          ...base,
          monthlyDay: 32,
          recurrenceKind: "monthly",
        },
        null
      )
    ).toContain("monthlyDay");
  });

  test("refuses a fraction of a second", () => {
    const base = triggerDraftFromAutomation(null);

    expect(
      triggerDraftProblems(
        {
          ...base,
          intervalUnit: "minute",
          intervalValue: 1.01,
          recurrenceKind: "interval",
        },
        null
      )
    ).toContain("interval");
  });

  test("refuses an empty weekday set and a malformed time", () => {
    const base = triggerDraftFromAutomation(null);

    expect(
      triggerDraftProblems(
        {
          ...base,
          recurrenceKind: "weekly",
          weekdays: [],
        },
        null
      )
    ).toContain("weekdays");
    expect(
      triggerDraftProblems(
        {
          ...base,
          at: "9:00",
          recurrenceKind: "daily",
        },
        null
      )
    ).toContain("at");
  });

  test("accepts a minute of the hour and refuses one outside it", () => {
    const base = triggerDraftFromAutomation(null);

    expect(
      triggerDraftProblems(
        { ...base, minute: 30, recurrenceKind: "hourly" },
        null
      )
    ).toStrictEqual([]);
    expect(
      triggerDraftProblems(
        { ...base, minute: 60, recurrenceKind: "hourly" },
        null
      )
    ).toContain("minute");
  });
});

describe(triggerPreviewFrom, () => {
  test("keeps the phase of an unchanged interval", () => {
    const automation = fixture({
      recurrence: { everySeconds: 3600, type: "interval" },
    });
    const draft = triggerDraftFromAutomation(automation);
    const now = Date.parse("2026-12-25T02:00:00Z");

    expect(triggerPreviewFrom(draft, automation, now)).toBe(automation.dueAt);
    expect(
      triggerPreviewFrom({ ...draft, intervalValue: 2 }, automation, now)
    ).toBe(now);
    expect(
      triggerPreviewFrom(draft, { ...automation, enabled: false }, now)
    ).toBe(automation.dueAt);
  });

  test("does not keep the phase of an interval between whole seconds", () => {
    const automation = fixture({
      recurrence: { everySeconds: 3600, type: "interval" },
    });
    const draft = {
      ...triggerDraftFromAutomation(automation),
      intervalUnit: "minute" as const,
      intervalValue: 60.000_000_1,
    };
    const now = Date.parse("2026-12-25T02:00:00Z");

    expect(triggerPreviewFrom(draft, automation, now)).toBe(now);
  });
});
