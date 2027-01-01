import { builtin_plugin_state_table } from "@workspace/db";
import type { Database } from "@workspace/db";

/** Persisted Operator enablement and component-disable override for one Built-in Plugin. */
export interface PersistedBuiltInPluginState {
  readonly canonicalId: string;
  readonly enabled: boolean;
  readonly disabledComponents: readonly string[];
  readonly updatedAt: number;
}

/** SQLite repository storing persisted Built-in Plugin toggle overrides without touching `plugin_install_record`. */
export function createBuiltInPluginStateRepository(db: Database) {
  return {
    async listAll(): Promise<PersistedBuiltInPluginState[]> {
      const rows = await db.select().from(builtin_plugin_state_table);
      return rows.map((row) => ({
        canonicalId: row.canonicalId,
        enabled: row.enabled,
        disabledComponents: row.disabledComponentsJson,
        updatedAt: row.updatedAt.getTime(),
      }));
    },

    async upsert(input: {
      readonly canonicalId: string;
      readonly enabled: boolean;
      readonly disabledComponents: readonly string[];
    }): Promise<void> {
      const now = new Date();
      await db
        .insert(builtin_plugin_state_table)
        .values({
          canonicalId: input.canonicalId,
          enabled: input.enabled,
          disabledComponentsJson: [...input.disabledComponents],
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [builtin_plugin_state_table.canonicalId],
          set: {
            enabled: input.enabled,
            disabledComponentsJson: [...input.disabledComponents],
            updatedAt: now,
          },
        });
    },
  };
}

export type BuiltInPluginStateRepository = ReturnType<
  typeof createBuiltInPluginStateRepository
>;
