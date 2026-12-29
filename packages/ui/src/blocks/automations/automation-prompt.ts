import { AUTOMATION_PROMPT_MAX_LENGTH } from "@workspace/agent-client";

import { unavailablePromptSkills } from "../composer/prompt-tag";

export type AutomationPromptIssue =
  | { readonly length: number; readonly max: number; readonly type: "tooLong" }
  | { readonly names: string[]; readonly type: "unavailableSkills" };

/**
 * What keeps one Automation prompt from saving.
 *
 * The limit counts the text that the API stores, including the paths in skill
 * links. Skill links resolve only while the selected Bot and Project expose the
 * same path.
 */
export function automationPromptIssues(
  prompt: string,
  availableSkillLocations: ReadonlySet<string>,
  skillsReady: boolean
): AutomationPromptIssue[] {
  const issues: AutomationPromptIssue[] = [];
  const { length } = prompt.trim();

  if (length > AUTOMATION_PROMPT_MAX_LENGTH) {
    issues.push({
      length,
      max: AUTOMATION_PROMPT_MAX_LENGTH,
      type: "tooLong",
    });
  }

  if (skillsReady) {
    const names = [
      ...new Set(
        unavailablePromptSkills(prompt, availableSkillLocations).map(
          (skill) => skill.name
        )
      ),
    ].toSorted();

    if (names.length > 0) {
      issues.push({ names, type: "unavailableSkills" });
    }
  }

  return issues;
}
