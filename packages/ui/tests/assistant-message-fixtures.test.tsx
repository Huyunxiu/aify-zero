import { describe, expect, test, vi } from "vitest";

import { everyStepParts, stepChainTurn } from "../.storybook/fixtures/turn";
import type { ApprovalCase } from "../.storybook/fixtures/turn";
import {
  silentStepTypes,
  stepViews,
  StepView,
} from "../src/blocks/steps/registry";
import { AssistantMessage } from "../src/blocks/transcript/assistant-message";
import "../src/i18n";
import type { ToolApprovalAnswer } from "../src/blocks/transcript/chain-of-turn";
import { getPartStatus } from "../src/blocks/transcript/tool-step";
import { renderWithOpener } from "./support/subagent-opener";

/** A step draws its approval strip only when someone can answer it. */
const answering =
  vi.fn<
    (approvalId: string, approved: boolean, answer?: ToolApprovalAnswer) => void
  >();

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

/**
 * A held call is what the pending-approval story draws.
 *
 * The card reads its actions from the call's rule suggestion, so the fixtures
 * are proven here: no suggestion means two actions, a suggestion means four.
 */
describe("a held approval", () => {
  // The suite reads the English copy, as the other approval tests do; only the
  // story follows the toolbar language.
  const messageOf = (approval: ApprovalCase) =>
    renderWithOpener(
      <AssistantMessage
        onRespondToolApproval={answering}
        turn={stepChainTurn({ approval, answer: false, status: "wait_review" })}
      />
    );

  test("draws the four actions a rule suggestion offers", () => {
    const markup = messageOf("command");

    expect(markup).toContain(">Allow once<");
    expect(markup).toContain("in this session");
    expect(markup).toContain("in this Project");
    expect(markup).toContain('placeholder="No, tell the agent what to do"');
  });

  test("draws only approve once and deny when the policy suggests no rule", () => {
    const markup = messageOf("plain");

    expect(markup).toContain(">Allow once<");
    expect(markup).not.toContain("in this session");
    expect(markup).toContain('placeholder="No, tell the agent what to do"');
  });

  test("names the rule a path suggestion allows", () => {
    const markup = messageOf("path");

    expect(markup).toContain("edit-file (packages/ui/src/blocks/**)");
  });
});
