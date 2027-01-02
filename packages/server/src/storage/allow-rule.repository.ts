import {
  allowRuleKey,
  allowRuleSchema,
  dedupeAllowRules,
  LOCAL_COMPUTER_ID,
} from "@workspace/agent-client";
import type { AllowRule, AllowRuleScope } from "@workspace/agent-client";
import { allow_rule_table, session_table } from "@workspace/db";
import type { AllowRuleRowModel, Database } from "@workspace/db";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";

export interface AllowRuleScopeRef {
  readonly scope: AllowRuleScope;
  readonly scopeId: string;
}

export interface InvalidateMcpAllowRulesInput {
  /** Exact `server_identity` to delete (`host:<id>`, `install:<installId>:<serverKey>`, `repo:<canonicalId>:<serverKey>`). */
  readonly serverIdentity: string;
  /** When the changed server has `origin === "host"`, also remove legacy `NULL` MCP rules matching this `serverName`. */
  readonly hostServerName?: string;
  /** Optional scope restriction for Bot- or Project-scoped config edits (also covers sessions owned by that Bot or Project). */
  readonly scopeFilter?: {
    readonly scope: "bot" | "project";
    readonly scopeId: string;
  };
}

function normalizeRuleForScope(
  scope: AllowRuleScope,
  rule: AllowRule
): AllowRule {
  if (
    scope === "bot" &&
    (rule.kind === "command" || rule.kind === "path") &&
    rule.computerId === undefined
  ) {
    return { ...rule, computerId: LOCAL_COMPUTER_ID };
  }
  return rule;
}

function parseRow(row: AllowRuleRowModel): AllowRule | null {
  const parsed = allowRuleSchema.safeParse(row.ruleJson);
  if (!parsed.success) {
    return null;
  }
  const rule = parsed.data;
  if (rule.kind === "mcp") {
    const serverIdentity = row.serverIdentity ?? rule.serverIdentity ?? null;
    const transportDigest = row.transportDigest ?? rule.transportDigest ?? null;
    return {
      kind: "mcp",
      toolName: rule.toolName,
      serverName: rule.serverName,
      ...(serverIdentity === null ? {} : { serverIdentity }),
      ...(transportDigest === null ? {} : { transportDigest }),
    };
  }
  if (rule.kind === "command" || rule.kind === "path") {
    const computerId =
      row.computerId ??
      rule.computerId ??
      (row.scope === "bot" ? LOCAL_COMPUTER_ID : undefined);
    return computerId === undefined ? rule : { ...rule, computerId };
  }
  return rule;
}

function toInsertRow(
  scope: AllowRuleScope,
  scopeId: string,
  rawRule: AllowRule,
  createdAt: Date
) {
  const rule = normalizeRuleForScope(scope, rawRule);
  return {
    scope,
    scopeId,
    kind: rule.kind,
    ruleKey: allowRuleKey(rule),
    serverIdentity: rule.kind === "mcp" ? (rule.serverIdentity ?? null) : null,
    transportDigest:
      rule.kind === "mcp" ? (rule.transportDigest ?? null) : null,
    computerId:
      rule.kind === "command" || rule.kind === "path"
        ? (rule.computerId ?? null)
        : null,
    ruleJson: rule,
    createdAt,
  };
}

/**
 * Single authoritative repository over the normalized `allow_rule` table.
 *
 * Replaces the legacy `allow_rules` JSON columns on `bot`, `project`, and
 * `session` so loading, deduplication, and `McpHost.reconcile` transport-change
 * invalidation execute atomically over indexed SQL columns.
 */
