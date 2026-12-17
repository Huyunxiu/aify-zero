/**
 * The Context Breakdown: what fills the Context Occupancy, and how much.
 *
 * The function reads facts that already exist and stores nothing. The request
 * bodies say which sections and tools the model received, and the projected
 * history says which messages it read. The estimates are only weights: the
 * authoritative total is the Context Occupancy, so each level is reduced to
 * it with the largest-remainder method and the sums stay exact.
 *
 * @module
 */

import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  ContextBreakdownCategoryKey,
  ContextBreakdownItem,
  ContextBreakdownItemKind,
  MemorySnapshotBreakdown,
} from "@workspace/agent-client";
import {
  CONTEXT_BREAKDOWN_CATEGORY_KEYS,
  MEMORY_SECTION_ID,
} from "@workspace/agent-client";
import type { ModelMessage } from "ai";

import {
  estimateFilePartTokens,
  TOOL_PART_OVERHEAD,
} from "../compaction/estimate";
import {
  estimateBreakdownTextTokens,
  estimateBreakdownValueTokens,
} from "./estimate";
import { allocateByLargestRemainder } from "./hamilton";

/** One rendered instructions section, as the request stored it. */
export type ContextBreakdownSection = {
  id: string;
  text: string;
};

/** What the breakdown needs from the record. */
export type ComputeContextBreakdownInput = {
  /** The authoritative Context Occupancy of the active branch. */
  totalTokens: number;
  /** The full prompt text exactly as the model call sent it. */
  prompt: string;
  /** The rendered sections, in the order the prompt joins them. */
  sections: readonly ContextBreakdownSection[];
  /** The declared tools JSON document, as the request stored it. */
  declaredToolsJson: string;
  /** The projected model messages of the active history. */
  messages: readonly ModelMessage[];
  /** Whether the projection starts at a compaction checkpoint. */
  hasCompactionSummary: boolean;
  /** Stored per-scope token shares for the Memory Snapshot, when known. */
  memoryBreakdown?: MemorySnapshotBreakdown;
};

/** One leaf before the integer reduction. */
type Leaf = {
  category: ContextBreakdownCategoryKey;
  kind: ContextBreakdownItemKind;
  name?: string;
  count?: number;
  tokens: number;
};

/**
 * Join the leaves that name the same unit.
 *
 * A message kind is one row however many parts feed it, and two loads of one
 * skill are one row with a count. The join is what makes the list read as its
 * categories instead of as the parts they were built from.
 * @param leaves - the raw leaves, in the order they were found.
 * @returns one leaf per category, kind, and name.
 */
function aggregateLeaves(leaves: readonly Leaf[]): Leaf[] {
  const joined = new Map<string, Leaf>();

  for (const leaf of leaves) {
    const key = `${leaf.category}\u0000${leaf.kind}\u0000${leaf.name ?? ""}`;
    const held = joined.get(key);
    if (held === undefined) {
      joined.set(key, { ...leaf, tokens: Math.max(0, leaf.tokens) });
      continue;
    }
    held.tokens += Math.max(0, leaf.tokens);
    if (leaf.count !== undefined) {
      held.count = (held.count ?? 0) + leaf.count;
    }
  }

  return [...joined.values()].filter((leaf) => leaf.tokens > 0);
}

/** The id suffix of the section that lists the Available Skills. */
const SKILLS_SECTION = /(?:^|:)skills$/u;
/** The id suffix of the section that holds the project instructions. */
const CONTEXT_SECTION = /(?:^|:)context$/u;

/** One `<project_instructions>` block of the context section. */
const CONTEXT_FILE_BLOCK =
  /<project_instructions path="([^"]*)">([\s\S]*?)<\/project_instructions>/gu;

/**
 * The prefix of the prompt that no section renders.
 *
 * The prompt is the base text joined with every section text. The first
 * section marks the end of the base text. A section whose text is absent from
 * the prompt is left out of the split, so a stale digest cannot double count.
 * @param prompt - the full prompt text.
 * @param sections - the rendered sections, in order.
 * @returns the base text and the indexes of the sections the prompt holds.
 */
