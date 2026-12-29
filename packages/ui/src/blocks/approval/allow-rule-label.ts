import type { AllowRule } from "@workspace/agent-client";
import { formatAllowRule, isAllShellRule } from "@workspace/agent-client";
import type { TFunction } from "i18next";

/** The text that names one Allow Rule. */
export type AllowRuleLabel = {
  /** The name that the rule list and a named approval action show. */
  label: string;
  /** A second line that the name does not carry, such as the command directory. */
  detail?: string;
};

/**
 * Describe one Allow Rule for display.
 *
 * This is the one place that turns a rule into text. The rule list and the
 * approval card must name the same rule with the same words.
 *
 * @param rule - The rule.
 * @param t - The translation function.
 * @returns The label and, when the rule needs one, the detail line.
 */
export function describeAllowRule(
  rule: AllowRule,
  t: TFunction
): AllowRuleLabel {
  if (isAllShellRule(rule)) {
    return {
      label: t("allowRules.allShellOf", { tool: rule.toolName }),
    };
  }

  if (rule.kind === "command") {
    return {
      label: rule.command,
      detail: t("allowRules.inDirectory", { cwd: rule.cwd }),
    };
  }

  return { label: formatAllowRule(rule) };
}