export function createAllowRuleRepository(db: Database) {
  const listForScope = async (
    scope: AllowRuleScope,
    scopeId: string
  ): Promise<AllowRule[]> => {
    const rows = await db
      .select()
      .from(allow_rule_table)
      .where(
        and(
          eq(allow_rule_table.scope, scope),
          eq(allow_rule_table.scopeId, scopeId)
        )
      )
      .orderBy(asc(allow_rule_table.createdAt), asc(allow_rule_table.id));
    const parsed: AllowRule[] = [];
    for (const row of rows) {
      const rule = parseRow(row);
      if (rule !== null) {
        parsed.push(rule);
      }
    }
    return dedupeAllowRules(parsed);
  };

  const listByScopeIds = async (
    scope: AllowRuleScope,
    scopeIds: readonly string[]
  ): Promise<Map<string, AllowRule[]>> => {
    const result = new Map<string, AllowRule[]>();
    const uniqueIds = [...new Set(scopeIds)];
    if (uniqueIds.length === 0) {
      return result;
    }

    const rows = await db
      .select()
      .from(allow_rule_table)
      .where(
        and(
          eq(allow_rule_table.scope, scope),
          inArray(allow_rule_table.scopeId, uniqueIds)
        )
      )
      .orderBy(asc(allow_rule_table.createdAt), asc(allow_rule_table.id));

    for (const row of rows) {
      const rule = parseRow(row);
      if (rule === null) {
        continue;
      }
      const list = result.get(row.scopeId) ?? [];
      list.push(rule);
      result.set(row.scopeId, list);
    }

    for (const [id, list] of result.entries()) {
      result.set(id, dedupeAllowRules(list));
    }
    return result;
  };

  const listForScopes = async (
    scopes: readonly AllowRuleScopeRef[]
  ): Promise<AllowRule[]> => {
    if (scopes.length === 0) {
      return [];
    }
    const predicates = scopes.map((ref) =>
      and(
        eq(allow_rule_table.scope, ref.scope),
        eq(allow_rule_table.scopeId, ref.scopeId)
      )
    );
    const rows = await db
      .select()
      .from(allow_rule_table)
      .where(or(...predicates))
      .orderBy(asc(allow_rule_table.createdAt), asc(allow_rule_table.id));

    const byKey = new Map<string, AllowRule[]>();
    for (const row of rows) {
      const rule = parseRow(row);
      if (rule === null) {
        continue;
      }
      const key = `${row.scope}\u0000${row.scopeId}`;
      const list = byKey.get(key) ?? [];
      list.push(rule);
      byKey.set(key, list);
    }

    // Preserve the caller's scope precedence order when merging.
    const merged: AllowRule[] = [];
    for (const ref of scopes) {
      const list = byKey.get(`${ref.scope}\u0000${ref.scopeId}`);
      if (list) {
        merged.push(...list);
      }
    }
    return dedupeAllowRules(merged);
  };

  const replaceForScope = async (
    scope: AllowRuleScope,
    scopeId: string,
    rules: readonly AllowRule[]
  ): Promise<AllowRule[]> => {
    const normalized = dedupeAllowRules(
      rules.map((rule) => normalizeRuleForScope(scope, rule))
    );
    await db.transaction(async (tx) => {
      await tx
        .delete(allow_rule_table)
        .where(
          and(
            eq(allow_rule_table.scope, scope),
            eq(allow_rule_table.scopeId, scopeId)
          )
        );
      if (normalized.length > 0) {
        const baseMs = Date.now();
        await tx
          .insert(allow_rule_table)
          .values(
            normalized.map((rule, index) =>
              toInsertRow(scope, scopeId, rule, new Date(baseMs + index))
            )
          )
          .onConflictDoNothing();
      }
    });
    return normalized;
  };

  const addForScope = async (
    scope: AllowRuleScope,
    scopeId: string,
    rule: AllowRule
  ): Promise<void> => {
    await db
      .insert(allow_rule_table)
      .values(toInsertRow(scope, scopeId, rule, new Date()))
      .onConflictDoNothing();
  };

  const deleteByScope = async (
    scope: AllowRuleScope,
    scopeId: string
  ): Promise<number> => {
    const deleted = await db
      .delete(allow_rule_table)
      .where(
        and(
          eq(allow_rule_table.scope, scope),
          eq(allow_rule_table.scopeId, scopeId)
        )
      )
      .returning({ id: allow_rule_table.id });
    return deleted.length;
  };

  const invalidateMcpByIdentity = async (
    input: InvalidateMcpAllowRulesInput
  ): Promise<number> =>
    await db.transaction(async (tx) => {
      let scopePredicate = undefined as ReturnType<typeof or> | undefined;
      if (input.scopeFilter !== undefined) {
        const { scope, scopeId } = input.scopeFilter;
        const sessionRows = await tx
          .select({ id: session_table.id })
          .from(session_table)
          .where(
            scope === "project"
              ? eq(session_table.projectId, scopeId)
              : eq(session_table.botId, scopeId)
          );
        const sessionIds = sessionRows.map((row) => row.id);
        const targetPredicate = and(
          eq(allow_rule_table.scope, scope),
          eq(allow_rule_table.scopeId, scopeId)
        );
        scopePredicate =
          sessionIds.length > 0
            ? or(
                targetPredicate,
                and(
                  eq(allow_rule_table.scope, "session"),
                  inArray(allow_rule_table.scopeId, sessionIds)
                )
              )
            : targetPredicate;
      }

      const boundConditions = [
        eq(allow_rule_table.kind, "mcp"),
        eq(allow_rule_table.serverIdentity, input.serverIdentity),
        ...(scopePredicate === undefined ? [] : [scopePredicate]),
      ];

      const deletedBound = await tx
        .delete(allow_rule_table)
        .where(and(...boundConditions))
        .returning({ id: allow_rule_table.id });

      let removed = deletedBound.length;

      // Legacy NULL rows match `host` origin only; clear matching serverName rows when a host server changes.
      if (input.hostServerName !== undefined) {
        const legacyConditions = [
          eq(allow_rule_table.kind, "mcp"),
          isNull(allow_rule_table.serverIdentity),
          ...(scopePredicate === undefined ? [] : [scopePredicate]),
        ];
        const legacyRows = await tx
          .select()
          .from(allow_rule_table)
          .where(and(...legacyConditions));
        const matchingLegacyIds = legacyRows
          .filter((row) => {
            const parsed = parseRow(row);
            return (
              parsed?.kind === "mcp" &&
              parsed.serverName === input.hostServerName
            );
          })
          .map((row) => row.id);
        if (matchingLegacyIds.length > 0) {
          const deletedLegacy = await tx
            .delete(allow_rule_table)
            .where(inArray(allow_rule_table.id, matchingLegacyIds))
            .returning({ id: allow_rule_table.id });
          removed += deletedLegacy.length;
        }
      }

      return removed;
    });

  const invalidateMcpByIdentityPrefix = async (
    prefix: string
  ): Promise<number> => {
    const deleted = await db
      .delete(allow_rule_table)
      .where(
        and(
          eq(allow_rule_table.kind, "mcp"),
          sql`substr(${allow_rule_table.serverIdentity}, 1, length(${prefix})) = ${prefix}`
        )
      )
      .returning({ id: allow_rule_table.id });
    return deleted.length;
  };

  return {
    listForScope,
    listByScopeIds,
    listForScopes,
    replaceForScope,
    addForScope,
    deleteByScope,
    invalidateMcpByIdentity,
    invalidateMcpByIdentityPrefix,
  };
}

export type AllowRuleRepository = ReturnType<typeof createAllowRuleRepository>;