function splitBaseFromSections(
  prompt: string,
  sections: readonly ContextBreakdownSection[]
): { base: string; found: readonly number[] } {
  let cursor = 0;
  let firstIndex = -1;
  const found: number[] = [];

  for (const [index, section] of sections.entries()) {
    const text = section.text.trim();
    if (text.length === 0) {
      continue;
    }
    const at = prompt.indexOf(text, cursor);
    if (at === -1) {
      continue;
    }
    if (firstIndex === -1) {
      firstIndex = at;
    }
    cursor = at + text.length;
    found.push(index);
  }

  return {
    base:
      firstIndex === -1 ? prompt.trim() : prompt.slice(0, firstIndex).trim(),
    found,
  };
}

/** The number of skills a skills index lists. */
function listedSkillCount(text: string): number {
  return (text.match(/^- \*\*/gmu) ?? []).length;
}

/**
 * Price and classify one part of a `content` tool output.
 *
 * A text part is tool activity, and a file part is an Attachment. The two are
 * priced apart so a screenshot does not read as its base64 length.
 * @param part - one part of the output content.
 * @returns the kind of leaf and its tokens.
 */
function contentPart(part: unknown): {
  kind: "toolCalls" | "attachments";
  tokens: number;
} {
  if (typeof part === "object" && part !== null && "text" in part) {
    const { text } = part as { text?: unknown };

    return {
      kind: "toolCalls",
      tokens: estimateBreakdownTextTokens(typeof text === "string" ? text : ""),
    };
  }

  return { kind: "attachments", tokens: estimateFilePartTokens(part) };
}

/**
 * Price one tool output by what the model reads.
 *
 * @param output - the tool output to price.
 * @returns the tokens.
 */
function estimateToolOutputTokens(output: unknown): number {
  if (typeof output !== "object" || output === null) {
    return estimateBreakdownValueTokens(output);
  }

  const record = output as { type?: unknown; value?: unknown };
  if (record.type === "text" || record.type === "error-text") {
    return estimateBreakdownTextTokens(
      typeof record.value === "string" ? record.value : ""
    );
  }
  if (record.type !== "content" || !Array.isArray(record.value)) {
    return estimateBreakdownValueTokens(output);
  }

  let tokens = 0;
  for (const part of record.value) {
    tokens += contentPart(part).tokens;
  }

  return tokens;
}

/** Whether a tool result reports a failure, so it belongs to the tool activity. */
function isFailedOutput(output: unknown): boolean {
  const type = (output as { type?: unknown } | null)?.type;

  return type === "error-text" || type === "execution-denied";
}

/** The skill name of one `load-skill` input, or undefined when it is malformed. */
function skillNameOf(input: unknown): string | undefined {
  const skill = (input as { skill?: unknown } | null)?.skill;

  return typeof skill === "string" && skill.length > 0 ? skill : undefined;
}

/** The text of one part, or its JSON when the part carries no text. */
function partText(part: unknown): string {
  const text = (part as { text?: unknown } | null)?.text;

  return typeof text === "string" ? text : JSON.stringify(part);
}

/** The Messages leaf a role belongs to, when the part carries no kind. */
function kindOfRole(role: ModelMessage["role"]): ContextBreakdownItemKind {
  if (role === "assistant") {
    return "assistantReplies";
  }
  if (role === "tool") {
    return "toolCalls";
  }

  return "userMessages";
}

/** The content parts of one model message, as an array. */
function partsOf(message: ModelMessage): readonly unknown[] | undefined {
  return typeof message.content === "string" ? undefined : message.content;
}

/** One successful `load-skill` call and its result. */
type LoadedSkill = {
  name: string;
  tokens: number;
  callId: string;
};

/**
 * The successful `load-skill` pairs of the projected history.
 *
 * A call whose result failed is not a loaded skill: its text never entered the
 * context as a skill body, and it stays in the tool activity. A result belongs
 * to the call it names, so a duplicate call id cannot count twice.
 * @param messages - the projected history.
 * @returns the successful pairs, in history order.
 */
