import {
  plugin_config_table,
  plugin_url_secret_ack_table,
} from "@workspace/db";
import type { Database } from "@workspace/db";
import {
  configFieldValueSchema,
  normalizeScopeRef,
} from "@workspace/shared/plugin";
import type {
  CapabilityScope,
  ConfigFieldValue,
} from "@workspace/shared/plugin";
import { and, eq } from "drizzle-orm";

export interface PluginConfigScopeKey {
  readonly scope: CapabilityScope;
  readonly scopeId: string;
  readonly canonicalId: string;
}

export interface UrlSecretAckRecord {
  readonly urlFingerprint: string;
  readonly confirmedAt: number;
}

/** SQLite repository for `plugin_config` and `plugin_url_secret_ack`. */
export function createPluginConfigRepository(db: Database) {
  return {
    async listForScope(
      target: PluginConfigScopeKey
    ): Promise<Map<string, ConfigFieldValue>> {
      const normalized = normalizeScopeRef(target.scope, target.scopeId);
      const rows = await db
        .select()
        .from(plugin_config_table)
        .where(
          and(
            eq(plugin_config_table.scope, normalized.scope),
            eq(plugin_config_table.scopeId, normalized.scopeId),
            eq(plugin_config_table.canonicalId, target.canonicalId)
          )
        );
      const map = new Map<string, ConfigFieldValue>();
      for (const row of rows) {
        const parsed = configFieldValueSchema.safeParse(row.valueJson);
        if (parsed.success) {
          map.set(row.key, parsed.data);
        }
      }
      return map;
    },

    async setValue(
      input: PluginConfigScopeKey & {
        readonly key: string;
        readonly value: ConfigFieldValue;
      }
    ): Promise<void> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const now = new Date();
      await db
        .insert(plugin_config_table)
        .values({
          scope: normalized.scope,
          scopeId: normalized.scopeId,
          canonicalId: input.canonicalId,
          key: input.key,
          valueJson: input.value,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            plugin_config_table.scope,
            plugin_config_table.scopeId,
            plugin_config_table.canonicalId,
            plugin_config_table.key,
          ],
          set: {
            valueJson: input.value,
            updatedAt: now,
          },
        });
    },

    async deleteValue(
      input: PluginConfigScopeKey & { readonly key: string }
    ): Promise<boolean> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const deleted = await db
        .delete(plugin_config_table)
        .where(
          and(
            eq(plugin_config_table.scope, normalized.scope),
            eq(plugin_config_table.scopeId, normalized.scopeId),
            eq(plugin_config_table.canonicalId, input.canonicalId),
            eq(plugin_config_table.key, input.key)
          )
        )
        .returning({ key: plugin_config_table.key });
      return deleted.length > 0;
    },

    async getUrlSecretAck(
      target: PluginConfigScopeKey
    ): Promise<UrlSecretAckRecord | null> {
      const normalized = normalizeScopeRef(target.scope, target.scopeId);
      const [row] = await db
        .select()
        .from(plugin_url_secret_ack_table)
        .where(
          and(
            eq(plugin_url_secret_ack_table.scope, normalized.scope),
            eq(plugin_url_secret_ack_table.scopeId, normalized.scopeId),
            eq(plugin_url_secret_ack_table.canonicalId, target.canonicalId)
          )
        )
        .limit(1);
      if (!row) {
        return null;
      }
      return {
        urlFingerprint: row.urlFingerprint,
        confirmedAt: row.confirmedAt.getTime(),
      };
    },

    async setUrlSecretAck(
      input: PluginConfigScopeKey & { readonly urlFingerprint: string }
    ): Promise<void> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const now = new Date();
      await db
        .insert(plugin_url_secret_ack_table)
        .values({
          scope: normalized.scope,
          scopeId: normalized.scopeId,
          canonicalId: input.canonicalId,
          urlFingerprint: input.urlFingerprint,
          confirmedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            plugin_url_secret_ack_table.scope,
            plugin_url_secret_ack_table.scopeId,
            plugin_url_secret_ack_table.canonicalId,
          ],
          set: {
            urlFingerprint: input.urlFingerprint,
            confirmedAt: now,
          },
        });
    },

    async deleteUrlSecretAck(target: PluginConfigScopeKey): Promise<boolean> {
      const normalized = normalizeScopeRef(target.scope, target.scopeId);
      const deleted = await db
        .delete(plugin_url_secret_ack_table)
        .where(
          and(
            eq(plugin_url_secret_ack_table.scope, normalized.scope),
            eq(plugin_url_secret_ack_table.scopeId, normalized.scopeId),
            eq(plugin_url_secret_ack_table.canonicalId, target.canonicalId)
          )
        )
        .returning({ canonicalId: plugin_url_secret_ack_table.canonicalId });
      return deleted.length > 0;
    },

    async deleteByScope(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
    }): Promise<void> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      await db
        .delete(plugin_config_table)
        .where(
          and(
            eq(plugin_config_table.scope, normalized.scope),
            eq(plugin_config_table.scopeId, normalized.scopeId)
          )
        );
      await db
        .delete(plugin_url_secret_ack_table)
        .where(
          and(
            eq(plugin_url_secret_ack_table.scope, normalized.scope),
            eq(plugin_url_secret_ack_table.scopeId, normalized.scopeId)
          )
        );
    },

    async deleteByCanonicalId(canonicalId: string): Promise<void> {
      await db
        .delete(plugin_config_table)
        .where(eq(plugin_config_table.canonicalId, canonicalId));
      await db
        .delete(plugin_url_secret_ack_table)
        .where(eq(plugin_url_secret_ack_table.canonicalId, canonicalId));
    },

    async listKeysByCanonicalId(canonicalId: string): Promise<string[]> {
      const rows = await db
        .select({ key: plugin_config_table.key })
        .from(plugin_config_table)
        .where(eq(plugin_config_table.canonicalId, canonicalId));
      return [...new Set(rows.map((row) => row.key))].toSorted();
    },
  };
}

export type PluginConfigRepository = ReturnType<
  typeof createPluginConfigRepository
>;
