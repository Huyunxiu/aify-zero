import { describe, expect, test } from "vitest";

import { everyStepParts } from "../.storybook/fixtures/turn";
import "../src/i18n";
import {
  silentStepTypes,
  stepViews,
  StepView,
} from "../src/blocks/steps/registry";
import { getPartStatus } from "../src/blocks/tool-step";
import { renderWithOpener } from "./support/subagent-opener";

/**
 * The every-step story is only as complete as its parts.
 *
 * The registry is the list of views the transcript can draw, so a fixture part
 * for every rendered type is what keeps that story honest: a new view fails
 * here until someone gives it a part.
 */
describe("the assistant message fixtures", () => {
  test("cover every step view that draws something", () => {
    const covered = new Set<string>(everyStepParts().map((part) => part.type));

    const missing = Object.keys(stepViews).filter(
      (type) => !silentStepTypes.has(type) && !covered.has(type)
    );

    expect(missing).toStrictEqual([]);
  });

  test("name only parts the registry knows", () => {
    const known = new Set(Object.keys(stepViews));

    const unknown = everyStepParts()
      .map((part) => part.type)
      .filter((type) => !known.has(type));

    expect(unknown).toStrictEqual([]);
  });

  test("draw every part without a failure", () => {
    for (const part of everyStepParts()) {
      const markup = renderWithOpener(
        <StepView part={part} status={getPartStatus(part, "done")} />
      );

      expect(markup.length).toBeGreaterThan(0);
    }
  });
});
