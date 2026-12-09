import { describe, expect, test } from "vitest";

import {
  composeAutomationText,
  composeAutomationTurn,
} from "../../src/automations/notice.js";
import type { AutomationFiring } from "../../src/automations/notice.js";

/** One firing of one Automation, with the fields a notice reads. */
const firing = (
  overrides: Partial<AutomationFiring> = {}
): AutomationFiring => ({
  automationId: "automation-1",
  name: "Nightly build check",
  prompt: "Check that the nightly build passed.",
  recurrence: { type: "daily", at: "09:00", timeZone: "Asia/Shanghai" },
  dueAt: 600_000,
  firedAt: 660_000,
  nextDueAt: 600_000 + 23 * 60 * 60_000,
  ...overrides,
});

describe(composeAutomationText, () => {
  test("names the automation, the rule, and the task", () => {
    const text = composeAutomationText(firing());

    expect(text).toContain('automation "Nightly build check" fired');
    expect(text).toContain("daily 09:00 Asia/Shanghai");
    expect(text).toContain("Task: Check that the nightly build passed.");
    expect(text).toContain("Finish this task, then stop.");
  });

  test("says when it fires again", () => {
    const text = composeAutomationText(
      firing({ nextDueAt: 660_000 + 23 * 60 * 60_000 })
    );

    expect(text).toContain("Next: in 23 hours.");
  });

  test("keeps a normal delay out of the text", () => {
    const text = composeAutomationText(
      firing({
        firedAt: 600_000 + 30_000,
        nextDueAt: 600_000 + 24 * 60 * 60_000,
      })
    );

    expect(text).not.toContain("It was due");
  });

  test("says how late it was after downtime", () => {
    const text = composeAutomationText(
      firing({
        firedAt: 600_000 + 4 * 60 * 60_000,
        nextDueAt: 600_000 + 28 * 60 * 60_000,
      })
    );

    expect(text).toContain("It was due 4 hours ago");
    expect(text).toContain("This is one catch-up run.");
  });

  test("renders an interval rule in plain words", () => {
    const text = composeAutomationText(
      firing({
        recurrence: { type: "interval", everySeconds: 7200 },
        nextDueAt: 660_000 + 2 * 60 * 60_000,
      })
    );

    expect(text).toContain("(every 2 hours)");
  });
});

describe(composeAutomationTurn, () => {
  test("is a done user turn whose step carries the automation source", () => {
    const turn = composeAutomationTurn(firing());

    expect(turn).toMatchObject({
      type: "user",
      status: "done",
      createdAt: 660_000,
    });

    const [step] = turn.content;
    expect(step).toMatchObject({ source: "automation", status: "done" });
    expect(step?.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("Check that the nightly build passed."),
    });
  });
});