function loadedSkillsOf(messages: readonly ModelMessage[]): LoadedSkill[] {
  const calls = new Map<string, { name: string; tokens: number }>();

  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    const parts = partsOf(message);
    if (parts === undefined) {
      continue;
    }
    for (const part of parts) {
      const call = part as {
        type?: unknown;
        toolCallId?: unknown;
        toolName?: unknown;
        input?: unknown;
      };
      if (
        call.type !== "tool-call" ||
        call.toolName !== "load-skill" ||
        typeof call.toolCallId !== "string"
      ) {
        continue;
      }
      const name = skillNameOf(call.input);
      if (name === undefined || calls.has(call.toolCallId)) {
        continue;
      }
      calls.set(call.toolCallId, {
        name,
        tokens: estimateBreakdownValueTokens(call.input) + TOOL_PART_OVERHEAD,
      });
    }
  }

  const loaded: LoadedSkill[] = [];
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.role !== "tool") {
      continue;
    }
    const parts = partsOf(message);
    if (parts === undefined) {
      continue;
    }
    for (const part of parts) {
      const result = part as {
        type?: unknown;
        toolCallId?: unknown;
        toolName?: unknown;
        output?: unknown;
      };
      if (
        result.type !== "tool-result" ||
        typeof result.toolCallId !== "string"
      ) {
        continue;
      }
      const call = calls.get(result.toolCallId);
      if (call === undefined || answered.has(result.toolCallId)) {
        continue;
      }
      if (result.toolName !== "load-skill" || isFailedOutput(result.output)) {
        continue;
      }
      answered.add(result.toolCallId);
      loaded.push({
        callId: result.toolCallId,
        name: call.name,
        tokens:
          call.tokens +
          estimateToolOutputTokens(result.output) +
          TOOL_PART_OVERHEAD,
      });
    }
  }

  return loaded;
}

/**
 * Add the message part leaves.
 *
 * Each part belongs to exactly one leaf, so a result that carries text and a
 * screenshot feeds the tool activity and the attachments, and never both to
 * one of them. A successful `load-skill` pair is already counted in Skills.
 * @param leaves - the leaves to append to.
 * @param messages - the projected history.
 * @param hasCompactionSummary - whether index 0 is the checkpoint.
 * @param loaded - the successful skill pairs, by call id.
 */
function addMessageLeaves(
  leaves: Leaf[],
  messages: readonly ModelMessage[],
  hasCompactionSummary: boolean,
  loaded: ReadonlyMap<string, LoadedSkill>
): void {
  const add = (kind: ContextBreakdownItemKind, tokens: number): void => {
    if (tokens > 0) {
      leaves.push({ category: "messages", kind, tokens });
    }
  };

  for (const [index, message] of messages.entries()) {
    const isCheckpoint = index === 0 && hasCompactionSummary;

    if (typeof message.content === "string") {
      add(
        isCheckpoint ? "compactionSummary" : kindOfRole(message.role),
        estimateBreakdownTextTokens(message.content)
      );
      continue;
    }

    for (const part of message.content) {
      const { type } = part as { type?: unknown };

      if (type === "file" || type === "image") {
        add("attachments", estimateFilePartTokens(part));
        continue;
      }

      if (type === "tool-result") {
        const result = part as {
          toolCallId?: unknown;
          output?: unknown;
        };
        if (
          typeof result.toolCallId === "string" &&
          loaded.has(result.toolCallId)
        ) {
          continue;
        }
        addToolResult(add, result.output);
        continue;
      }

      if (type === "tool-call") {
        const call = part as {
          toolCallId?: unknown;
          toolName?: unknown;
          input?: unknown;
        };
        if (
          call.toolName === "load-skill" &&
          typeof call.toolCallId === "string" &&
          loaded.has(call.toolCallId)
        ) {
          continue;
        }
        add(
          "toolCalls",
          estimateBreakdownValueTokens(call.input) + TOOL_PART_OVERHEAD
        );
        continue;
      }

      if (
        type === "tool-approval-request" ||
        type === "tool-approval-response"
      ) {
        add("toolCalls", TOOL_PART_OVERHEAD);
        continue;
      }

      if (
        type === "text" ||
        type === "reasoning" ||
        type === "reasoning-file" ||
        type === "custom"
      ) {
        add(
          isCheckpoint ? "compactionSummary" : kindOfRole(message.role),
          estimateBreakdownTextTokens(partText(part))
        );
        continue;
      }

      // A part this build does not know still occupies the prompt. It belongs
      // to the side of the conversation that owns the message.
      add(kindOfRole(message.role), estimateBreakdownValueTokens(part));
    }
  }
}

