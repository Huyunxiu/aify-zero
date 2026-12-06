import type {
  AgentAssistantPart,
  AgentToolSet,
  AgentTurn,
} from "@workspace/agent-client";

/** The one call that starts a subagent, as the protocol spells it. */
const SUBAGENT_CALL = "tool-create-subagent";

/** A `create-subagent` part of a step. */
type SubagentCallPart = Extract<
  AgentAssistantPart<AgentToolSet>,
  { type: typeof SUBAGENT_CALL }
>;

/**
 * Reads the session id that a `create-subagent` call reports for the subagent it started.
 *
 * The call reports the id before it finishes, so a reader can follow the row
 * while the subagent still works. A call that never got that far has no id.
 *
 * @param part - The `create-subagent` part of a step.
 * @returns The session id of the subagent; undefined when the call made none.
 */
export const subagentSessionIdOf = (
  part: SubagentCallPart
): string | undefined => part.output?.metadata?.sessionId;

/** The custom Bot that a `create-subagent` call started, when it started one. */
export const delegateBotOf = (
  part: SubagentCallPart
): { id: string; name: string; avatarPath: string | null } | undefined =>
  part.output?.metadata?.delegateBot;

/**
 * Names the subagent that the `create-subagent` call which started it wrote.
 *
 * The row of that session carries the same text as its title, so the record
 * already names it. A name for a tab costs no request. The call also says which
 * custom Bot ran, when it ran one.
 *
 * A missing result has two causes: the address names a subagent that this
 * record never started, or the call is no longer in it. Both mean "this session
 * has no such subagent", and that is what the caller needs to know.
 *
 * @param turns - The turns of the parent session, in order.
 * @param subagentSessionId - The session id of the subagent.
 * @returns The identity; empty when no call in this record started it.
 */
export function findSubagentIdentity(
  turns: readonly AgentTurn<AgentToolSet>[],
  subagentSessionId: string
): {
  title?: string;
  delegateBot?: { id: string; name: string; avatarPath: string | null };
} {
  for (const turn of turns) {
    if (turn.type !== "assistant") {
      continue;
    }

    for (const step of turn.content) {
      for (const part of step.content) {
        if (
          part.type === SUBAGENT_CALL &&
          subagentSessionIdOf(part) === subagentSessionId
        ) {
          const delegateBot = delegateBotOf(part);

          return {
            ...(part.input?.description === undefined
              ? {}
              : { title: part.input.description }),
            ...(delegateBot === undefined ? {} : { delegateBot }),
          };
        }
      }
    }
  }

  return {};
}

/**
 * Finds the description that the `create-subagent` call which started this
 * subagent wrote.
 *
 * @param turns - The turns of the parent session, in order.
 * @param subagentSessionId - The session id of the subagent.
 * @returns The description; undefined when no call in this record started it.
 */
export function findSubagentTitle(
  turns: readonly AgentTurn<AgentToolSet>[],
  subagentSessionId: string
): string | undefined {
  return findSubagentIdentity(turns, subagentSessionId).title;
}
