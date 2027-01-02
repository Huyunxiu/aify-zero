import type { DelegatableBot } from "@workspace/agent";
import type { BotDelegationConfig } from "@workspace/agent-client";
import { DEFAULT_BOT_DELEGATION_CONFIG } from "@workspace/agent-client";

import type { NormalizedBot } from "./bot.service";

/** A policy that delegates to nothing: the default of every Bot. */
export function noneDelegation(): BotDelegationConfig {
  return { ...DEFAULT_BOT_DELEGATION_CONFIG, botIds: [] };
}

/**
 * The Bot Delegation policy to store: no Bot may name itself.
 *
 * A policy that allowed self-delegation would offer the model the same Bot twice,
 * once as a built-in Subagent type and once by id. Dropping the id here keeps the
 * selector and the prompt in agreement with the rule.
 */
export function normalizeDelegation(
  input: BotDelegationConfig | undefined,
  botId: string
): BotDelegationConfig {
  if (input === undefined) {
    return noneDelegation();
  }

  return {
    mode: input.mode,
    botIds: [...new Set(input.botIds.filter((id) => id !== botId))],
  };
}

/**
 * The Bots one Bot's sessions may start, in the order the Bot list shows them.
 *
 * This is the one authority for the rule. The system prompt, the `create-subagent`
 * check, and the UI all read the same list, so an authorized Bot cannot be
 * missing from one of them.
 */
export function delegatableBotsOf(
  parent: NormalizedBot,
  activeBots: readonly NormalizedBot[]
): DelegatableBot[] {
  const allowed = new Set(
    parent.delegation.mode === "all"
      ? activeBots.map((bot) => bot.id)
      : parent.delegation.mode === "selected"
        ? parent.delegation.botIds
        : []
  );

  return activeBots
    .filter((bot) => bot.id !== parent.id && allowed.has(bot.id))
    .map((bot) => ({
      id: bot.id,
      name: bot.name,
      description: bot.description ?? "",
      defaultComputerId: bot.sandbox.defaultComputerId,
    }));
}