/** Add one tool result, splitting its files from its text. */
function addToolResult(
  add: (kind: ContextBreakdownItemKind, tokens: number) => void,
  output: unknown
): void {
  const record = output as { type?: unknown; value?: unknown } | null;
  if (record?.type === "content" && Array.isArray(record.value)) {
    for (const part of record.value) {
      const leaf = contentPart(part);
      add(leaf.kind, leaf.tokens);
    }
    add("toolCalls", TOOL_PART_OVERHEAD);
    return;
  }

  add("toolCalls", estimateToolOutputTokens(output) + TOOL_PART_OVERHEAD);
}

/** Add the leaves of the sysprompt, context files, skills, and tools. */
function addRequestLeaves(
  leaves: Leaf[],
  input: ComputeContextBreakdownInput
): void {
  const { prompt, sections } = input;
  const { base, found } = splitBaseFromSections(prompt, sections);

  if (base.length > 0) {
    leaves.push({
      category: "systemPrompt",
      kind: "baseInstructions",
      tokens: estimateBreakdownTextTokens(base),
    });
  }

  for (const index of found) {
    const section = sections[index];
    if (section === undefined) {
      continue;
    }
    if (SKILLS_SECTION.test(section.id)) {
      continue;
    }
    if (section.id === MEMORY_SECTION_ID) {
      const mb = input.memoryBreakdown;
      const totalMemoryTokens =
        mb === undefined
          ? 0
          : mb.operatorTokens + mb.botTokens + mb.projectTokens;
      if (mb !== undefined && totalMemoryTokens > 0) {
        if (mb.operatorTokens > 0) {
          leaves.push({
            category: "memory",
            kind: "memoryIndex",
            name: "operator",
            tokens: mb.operatorTokens,
          });
        }
        if (mb.botTokens > 0) {
          leaves.push({
            category: "memory",
            kind: "memoryIndex",
            name: "bot",
            tokens: mb.botTokens,
          });
        }
        if (mb.projectTokens > 0) {
          leaves.push({
            category: "memory",
            kind: "memoryIndex",
            name: "project",
            tokens: mb.projectTokens,
          });
        }
      } else {
        leaves.push({
          category: "memory",
          kind: "memoryIndex",
          tokens: estimateBreakdownTextTokens(section.text),
        });
      }
      continue;
    }
    if (CONTEXT_SECTION.test(section.id)) {
      for (const match of section.text.matchAll(CONTEXT_FILE_BLOCK)) {
        const [, path, rawContent] = match;
        const content = (rawContent ?? "").trim();
        if (path === undefined || path.length === 0) {
          continue;
        }
        leaves.push({
          category: "contextFiles",
          kind: "contextFile",
          name: path,
          tokens: estimateBreakdownTextTokens(content),
        });
      }
      continue;
    }
    leaves.push({
      category: "systemPrompt",
      kind: "instructionsSection",
      name: section.id,
      tokens: estimateBreakdownTextTokens(section.text),
    });
  }

  for (const index of found) {
    const section = sections[index];
    if (section === undefined || !SKILLS_SECTION.test(section.id)) {
      continue;
    }
    leaves.push({
      category: "skills",
      kind: "skillsIndex",
      count: listedSkillCount(section.text),
      tokens: estimateBreakdownTextTokens(section.text),
    });
  }

  addToolLeaves(leaves, input.declaredToolsJson);
}

/** Add one leaf per built-in tool group and one per MCP Server. */
function addToolLeaves(leaves: Leaf[], declaredToolsJson: string): void {
  let entries: unknown;
  try {
    entries = JSON.parse(declaredToolsJson);
  } catch {
    return;
  }
  if (!Array.isArray(entries)) {
    return;
  }

  let builtinTokens = 0;
  let builtinCount = 0;
  const servers = new Map<string, { tokens: number; count: number }>();

  for (const entry of entries) {
    const name = (entry as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || name.length === 0) {
      continue;
    }
    const tokens = estimateBreakdownValueTokens(entry);
    const separator = name.indexOf("__");
    if (separator > 0) {
      const server = name.slice(0, separator);
      const held = servers.get(server) ?? { tokens: 0, count: 0 };
      servers.set(server, {
        tokens: held.tokens + tokens,
        count: held.count + 1,
      });
      continue;
    }
    builtinTokens += tokens;
    builtinCount += 1;
  }

  if (builtinTokens > 0) {
    leaves.push({
      category: "tools",
      kind: "builtinTools",
      count: builtinCount,
      tokens: builtinTokens,
    });
  }
  for (const [server, held] of servers) {
    leaves.push({
      category: "tools",
      kind: "mcpServer",
      name: server,
      count: held.count,
      tokens: held.tokens,
    });
  }
}

