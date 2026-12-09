import { z } from "zod";

/**
 * Scope where an Allow Rule is persisted and evaluated.
 *
 * A `session` rule lives on one session row; `project` and `bot` rules persist
 * across sessions for the attached Project or fallback Bot.
 */
export const ALLOW_RULE_SCOPES = ["session", "project", "bot"] as const;

export type AllowRuleScope = (typeof ALLOW_RULE_SCOPES)[number];

export const allowRuleScopeSchema = z.enum(ALLOW_RULE_SCOPES);

/** Structured permission rule created from an Operator approval action. */
export const allowRuleSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("command"),
    tool: z.enum(["bash", "powershell"]),
    tokens: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    kind: z.literal("mcp"),
    toolName: z.string().min(1),
    serverName: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("path"),
    tool: z.enum(["write-file", "edit-file", "delete-file"]),
    dir: z.string().min(1),
  }),
  z.object({
    kind: z.literal("host"),
    tool: z.literal("web-fetch"),
    host: z.string().min(1),
  }),
  z.object({
    kind: z.literal("tool"),
    toolName: z.string().min(1),
  }),
]);

export type AllowRule = z.infer<typeof allowRuleSchema>;

export type PersistentAllowRuleScope = "project" | "bot";

export type ApprovalRuleSuggestion = {
  rule: AllowRule;
  label: string;
  persistentScope: PersistentAllowRuleScope;
};

export type ApprovalRequestDescriptor = {
  suggestion?: ApprovalRuleSuggestion;
  judgeReason?: string;
  judgeEscalation?: "circuit-breaker" | "error";
};

/** Build a stable canonical key for deduplicating or removing an Allow Rule. */
export function allowRuleKey(rule: AllowRule): string {
  switch (rule.kind) {
    case "command": {
      return `command:${rule.tool}:${rule.tokens.join("\u0000")}`;
    }
    case "mcp": {
      return `mcp:${rule.serverName ?? ""}:${rule.toolName}`;
    }
    case "path": {
      return `path:${rule.tool}:${rule.dir}`;
    }
    case "host": {
      return `host:${rule.tool}:${rule.host.toLowerCase()}`;
    }
    case "tool": {
      return `tool:${rule.toolName}`;
    }
    default: {
      const _exhaustive: never = rule;
      throw new Error(`Unsupported allow rule: ${String(_exhaustive)}`);
    }
  }
}

/** Format an Allow Rule into the human-readable `'xx'` label shown in approval UI and rule lists. */
export function formatAllowRule(rule: AllowRule): string {
  switch (rule.kind) {
    case "command": {
      return rule.tokens.join(" ");
    }
    case "mcp": {
      if (!rule.serverName) {
        return rule.toolName;
      }
      const prefix = `${rule.serverName}__`;
      const shortName = rule.toolName.startsWith(prefix)
        ? rule.toolName.slice(prefix.length)
        : rule.toolName;
      return `${rule.serverName} · ${shortName}`;
    }
    case "path": {
      return `${rule.tool} (${rule.dir}/**)`;
    }
    case "host": {
      return `${rule.tool} (${rule.host})`;
    }
    case "tool": {
      return rule.toolName;
    }
    default: {
      const _exhaustive: never = rule;
      throw new Error(`Unsupported allow rule: ${String(_exhaustive)}`);
    }
  }
}

/** Deduplicate Allow Rules while preserving order. */
export function dedupeAllowRules(rules: readonly AllowRule[]): AllowRule[] {
  const seen = new Set<string>();
  const result: AllowRule[] = [];
  for (const rule of rules) {
    const key = allowRuleKey(rule);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(rule);
  }
  return result;
}

/** Parse stored raw Allow Rules, dropping malformed entries safely. */
export function parseAllowRules(raw: unknown): AllowRule[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const parsed: AllowRule[] = [];
  for (const item of raw) {
    const result = allowRuleSchema.safeParse(item);
    if (result.success) {
      parsed.push(result.data);
    }
  }
  return dedupeAllowRules(parsed);
}

/** Safely narrow an unknown `part.approval.descriptor` into `ApprovalRequestDescriptor`. */
export function readApprovalRequestDescriptor(
  descriptor: unknown
): ApprovalRequestDescriptor | undefined {
  if (!descriptor || typeof descriptor !== "object") {
    return undefined;
  }
  const raw = descriptor as Record<string, unknown>;
  const out: ApprovalRequestDescriptor = {};

  if (raw.suggestion && typeof raw.suggestion === "object") {
    const suggestion = raw.suggestion as Record<string, unknown>;
    const parsedRule = allowRuleSchema.safeParse(suggestion.rule);
    if (
      parsedRule.success &&
      typeof suggestion.label === "string" &&
      (suggestion.persistentScope === "project" ||
        suggestion.persistentScope === "bot")
    ) {
      out.suggestion = {
        rule: parsedRule.data,
        label: suggestion.label,
        persistentScope: suggestion.persistentScope,
      };
    }
  }

  if (typeof raw.judgeReason === "string" && raw.judgeReason.length > 0) {
    out.judgeReason = raw.judgeReason;
  }

  if (
    raw.judgeEscalation === "circuit-breaker" ||
    raw.judgeEscalation === "error"
  ) {
    out.judgeEscalation = raw.judgeEscalation;
  }

  return out.suggestion || out.judgeReason || out.judgeEscalation
    ? out
    : undefined;
}
