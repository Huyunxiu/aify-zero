import type { ModelMessage } from "ai";

import { SKILL_CONTENT_TAG } from "../skill/format";
import { PRUNE_MARKER } from "./prune";

/** The most skills one checkpoint carries. A session rarely loads more. */
const MAX_RETAINED_SKILLS = 4;

/** The name a rendered skill block gives itself. */
const SKILL_NAME = /<skill_content name="([^"]+)">/u;

/** The text of one tool result, whatever shape its output took. */
function outputText(part: { output: unknown }): string | undefined {
  const output = part.output as { type?: string; value?: unknown };
  return typeof output.value === "string" ? output.value : undefined;
}

/**
 * The skill bodies a compaction is about to fold into a summary.
 *
 * A skill is instruction for the whole task, not a record of one step, so a
 * summary would keep the steps and drop the rules. The blocks come back whole
 * and deduplicated by name. A block the pruner already cut is left out: it can
 * no longer say what the skill asked for, and half a body reads as a whole one.
 */
export function retainedSkillBlocks(
  messages: readonly ModelMessage[]
): string[] {
  const kept = new Map<string, string>();

  for (const message of messages) {
    if (message.role !== "tool") {
      continue;
    }
    for (const part of message.content) {
      if (part.type !== "tool-result") {
        continue;
      }
      const text = outputText(part)?.trim();
      if (!text?.startsWith(SKILL_CONTENT_TAG) || text.includes(PRUNE_MARKER)) {
        continue;
      }
      const name = SKILL_NAME.exec(text)?.[1];
      if (name !== undefined) {
        kept.set(name, text);
      }
    }
  }

  return [...kept.values()].slice(0, MAX_RETAINED_SKILLS);
}