/**
 * Allocate the integer tokens of the present categories.
 *
 * A category with leaves is not empty, so it keeps at least one token: a
 * breakpoint below one percent must not read as an absent part. When the total
 * is smaller than the count, the largest classes keep the seats they can.
 * @param rawTotals - the estimated weight of each present category.
 * @param totalTokens - the authoritative Context Occupancy.
 * @returns one integer total per category, in the same order.
 */
function allocateCategoryTokens(
  rawTotals: readonly number[],
  totalTokens: number
): number[] {
  if (rawTotals.length === 0) {
    return [];
  }
  if (totalTokens < rawTotals.length) {
    return allocateByLargestRemainder(rawTotals, totalTokens);
  }

  const shared = allocateByLargestRemainder(
    rawTotals,
    totalTokens - rawTotals.length
  );

  return shared.map((tokens) => tokens + 1);
}

/** The leaves of one category, reduced to that category's integer tokens. */
function reduceCategory(
  key: ContextBreakdownCategoryKey,
  leaves: readonly Leaf[],
  tokens: number,
  totalTokens: number
): ContextBreakdownCategory | undefined {
  if (leaves.length === 0 || tokens <= 0) {
    return undefined;
  }

  const allocation = allocateByLargestRemainder(
    leaves.map((leaf) => leaf.tokens),
    tokens
  );
  const items = leaves
    .map(
      (leaf, index): ContextBreakdownItem => ({
        kind: leaf.kind,
        ...(leaf.name === undefined ? {} : { name: leaf.name }),
        ...(leaf.count === undefined ? {} : { count: leaf.count }),
        tokens: allocation[index] ?? 0,
        share: (allocation[index] ?? 0) / totalTokens,
      })
    )
    .filter((item) => item.tokens > 0)
    .toSorted((left, right) => right.tokens - left.tokens);

  if (items.length === 0) {
    return undefined;
  }

  return {
    key,
    tokens,
    share: tokens / totalTokens,
    items,
  };
}

/**
 * Compute the Context Breakdown from facts the record already holds.
 *
 * The result sums to `totalTokens` at both levels. It returns `null` when the
 * input carries no weight or the total is not positive, so a reader draws no
 * placeholder zeros.
 * @param input - the request bodies, the projected history, and the total.
 * @returns the reduced breakdown, or null.
 */
export function computeContextBreakdown(
  input: ComputeContextBreakdownInput
): ContextBreakdown | null {
  if (input.totalTokens <= 0) {
    return null;
  }

  const leaves: Leaf[] = [];
  addRequestLeaves(leaves, input);

  const loaded = loadedSkillsOf(input.messages);
  for (const skill of loaded) {
    leaves.push({
      category: "skills",
      kind: "loadedSkill",
      name: skill.name,
      count: 1,
      tokens: skill.tokens,
    });
  }

  addMessageLeaves(
    leaves,
    input.messages,
    input.hasCompactionSummary,
    new Map(loaded.map((skill) => [skill.callId, skill]))
  );

  const positive = aggregateLeaves(leaves);
  if (positive.length === 0) {
    return null;
  }

  const byCategory = new Map<ContextBreakdownCategoryKey, Leaf[]>();
  for (const leaf of positive) {
    const held = byCategory.get(leaf.category) ?? [];
    held.push(leaf);
    byCategory.set(leaf.category, held);
  }

  const present = CONTEXT_BREAKDOWN_CATEGORY_KEYS.filter((key) =>
    byCategory.has(key)
  );
  const rawTotals = present.map((key) =>
    (byCategory.get(key) ?? []).reduce((sum, leaf) => sum + leaf.tokens, 0)
  );
  const allocated = allocateCategoryTokens(rawTotals, input.totalTokens);

  const categories: ContextBreakdownCategory[] = [];
  for (const [index, key] of present.entries()) {
    const category = reduceCategory(
      key,
      byCategory.get(key) ?? [],
      allocated[index] ?? 0,
      input.totalTokens
    );
    if (category !== undefined) {
      categories.push(category);
    }
  }

  if (categories.length === 0) {
    return null;
  }

  return { totalTokens: input.totalTokens, categories };
}
