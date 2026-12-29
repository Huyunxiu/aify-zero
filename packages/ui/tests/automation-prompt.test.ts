import { AUTOMATION_PROMPT_MAX_LENGTH } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { automationPromptIssues } from "../src/blocks/automations/automation-prompt";
import { unavailablePromptSkills } from "../src/blocks/composer/prompt-tag";

const AVAILABLE = new Set(["/skills/alpha/SKILL.md"]);

describe("an Automation prompt", () => {
  test("finds no issue when every skill path is available", () => {
    const prompt = "Use [$alpha](/skills/alpha/SKILL.md).";

    expect(unavailablePromptSkills(prompt, AVAILABLE)).toStrictEqual([]);
    expect(automationPromptIssues(prompt, AVAILABLE, true)).toStrictEqual([]);
  });

  test("reports each unavailable skill path once", () => {
    const prompt =
      "Use [$beta](/skills/beta/SKILL.md) and [$beta](/skills/beta/SKILL.md).";

    expect(unavailablePromptSkills(prompt, AVAILABLE)).toStrictEqual([
      { name: "beta", path: "/skills/beta/SKILL.md" },
    ]);
    expect(automationPromptIssues(prompt, AVAILABLE, true)).toStrictEqual([
      { names: ["beta"], type: "unavailableSkills" },
    ]);
  });

  test("waits for the skill list before it reports unavailable skills", () => {
    const prompt = "Use [$beta](/skills/beta/SKILL.md).";

    expect(automationPromptIssues(prompt, AVAILABLE, false)).toStrictEqual([]);
  });

  test("counts the stored prompt including skill paths", () => {
    const prompt = "x".repeat(AUTOMATION_PROMPT_MAX_LENGTH + 1);

    expect(automationPromptIssues(prompt, AVAILABLE, true)).toStrictEqual([
      {
        length: AUTOMATION_PROMPT_MAX_LENGTH + 1,
        max: AUTOMATION_PROMPT_MAX_LENGTH,
        type: "tooLong",
      },
    ]);
  });

  test("counts the trimmed prompt that the API stores", () => {
    const prompt = `${"x".repeat(AUTOMATION_PROMPT_MAX_LENGTH)}   `;

    expect(automationPromptIssues(prompt, AVAILABLE, true)).toStrictEqual([]);
  });
});
