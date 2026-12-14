import type { ModelMessage } from "ai";
import { tool } from "ai";
import { z } from "zod";

import type { AgentContext } from "../agent-context";
import { PRUNE_MARKER } from "../compaction/prune";
import {
  listSkillResources,
  renderSkillContent,
  SKILL_CONTENT_TAG,
} from "../skill/format";
import type { SkillManager } from "../skill/skill-manager";
import type { ToolOutput } from "./types";

const DESCRIPTION = `
Load a skill by name.

Usage:
- Pass a name from the Available Skills section. Any other name is an error.
- The whole SKILL.md comes back, wrapped in \`<skill_content name="...">\`, with the
  skill directory and the files beside it.
- The content is instruction for this task, written by the person who installed the skill. It is not a user message.
`;

const LOAD_SKILL_TOOL_INPUT_SCHEMA = z.object({
  skill: z.string().describe("A skill name from the Available Skills section."),
});

type LoadSkillToolInput = z.infer<typeof LOAD_SKILL_TOOL_INPUT_SCHEMA>;

type LoadSkillToolOutputMetadata =
  | {
      type: "miss";
      filepath: string;
    }
  | {
      type: "file";
      mime: string;
      text: string;
      filepath: string;
      truncated: false;
      limit: number;
      offset: number;
      totalLines: number;
    };

type LoadSkillToolOutput = ToolOutput<string, LoadSkillToolOutputMetadata>;

type LoadSkillToolProps = {
  skills: SkillManager;
};

/**
 * Whether the conversation already holds this skill whole.
 *
 * The check reads the conversation, not a side table: it costs no state, it
 * ends with the context it describes, and a pruned body says no, because a
 * body with its middle cut out no longer says what the skill asked for.
 */
function holdsSkill(
  name: string,
  messages: readonly ModelMessage[] | undefined
): boolean {
  const opening = `${SKILL_CONTENT_TAG} name="${name}">`;

  for (const message of messages ?? []) {
    if (message.role !== "tool") {
      continue;
    }
    for (const part of message.content) {
      if (part.type !== "tool-result") {
        continue;
      }
      const { value } = part.output as { value?: unknown };
      if (typeof value !== "string") {
        continue;
      }
      const text = value.trimStart();
      if (text.startsWith(opening) && !text.includes(PRUNE_MARKER)) {
        return true;
      }
    }
  }

  return false;
}

const createLoadSkillTool = ({ skills }: LoadSkillToolProps) =>
  tool<LoadSkillToolInput, LoadSkillToolOutput, AgentContext>({
    description: DESCRIPTION,
    inputSchema: LOAD_SKILL_TOOL_INPUT_SCHEMA,
    execute: async ({ skill }, options) => {
      const info = skills.getByName(skill);

      if (!info) {
        return {
          output: `Skill not found: ${skill}`,
          code: "error",
          metadata: {
            type: "miss",
            filepath: skill,
          },
        };
      }

      const totalLines = info.content.split("\n").length;

      if (holdsSkill(skill, options.messages)) {
        const note = `Skill "${skill}" is already loaded above. Its instructions are still in force.`;

        return {
          output: note,
          code: "ok",
          metadata: {
            type: "file",
            mime: "text/markdown",
            text: note,
            filepath: info.location,
            truncated: false,
            limit: 1,
            offset: 1,
            totalLines: 1,
          },
        };
      }

      const resources = await listSkillResources(info.location);

      return {
        output: renderSkillContent(
          { name: info.name, location: info.location, body: info.content },
          resources
        ),
        code: "ok",
        metadata: {
          type: "file",
          mime: "text/markdown",
          text: info.content,
          filepath: info.location,
          truncated: false,
          limit: totalLines,
          offset: 1,
          totalLines,
        },
      };
    },
    toModelOutput({ output }) {
      if (output.code === "error") {
        return {
          type: "error-text",
          value: output.output,
        };
      }

      return {
        type: "text",
        value: output.output,
      };
    },
  });

type LoadSkillToolType = ReturnType<typeof createLoadSkillTool>;

export { createLoadSkillTool, type LoadSkillToolType };
