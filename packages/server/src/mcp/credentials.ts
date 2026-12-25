import type {
  McpCredentialKind,
  McpCredentialRecord,
  McpCredentialScopeRef,
  McpCredentialStore,
} from "@workspace/agent";
import { OPERATOR_CREDENTIAL_SCOPE } from "@workspace/agent";
import { mcp_credential_table } from "@workspace/db";
import type { Database } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

/** Addressing slot for one OAuth credential partition in `mcp_credential`. */
export interface McpCredentialSlot {
  readonly scope: McpCredentialScopeRef["scope"];
  readonly scopeId: string;
  readonly resourceKey: string;
}

const DEFAULT_SLOT: McpCredentialSlot = {
  scope: OPERATOR_CREDENTIAL_SCOPE.scope,
  scopeId: OPERATOR_CREDENTIAL_SCOPE.scopeId,
  resourceKey: "",
};

function normalizeSlot(slot?: Partial<McpCredentialSlot>): McpCredentialSlot {
  return {
    scope: slot?.scope ?? DEFAULT_SLOT.scope,
    scopeId: slot?.scopeId ?? DEFAULT_SLOT.scopeId,
    resourceKey: slot?.resourceKey ?? DEFAULT_SLOT.resourceKey,
  };
}

/**
 * SQLite-backed store for `mcp_credential`, isolated by
 * `(server_id, scope, scope_id, resource_key, kind)`.
 */
export class SqliteMcpCredentialStore implements McpCredentialStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** Return a `McpCredentialStore` view pinned to one `(scope, scopeId, resourceKey)` slot. */
  scoped(slot: Partial<McpCredentialSlot>): McpCredentialStore {
    const resolved = normalizeSlot(slot);
    return {
      read: <T>(serverId: string, kind: McpCredentialKind) =>
        this.read<T>(serverId, kind, resolved),
      write: <T>(serverId: string, kind: McpCredentialKind, value: T) =>
        this.write<T>(serverId, kind, value, resolved),
      delete: (
        serverId: string,
        kind: McpCredentialKind,
        expectedGeneration?: number
      ) => this.delete(serverId, kind, expectedGeneration, resolved),
      deleteAll: (serverId: string) => this.deleteAll(serverId, resolved),
    };
  }

  async read<T>(
    serverId: string,
    kind: McpCredentialKind,
    slot?: Partial<McpCredentialSlot>
  ): Promise<McpCredentialRecord<T> | undefined> {
    const resolved = normalizeSlot(slot);
    const [row] = await this.#db
      .select()
      .from(mcp_credential_table)
      .where(
        and(
          eq(mcp_credential_table.serverId, serverId),
          eq(mcp_credential_table.scope, resolved.scope),
          eq(mcp_credential_table.scopeId, resolved.scopeId),
          eq(mcp_credential_table.resourceKey, resolved.resourceKey),
          eq(mcp_credential_table.kind, kind)
        )
      )
      .limit(1);

    if (row === undefined) {
      return undefined;
    }

    return { value: row.content as T, generation: row.generation };
  }

  async write<T>(
    serverId: string,
    kind: McpCredentialKind,
    value: T,
    slot?: Partial<McpCredentialSlot>
  ): Promise<McpCredentialRecord<T>> {
    const resolved = normalizeSlot(slot);
    const [row] = await this.#db
      .insert(mcp_credential_table)
      .values({
        serverId,
        scope: resolved.scope,
        scopeId: resolved.scopeId,
        resourceKey: resolved.resourceKey,
        kind,
        content: value,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [
          mcp_credential_table.serverId,
          mcp_credential_table.scope,
          mcp_credential_table.scopeId,
          mcp_credential_table.resourceKey,
          mcp_credential_table.kind,
        ],
        set: {
          content: value,
          // Increment generation in SQL so concurrent refreshes never lose an update.
          generation: sql`${mcp_credential_table.generation} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning();

    if (row === undefined) {
      throw new Error("Failed to store an MCP credential");
    }

    return { value: row.content as T, generation: row.generation };
  }

  async delete(
    serverId: string,
    kind: McpCredentialKind,
    expectedGeneration?: number,
    slot?: Partial<McpCredentialSlot>
  ): Promise<boolean> {
    const resolved = normalizeSlot(slot);
    const base = [
      eq(mcp_credential_table.serverId, serverId),
      eq(mcp_credential_table.scope, resolved.scope),
      eq(mcp_credential_table.scopeId, resolved.scopeId),
      eq(mcp_credential_table.resourceKey, resolved.resourceKey),
      eq(mcp_credential_table.kind, kind),
    ];
    const condition =
      expectedGeneration === undefined
        ? and(...base)
        : and(...base, eq(mcp_credential_table.generation, expectedGeneration));

    const rows = await this.#db
      .delete(mcp_credential_table)
      .where(condition)
      .returning({ kind: mcp_credential_table.kind });

    return rows.length > 0;
  }

  /**
   * Delete stored credentials for `serverId`.
   *
   * When `slot` is provided, deletes only that `(scope, scopeId, resourceKey)` slot;
   * when omitted, deletes every slot belonging to `serverId`.
   */
  async deleteAll(
    serverId: string,
    slot?: Partial<McpCredentialSlot>
  ): Promise<void> {
    if (slot === undefined) {
      await this.#db
        .delete(mcp_credential_table)
        .where(eq(mcp_credential_table.serverId, serverId));
      return;
    }
    const resolved = normalizeSlot(slot);
    await this.#db
      .delete(mcp_credential_table)
      .where(
        and(
          eq(mcp_credential_table.serverId, serverId),
          eq(mcp_credential_table.scope, resolved.scope),
          eq(mcp_credential_table.scopeId, resolved.scopeId),
          eq(mcp_credential_table.resourceKey, resolved.resourceKey)
        )
      );
  }

  /** Delete every credential row whose `serverId` starts with `prefix`. */
  async deleteByServerIdPrefix(prefix: string): Promise<string[]> {
    const rows = await this.#db
      .delete(mcp_credential_table)
      .where(
        sql`substr(${mcp_credential_table.serverId}, 1, length(${prefix})) = ${prefix}`
      )
      .returning({ serverId: mcp_credential_table.serverId });
    return [...new Set(rows.map((row) => row.serverId))];
  }

  /** Cascade-delete OAuth credentials scoped to a deleted Bot or Project. */
  async deleteByScope(
    scope: McpCredentialScopeRef["scope"],
    scopeId: string
  ): Promise<void> {
    await this.#db
      .delete(mcp_credential_table)
      .where(
        and(
          eq(mcp_credential_table.scope, scope),
          eq(mcp_credential_table.scopeId, scopeId)
        )
      );
  }

  /**
   * Whether stored Authorization Tokens exist for `serverId`.
   *
   * Checks the exact `(scope, scopeId, resourceKey)` slot when `slot` is passed,
   * or any stored token row for `serverId` when `slot` is omitted.
   */
  async hasTokens(
    serverId: string,
    slot?: Partial<McpCredentialSlot>
  ): Promise<boolean> {
    if (slot !== undefined) {
      return (await this.read(serverId, "tokens", slot)) !== undefined;
    }
    const [row] = await this.#db
      .select({ kind: mcp_credential_table.kind })
      .from(mcp_credential_table)
      .where(
        and(
          eq(mcp_credential_table.serverId, serverId),
          eq(mcp_credential_table.kind, "tokens")
        )
      )
      .limit(1);
    return row !== undefined;
  }
}
