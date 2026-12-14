import type { ModelMessage } from "ai";

import { skillBlockName, toolResultText } from "../skill/format";
import { PRUNE_MARKER } from "./prune";

/**
 * The most skills one checkpoint carries.
 *
 * A session rarely loads more. When it does, the checkpoint says how many it
 * left out, so the model can load one again instead of working without rules
 * it thinks it still has.
 */
const MAX_RETAINED_SKILLS = 4;

/**
 * The skill bodies a compaction is about to fold into a summary.
 *
 * A skill is instruction for the whole task, not a record of one step, so a
 * summary would keep the steps and drop the rules. The blocks come back whole
 * and deduplicated by name. A block the pruner already cut is left out: it can
 * no longer say what the skill asked for, and half a body reads as a whole one.
 */
export function retainedSkillBlocks(messages: readonly ModelMessage[]): {
  blocks: string[];
  omitted: number;
} {
  const kept = new Map<string, string>();

  for (const message of messages) {
    if (message.role !== "tool") {
      continue;
    }
    for (const part of message.content) {
      if (part.type !== "tool-result") {
        continue;
      }
      const text = toolResultText(part)?.trim();
      if (text === undefined) {
        continue;
      }
      const name = skillBlockName(text);
      if (name === undefined || text.includes(PRUNE_MARKER)) {
        continue;
      }
      kept.set(name, text);
    }
  }

  const blocks = [...kept.values()];

  return {
    blocks: blocks.slice(0, MAX_RETAINED_SKILLS),
    omitted: Math.max(0, blocks.length - MAX_RETAINED_SKILLS),
  };
}
