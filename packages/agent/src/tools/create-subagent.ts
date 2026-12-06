import { tool } from "ai";
import type { Tool } from "ai";
import { z } from "zod";

import type { AgentContext } from "../agent-context";
import type { Subagents } from "../extensions/capabilities";
import type { SubagentDefinition } from "../subagent/definitions";
import type { DelegatableBot } from "../subagent/delegation";
import {
  SubagentLimitReachedError,
  SubagentUnavailableError,
} from "../subagent/factory";
import type { ToolOutput } from "./types";

export type CreateSubagentToolRuntime = {
  subagents: Subagents;
  definitions: readonly SubagentDefinition[];
  /** The custom Bots this session may start; empty for a Bot with no authority. */
  delegatableBots: readonly DelegatableBot[];
};

type CreateSubagentInput = {
  subagent_type?: string;
  bot_id?: string;
  description: string;
  prompt: string;
};

type CreateSubagentMetadata = {
  status: string;
  /** The name the parent session reaches this subagent by. */
  name?: string;
  /**
   * The session the subagent runs in, so a client holding this call can read the
   * transcript behind it. It travels on the result because nothing else in the
   * parent's transcript names it.
   */
  sessionId?: string;
  /** The custom Bot that ran it, when the call named one. */
  delegateBot?: { id: string; name: string; avatarPath: string | null };
};

type CreateSubagentOutput = ToolOutput<string, CreateSubagentMetadata>;

/**
 * Starts one subagent and returns at once.
 *
 * It no longer waits for the answer: the subagent's report arrives later as a
 * message of its own, which is what lets the parent do other work while it runs.
 * The name in the result is the only address the parent needs after this call.
 *
 * A call names either a built-in Subagent type or an authorized custom Bot, never
 * both: a Bot named `plan` would otherwise be reachable through two parameters
 * that mean different things.
 */
export const createCreateSubagentTool = ({
  subagents,
  definitions,
  delegatableBots,
}: CreateSubagentToolRuntime): Tool<
  CreateSubagentInput,
  CreateSubagentOutput,
  AgentContext
> => {
  const names = definitions.map((definition) => definition.name).join(", ");
  const botIds = delegatableBots.map((bot) => bot.id).join(", ");

  const description = `Delegate a self-contained task to a subagent. It works in its own transcript, inside this session's sandbox and session directory. The call returns as soon as the subagent starts; its report arrives later as a message.

Built-in subagents: ${names}.${
    delegatableBots.length === 0
      ? ""
      : `
Delegatable Bots, by bot_id: ${botIds}.`
  }

- Pass exactly one of \`subagent_type\` and \`bot_id\`.
- The subagent's intermediate steps stay out of this conversation; only its final report comes back.
- A built-in subagent reads the same project instructions and skills that this session has.`;

  const inputSchema = z.object({
    subagent_type: z
      .string()
      .optional()
      .describe(`Which built-in subagent to run. One of: ${names}.`),
    bot_id: z
      .string()
      .optional()
      .describe(
        delegatableBots.length === 0
          ? "Not available: no Bot is delegated to this one."
          : `The custom Bot to run. One of: ${botIds}.`
      ),
    description: z
      .string()
      .describe(
        "A short (5-10 words) description of the task, shown to the user."
      ),
    prompt: z
      .string()
      .describe(
        "The task for the subagent to carry out, written as a self-contained brief."
      ),
  });

  return tool<CreateSubagentInput, CreateSubagentOutput, AgentContext>({
    description,
    inputSchema,
    async execute(
      { subagent_type, bot_id: botId, description: label, prompt },
      { toolCallId }
    ) {
      if (subagent_type !== undefined && botId !== undefined) {
        return {
          output:
            "Pass either subagent_type or bot_id, not both: they start different kinds of helper.",
          code: "error",
          metadata: { status: "error" },
        };
      }

      if (subagent_type === undefined && botId === undefined) {
        return {
          output:
            delegatableBots.length === 0
              ? `No subagent named. Pass one of: ${names}.`
              : `No subagent named. Pass one of: ${names}, or a bot_id from: ${botIds}.`,
          code: "error",
          metadata: { status: "error" },
        };
      }

      const definition =
        subagent_type === undefined
          ? undefined
          : definitions.find((candidate) => candidate.name === subagent_type);

      if (subagent_type !== undefined && definition === undefined) {
        return {
          output: `No subagent named "${subagent_type}". Available: ${names}.`,
          code: "error",
          metadata: { status: "error" },
        };
      }

      if (
        botId !== undefined &&
        !delegatableBots.some((bot) => bot.id === botId)
      ) {
        return {
          output:
            delegatableBots.length === 0
              ? `No Bot is delegated to this one, so "${botId}" cannot be started. Use one of: ${names}.`
              : `"${botId}" is not a Bot this one may start. Available Bots: ${botIds}.`,
          code: "error",
          metadata: { status: "error" },
        };
      }

      try {
        const created = await subagents.create({
          ...(definition === undefined ? {} : { definition }),
          ...(botId === undefined ? {} : { botId }),
          prompt,
          description: label,
          toolCallId,
        });

        return {
          output:
            created.delegateBot === undefined
              ? `started subagent ${created.name} (${definition?.name})`
              : `started subagent ${created.name} (Bot ${created.delegateBot.name})`,
          code: "ok",
          metadata: {
            status: "running",
            ...(created.name === null ? {} : { name: created.name }),
            sessionId: created.sessionId,
            ...(created.delegateBot === undefined
              ? {}
              : { delegateBot: created.delegateBot }),
          },
        };
      } catch (error) {
        if (
          error instanceof SubagentLimitReachedError ||
          error instanceof SubagentUnavailableError
        ) {
          return {
            output: error.message,
            code: "error",
            metadata: { status: "error" },
          };
        }

        throw error;
      }
    },
  });
};
