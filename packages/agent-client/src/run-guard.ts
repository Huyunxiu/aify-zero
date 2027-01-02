import { z } from "zod";

/** Reasons a Run Guard or remote Worker disconnect can stop an active turn as `interrupted`. */
export const INTERRUPT_REASONS = [
  "loop",
  "budget",
  "step_fuse",
  "worker_disconnected",
] as const;

export type InterruptReason = (typeof INTERRUPT_REASONS)[number];

/** Minimum positive Equivalent Tokens budget that settings accept. */
export const MIN_RUN_GUARD_BUDGET_TOKENS = 10_000;

/** Default Run Guard budgets and safety fuse (ADR-0092). */
export const DEFAULT_RUN_GUARD_SETTINGS = {
  mainBudgetTokens: null as number | null,
  automationBudgetTokens: 300_000 as number | null,
  subagentBudgetTokens: 200_000 as number | null,
  maxStepsFuse: 500,
} as const;

const budgetTokensSchema = z
  .number()
  .int()
  .min(MIN_RUN_GUARD_BUDGET_TOKENS)
  .nullable();

/** Global Run Guard settings stored under user settings. */
export const runGuardSettingsSchema = z
  .object({
    mainBudgetTokens: budgetTokensSchema,
    automationBudgetTokens: budgetTokensSchema,
    subagentBudgetTokens: budgetTokensSchema,
    maxStepsFuse: z.number().int().min(20).max(5000),
  })
  .strict();

export type RunGuardSettings = z.infer<typeof runGuardSettingsSchema>;

/** Per-Bot Run Guard budget overrides. `undefined` inherits; `null` disables the limit. */
export const botRunGuardOverrideSchema = z
  .object({
    mainBudgetTokens: budgetTokensSchema.optional(),
    automationBudgetTokens: budgetTokensSchema.optional(),
    subagentBudgetTokens: budgetTokensSchema.optional(),
  })
  .strict();

export type BotRunGuardOverride = z.infer<typeof botRunGuardOverrideSchema>;

/** Per-Automation Run Guard budget override. `undefined` inherits; `null` disables the limit. */
export const automationRunGuardOverrideSchema = z
  .object({
    budgetTokens: budgetTokensSchema.optional(),
  })
  .strict();

export type AutomationRunGuardOverride = z.infer<
  typeof automationRunGuardOverrideSchema
>;

export type ResolvedRunGuardConfig = {
  readonly budgetTokens: number | null;
  readonly maxStepsFuse: number;
};

/**
 * Resolve the effective Run Guard budget for one Run across Global -> Bot -> Automation.
 *
 * `undefined` inherits from the outer layer; `null` explicitly removes the budget cap.
 */
export function resolveRunGuardConfig(input: {
  readonly sessionKind: "main" | "subagent" | "side" | "automation";
  readonly global?: Partial<RunGuardSettings>;
  readonly bot?: BotRunGuardOverride | null;
  readonly automation?: AutomationRunGuardOverride | null;
}): ResolvedRunGuardConfig {
  const globalSettings: RunGuardSettings = {
    mainBudgetTokens:
      input.global?.mainBudgetTokens !== undefined
        ? input.global.mainBudgetTokens
        : DEFAULT_RUN_GUARD_SETTINGS.mainBudgetTokens,
    automationBudgetTokens:
      input.global?.automationBudgetTokens !== undefined
        ? input.global.automationBudgetTokens
        : DEFAULT_RUN_GUARD_SETTINGS.automationBudgetTokens,
    subagentBudgetTokens:
      input.global?.subagentBudgetTokens !== undefined
        ? input.global.subagentBudgetTokens
        : DEFAULT_RUN_GUARD_SETTINGS.subagentBudgetTokens,
    maxStepsFuse:
      input.global?.maxStepsFuse ?? DEFAULT_RUN_GUARD_SETTINGS.maxStepsFuse,
  };

  let budgetTokens: number | null;
  if (input.sessionKind === "subagent") {
    budgetTokens =
      input.bot?.subagentBudgetTokens !== undefined
        ? input.bot.subagentBudgetTokens
        : globalSettings.subagentBudgetTokens;
  } else if (input.sessionKind === "automation") {
    budgetTokens =
      input.automation?.budgetTokens !== undefined
        ? input.automation.budgetTokens
        : input.bot?.automationBudgetTokens !== undefined
          ? input.bot.automationBudgetTokens
          : globalSettings.automationBudgetTokens;
  } else {
    budgetTokens =
      input.bot?.mainBudgetTokens !== undefined
        ? input.bot.mainBudgetTokens
        : globalSettings.mainBudgetTokens;
  }

  return {
    budgetTokens,
    maxStepsFuse: globalSettings.maxStepsFuse,
  };
}

export function isInterruptReason(value: unknown): value is InterruptReason {
  return (
    typeof value === "string" &&
    (INTERRUPT_REASONS as readonly string[]).includes(value)
  );
}
