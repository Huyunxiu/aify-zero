/**
 * The structure of the Context Breakdown: the parts that fill the window.
 *
 * The server states facts only. A category is a stable key, an item is a stable
 * kind with an optional name and count, and every count of tokens is an integer.
 * A reader writes the label in its own language, so no text crosses the wire.
 *
 * @module
 */

/**
 * One source of the context, in the order the interface lists them.
 *
 * The order is fixed so a reader learns one sequence, and so the five-part bar
 * gives each source the same colour on every session.
 */
export const CONTEXT_BREAKDOWN_CATEGORY_KEYS = [
  "systemPrompt",
  "contextFiles",
  "skills",
  "tools",
  "messages",
  "memory",
] as const;

/** A source of the context that fills the window. */
export type ContextBreakdownCategoryKey =
  (typeof CONTEXT_BREAKDOWN_CATEGORY_KEYS)[number];

/**
 * The kinds of leaf inside a category.
 *
 * A kind names what a count of tokens belongs to; the interface localizes it.
 * A named kind carries `name`, and a kind that groups several units carries
 * `count`.
 */
export const CONTEXT_BREAKDOWN_ITEM_KINDS = [
  "baseInstructions",
  "instructionsSection",
  "contextFile",
  "skillsIndex",
  "loadedSkill",
  "builtinTools",
  "mcpServer",
  "compactionSummary",
  "userMessages",
  "assistantReplies",
  "toolCalls",
  "attachments",
  "memoryIndex",
] as const;

/** A leaf of the Context Breakdown. */
export type ContextBreakdownItemKind =
  (typeof CONTEXT_BREAKDOWN_ITEM_KINDS)[number];

/**
 * One leaf of the breakdown.
 *
 * `tokens` is an integer, and `share` is its fraction of the whole context, so
 * a reader can draw a bar without another division. The leaves of a category
 * sum to that category's tokens, and the categories sum to the Context
 * Occupancy.
 */
export type ContextBreakdownItem = {
  kind: ContextBreakdownItemKind;
  /** The unit this leaf names, such as a path, a server, or a skill. */
  name?: string;
  /** How many units this leaf groups, when it groups several. */
  count?: number;
  tokens: number;
  /** The fraction of the whole context this leaf holds, from 0 to 1. */
  share: number;
};

/** One source of the context, with its leaves. */
export type ContextBreakdownCategory = {
  key: ContextBreakdownCategoryKey;
  tokens: number;
  /** The fraction of the whole context this category holds, from 0 to 1. */
  share: number;
  items: ContextBreakdownItem[];
};

/**
 * The parts that fill the Context Occupancy.
 *
 * The categories sum to `totalTokens` exactly, and the items of a category sum
 * to its tokens exactly. A category with no leaf is absent. The value is derived
 * on read, so it never becomes a stored fact of its own.
 */
export type ContextBreakdown = {
  totalTokens: number;
  categories: ContextBreakdownCategory[];
};
