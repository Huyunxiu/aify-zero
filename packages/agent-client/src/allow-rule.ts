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

/** The tools that a command Allow Rule names, and a tool Allow Rule trusts. */
export const SHELL_TOOL_NAMES = ["bash", "powershell"] as const;

export type ShellToolName = (typeof SHELL_TOOL_NAMES)[number];

/** Return `true` when a tool name is one of the shell tools. */
export function isShellToolName(toolName: string): toolName is ShellToolName {
  return (SHELL_TOOL_NAMES as readonly string[]).includes(toolName);
}

/**
 * The one command text that a command Allow Rule stores and matches.
 *
 * The shell tool input, the stored rule, matching, and suggestion all call this
 * function. Padding therefore cannot make two spellings of one command into two
 * permissions.
 */
export function normalizeCommandText(command: string): string {
  return command.trim();
}

/**
 * A command in canonical form.
 *
 * The minimum length stays on the input side, so the model-facing JSON Schema
 * keeps `minLength`; the final refine rejects a command that is only padding.
 */
export const commandTextSchema = z
  .string()
  .min(1)
  .transform(normalizeCommandText)
  .refine((command) => command.length > 0, "command must not be empty");

/** Structured permission rule created from an Operator approval action. */
export const allowRuleSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("command"),
    tool: z.enum(SHELL_TOOL_NAMES),
    command: commandTextSchema,
    cwd: z.string().min(1),
    /** Computer identity bound on Bot-scoped rules so approvals never leak across Computers (ADR-0098). */
    computerId: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal("mcp"),
    toolName: z.string().min(1),
    serverName: z.string().min(1),
    /** Stable identity of the owning MCP Server (`host:<id>`, `install:<installId>:<serverKey>`, or `repo:<canonicalId>:<serverKey>`). Legacy null/omitted rules match `host` origin only. */
    serverIdentity: z.string().min(1).nullable().optional(),
    /** Deterministic digest of `(transport.type, url | command)` captured at grant time. */
    transportDigest: z.string().min(1).nullable().optional(),
  }),
  z.object({
    kind: z.literal("path"),
    tool: z.enum(["write-file", "edit-file", "delete-file"]),
    dir: z.string().min(1),
    /** Computer identity bound on Bot-scoped rules so approvals never leak across Computers (ADR-0098). */
    computerId: z.string().min(1).optional(),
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

/**
 * The persistent scope an approval card offers.
 *
 * A rule saves to the attached Project; without one it saves to the Bot, because
 * no Project row exists to hold it.
 */
export function persistentAllowRuleScope(
  projectId: string | null | undefined
): PersistentAllowRuleScope {
  return projectId ? "project" : "bot";
}

export type ApprovalRuleSuggestion = {
  rule: AllowRule;
  persistentScope: PersistentAllowRuleScope;
};

export type ApprovalRequestDescriptor = {
  suggestion?: ApprovalRuleSuggestion;
  judgeEscalation?: "circuit-breaker" | "error";
};

/** Build a stable canonical key for deduplicating or removing an Allow Rule. */
export function allowRuleKey(rule: AllowRule): string {
  switch (rule.kind) {
    case "command": {
      const computerPrefix =
        rule.computerId === undefined ? "" : `${rule.computerId}:`;
      return `command:${computerPrefix}${rule.tool}:${rule.cwd}\u0000${rule.command}`;
    }
    case "mcp": {
      const identityPart = rule.serverIdentity ?? "";
      const transportPart = rule.transportDigest ?? "";
      return `mcp:${identityPart}:${transportPart}:${rule.serverName}:${rule.toolName}`;
    }
    case "path": {
      const computerPrefix =
        rule.computerId === undefined ? "" : `${rule.computerId}:`;
      return `path:${computerPrefix}${rule.tool}:${rule.dir}`;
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

/**
 * Return `true` for a tool rule that runs all shell in its scope.
 *
 * The Operator adds this rule through the rule API, not from an approval card.
 */
export function isAllShellRule(
  rule: AllowRule
): rule is { kind: "tool"; toolName: ShellToolName } {
  return rule.kind === "tool" && isShellToolName(rule.toolName);
}

/**
 * Return the name part of a non-command Allow Rule for a label.
 *
 * Display code handles the command text and the all-shell label before it calls
 * this function.
 */
export function formatAllowRule(
  rule: Exclude<AllowRule, { kind: "command" }>
): string {
  switch (rule.kind) {
    case "mcp": {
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

/** Append one Allow Rule, keeping the list deduplicated. */
export function appendAllowRule(
  rules: readonly AllowRule[],
  rule: AllowRule
): AllowRule[] {
  return dedupeAllowRules([...rules, rule]);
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
    // All-shell trust is not a card action: the Operator adds it through the
    // rule API. A descriptor that carries one is not a suggestion to show.
    if (
      parsedRule.success &&
      !isAllShellRule(parsedRule.data) &&
      (suggestion.persistentScope === "project" ||
        suggestion.persistentScope === "bot")
    ) {
      out.suggestion = {
        rule: parsedRule.data,
        persistentScope: suggestion.persistentScope,
      };
    }
  }

  if (
    raw.judgeEscalation === "circuit-breaker" ||
    raw.judgeEscalation === "error"
  ) {
    out.judgeEscalation = raw.judgeEscalation;
  }

  return out.suggestion || out.judgeEscalation ? out : undefined;
}
