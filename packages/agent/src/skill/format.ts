import { readdir } from "node:fs/promises";
import path from "node:path";

import type { ModelMessage } from "ai";

import { getStringField, parseSkillSource } from "./front-matter";

/**
 * The most entries a rendered skill lists beside its own file.
 *
 * A skill can carry hundreds of files; listing them all costs more context
 * than the skill itself. The body names the files it uses, so a short list
 * that proves they exist is enough.
 */
export const MAX_LISTED_RESOURCES = 6;

/**
 * The opening tag of a rendered skill.
 *
 * The harness reads this prefix to tell skill instructions from other tool
 * output. The renderer writes it and the readers match it, so the grammar has
 * one home.
 */
export function skillBlockOpener(name: string): string {
  return `<skill_content name="${name}">`;
}

/** The name a rendered block gives itself, or nothing when the text is no block. */
export function skillBlockName(text: string): string | undefined {
  const match = /^<skill_content name="([^"]+)">/u.exec(text);
  return match?.[1];
}

/** Whether this text is a rendered skill block. */
export function isSkillBlock(text: string): boolean {
  return skillBlockName(text.trimStart()) !== undefined;
}

/**
 * Every text a message carries, whichever role wrote it.
 *
 * A skill block can arrive in a tool result, in a compaction checkpoint, or in
 * a person's message, and every reader here needs to look in all three.
 */
export function messageTexts(message: ModelMessage): string[] {
  const { content } = message;
  if (typeof content === "string") {
    return [content];
  }

  return content.flatMap((part) => {
    if (part.type === "text") {
      return [part.text];
    }
    if (part.type !== "tool-result") {
      return [];
    }
    const text = toolResultText(part);
    return text === undefined ? [] : [text];
  });
}

/** The text of one tool result, whatever shape its output took. */
export function toolResultText(part: {
  readonly output: unknown;
}): string | undefined {
  const { value } = part.output as { value?: unknown };
  return typeof value === "string" ? value : undefined;
}

/** One skill as the model reads it: the instructions, and where they live. */
export type SkillFile = {
  name: string;
  /** Absolute path of the SKILL.md file. */
  location: string;
  /** The instructions: the text after the front matter. */
  body: string;
};

/** The directory a skill's relative paths resolve against. */
export function skillDirectory(location: string): string {
  return path.dirname(location);
}

/**
 * The skill in one file, or nothing when its front matter does not parse.
 *
 * The name comes from the front matter, or from the directory when the front
 * matter omits it. A reader that cannot name the skill cannot tell the model
 * which one it read, so this is the same rule the scan applies.
 */
export function skillFileFrom(
  source: string,
  location: string
): SkillFile | undefined {
  const parsed = parseSkillSource(source);
  if (!parsed) {
    return undefined;
  }

  return {
    name:
      getStringField(parsed.parsed.data.name) ??
      path.basename(skillDirectory(location)),
    location,
    body: parsed.parsed.content.trim(),
  };
}

/**
 * The entries that sit beside a skill file, as paths relative to the skill
 * directory. A directory ends with `/`.
 *
 * The list is a hint, not an inventory: it stops at {@link MAX_LISTED_RESOURCES}
 * and says how many entries it left out. A reader that needs a name the list
 * does not show can list the directory itself.
 */
export async function listSkillResources(location: string): Promise<string[]> {
  const directory = skillDirectory(location);
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }

  const own = path.basename(location);
  const listed = entries
    .filter((entry) => entry.name !== own && !entry.name.startsWith("."))
    .toSorted((left, right) => {
      if (left.isDirectory() !== right.isDirectory()) {
        return left.isDirectory() ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    })
    .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));

  if (listed.length <= MAX_LISTED_RESOURCES) {
    return listed;
  }

  const rest = listed.length - MAX_LISTED_RESOURCES;
  return [...listed.slice(0, MAX_LISTED_RESOURCES), `(+${rest} more)`];
}

/**
 * One skill as one block of text.
 *
 * The opening tag lets the harness and the reader tell skill instructions from
 * the rest of the conversation. The directory line is what makes a relative
 * path in the body resolvable; without it the reader has to guess.
 */
export function renderSkillContent(
  skill: SkillFile,
  resources: readonly string[]
): string {
  const lines = [
    skillBlockOpener(skill.name),
    skill.body.trim(),
    `Skill directory: ${skillDirectory(skill.location)}`,
    "Relative paths in this skill resolve against that directory.",
  ];

  if (resources.length > 0) {
    lines.push("<skill_resources>", ...resources, "</skill_resources>");
  }

  lines.push("</skill_content>");
  return lines.join("\n");
}
