/**
 * The shape of a run title, at the one place that writes it.
 *
 * A run is read down a column, so the stamp leads and the line says what the run
 * is about. The store writes the opening line, the title pass replaces it, and a
 * merged run moves the stamp: three writers, one rule.
 */
import { describe, expect, test } from "vitest";

import {
  automationRunStamp,
  automationRunSummary,
  automationRunTitle,
} from "../src/automation";

describe("automation run titles", () => {
  test("a run starts with its stamp and the opening line", () => {
    expect(
      automationRunTitle("2026-12-09 09:00", "Check the nightly build")
    ).toBe("2026-12-09 09:00 · Check the nightly build");
  });

  test("a line that says nothing leaves the stamp alone", () => {
    expect(automationRunTitle("2026-12-09 09:00", "   ")).toBe(
      "2026-12-09 09:00"
    );
  });

  test("the title pass keeps the stamp and replaces the line", () => {
    expect(
      automationRunSummary(
        "2026-12-09 09:00 · Check the nightly build",
        "Nightly build check"
      )
    ).toBe("2026-12-09 09:00 · Nightly build check");
  });

  test("a merged run moves the stamp and keeps the line", () => {
    expect(
      automationRunStamp(
        "2026-12-09 09:00 · Nightly build check",
        "2026-12-09 10:00"
      )
    ).toBe("2026-12-09 10:00 · Nightly build check");
  });

  test("a title that never had a line gains the stamp", () => {
    expect(automationRunStamp("2026-12-09 09:00", "2026-12-09 10:00")).toBe(
      "2026-12-09 10:00"
    );
  });
});
