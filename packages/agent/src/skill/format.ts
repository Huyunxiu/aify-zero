import { readdir } from "node:fs/promises";
import path from "node:path";

import type { Sandbox } from "@workspace/sandbox";
import type { ModelMessage } from "ai";

import { getStringField, parseSkillSource } from "./front-matter";

const WINDOWS_ABSOLUTE_PATH = /^([A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/u;

function pathApiFor(targetPath: string) {
  return WINDOWS_ABSOLUTE_PATH.test(targetPath) ? path.win32 : path.posix;
}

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
  const match = /<skill_content name="([^"]+)">/u.exec(text);
  return match?.[1];
}

/** Whether this text is, or holds, a rendered skill block. */
export function isSkillBlock(text: string): boolean {
  return skillBlockName(text) !== undefined;
}

/** How deep an envelope can nest before the reader stops unwrapping. */
const MAX_ENVELOPE_DEPTH = 4;

/**
 * The instruction text inside a tool result, whatever envelope it arrived in.
 *
 * A tool result reaches the model in more than one shape. A live result is
 * `{ type: "text", value }`. One reprojected from storage is
 * `{ type: "json", value: { output, metadata } }`, and the provider turns that
 * into a JSON string. The reader unwraps all three, because a check that reads
 * only the first shape reports nothing missing while every body is missing.
 */
export function toolResultText(part: {
  readonly output: unknown;
}): string | undefined {
  return unwrapText(part.output, 0);
}

function unwrapText(value: unknown, depth: number): string | undefined {
  if (depth > MAX_ENVELOPE_DEPTH) {
    return undefined;
  }

  if (typeof value === "string") {
    const parsed = parseEnvelope(value);
    if (parsed !== undefined) {
      const inner = unwrapText(parsed, depth + 1);
      if (inner !== undefined) {
        return inner;
      }
    }
    return value;
  }

  if (Array.isArray(value)) {
    const texts = value.flatMap((item) => {
      const text = unwrapText(item, depth + 1);
      return text === undefined ? [] : [text];
    });
    return texts.length === 0 ? undefined : texts.join("\n");
  }

  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["output", "value", "text"]) {
      const inner = unwrapText(record[key], depth + 1);
      if (inner !== undefined) {
        return inner;
      }
    }
  }

  return undefined;
}

/** The object a JSON envelope holds, or nothing when the text is not one. */
function parseEnvelope(text: string): unknown {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{")) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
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

/** One skill as the model reads it: the instructions, and where they live. */
export type SkillFile = {
  name: string;
  /** Absolute path of the SKILL.md file. */
  location: string;
  /** The instructions: the text after the front matter. */
  body: string;
  /** Built-in skills do not live in a directory on disk. */
  isBuiltin?: boolean;
};

/** The directory a skill's relative paths resolve against. */
export function skillDirectory(location: string): string {
  return pathApiFor(location).dirname(location);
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
export async function listSkillResources(
  location: string,
  sandbox?: Sandbox
): Promise<string[]> {
  const api = pathApiFor(location);
  const directory = api.dirname(location);
  let rawEntries: { readonly name: string; readonly isDirectory: boolean }[];
  try {
    if (sandbox !== undefined) {
      const entries = await sandbox.readdir(directory);
      rawEntries = entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory,
      }));
    } else {
      const entries = await readdir(directory, { withFileTypes: true });
      rawEntries = entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
      }));
    }
  } catch {
    return [];
  }

  const own = api.basename(location);
  const listed = rawEntries
    .filter((entry) => entry.name !== own && !entry.name.startsWith("."))
    .toSorted((left, right) => {
      if (left.isDirectory !== right.isDirectory) {
        return left.isDirectory ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    })
    .map((entry) => (entry.isDirectory ? `${entry.name}/` : entry.name));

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
  const lines = [skillBlockOpener(skill.name), skill.body.trim()];

  if (!skill.isBuiltin) {
    lines.push(
      `Skill directory: ${skillDirectory(skill.location)}`,
      "Relative paths in this skill resolve against that directory."
    );
  }

  if (resources.length > 0) {
    lines.push("<skill_resources>", ...resources, "</skill_resources>");
  }

  lines.push("</skill_content>");
  return lines.join("\n");
}
