import type { AgentUserPart } from "@workspace/agent-client";
import { isAgentTextPart } from "@workspace/agent-client";

/**
 * The plain text of a user turn.
 *
 * The copy button and a notice both read this text, so one rule turns the parts
 * into text.
 */
export const getUserMessageText = (parts: AgentUserPart[]): string =>
  parts
    .filter(isAgentTextPart)
    .map((part) => part.text)
    .join("\n\n");
