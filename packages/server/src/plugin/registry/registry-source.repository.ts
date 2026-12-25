import { randomUUID } from "node:crypto";

import { plugin_registry_source_table } from "@workspace/db";
import type { Database, PluginRegistrySourceModel } from "@workspace/db";
import {
  isBuiltinRegistryNamespace,
  isValidRegistryNamespace,
} from "@workspace/shared/plugin";
import type {
  RegistryAdapterKind,
  RegistrySourceConfig,
  RegistrySourceRecord,
} from "@workspace/shared/plugin";
import { asc, eq } from "drizzle-orm";

import { ApiError } from "../../errors";
import {
  assertNoUrlCredentials,
  validateRegistryAuthHeaders,
} from "./registry-auth";

/** Internal representation retaining auth header templates for server-side requests. */
export interface StoredRegistrySource {
  readonly sourceId: string;
  readonly namespace: string;
  readonly displayName: string;
  readonly adapterKind: RegistryAdapterKind;
  readonly url: string;
  readonly enabled: boolean;
  readonly builtinPreset: boolean;
  readonly authHeaders: Readonly<Record<string, string>>;
  readonly config: RegistrySourceConfig;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface BuiltinRegistryPresetDefinition {
  readonly sourceId: string;
  readonly namespace: string;
  readonly displayName: string;
  readonly adapterKind: RegistryAdapterKind;
  readonly url: string;
  readonly defaultEnabled: boolean;
  readonly config: RegistrySourceConfig;
}

/** Built-in read-only Registry presets (`@skills` enabled; `@mcp` and `@official` disabled by default). */
export const BUILTIN_REGISTRY_PRESETS: readonly BuiltinRegistryPresetDefinition[] =
  [
    {
      sourceId: "preset:@skills",
      namespace: "@skills",
      displayName: "skills.sh Directory",
      adapterKind: "skill-source",
      url: "https://skills.sh",
      defaultEnabled: true,
      config: { skillMode: "skills-sh" },
    },
    {
      sourceId: "preset:@mcp",
      namespace: "@mcp",
      displayName: "Official MCP Registry",
      adapterKind: "mcp-registry",
      url: "https://registry.modelcontextprotocol.io",
      defaultEnabled: false,
      config: {},
    },
    {
      sourceId: "preset:@official",
      namespace: "@official",
      displayName: "Aify Official Registry",
      adapterKind: "aify-json",
      url: "",
      defaultEnabled: false,
      config: {},
    },
  ];

const BUILTIN_BY_NAMESPACE = new Map(
  BUILTIN_REGISTRY_PRESETS.map((preset) => [preset.namespace, preset])
);
const BUILTIN_BY_ID = new Map(
  BUILTIN_REGISTRY_PRESETS.map((preset) => [preset.sourceId, preset])
);

export interface CreateRegistrySourceInput {
  readonly namespace: string;
  readonly displayName: string;
  readonly adapterKind: RegistryAdapterKind;
  readonly url: string;
  readonly enabled?: boolean;
  readonly authHeaders?: Readonly<Record<string, string>>;
  readonly config?: RegistrySourceConfig;
}

export interface UpdateRegistrySourceInput {
  readonly displayName?: string;
  readonly url?: string;
  readonly enabled?: boolean;
  readonly authHeaders?: Readonly<Record<string, string>>;
  readonly config?: RegistrySourceConfig;
}

/** Strip auth header templates and return the secret-transparent public view. */
export function toPublicRegistrySource(
  source: StoredRegistrySource
): RegistrySourceRecord {
  const authHeaderNames = Object.keys(source.authHeaders).toSorted();
  return {
    sourceId: source.sourceId,
    namespace: source.namespace,
    displayName: source.displayName,
    adapterKind: source.adapterKind,
    url: source.url,
    enabled: source.enabled,
    builtinPreset: source.builtinPreset,
    authHeaderNames,
    hasAuthHeaders: authHeaderNames.length > 0,
    config: source.config,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
  };
}

function rowToStored(row: PluginRegistrySourceModel): StoredRegistrySource {
  return {
    sourceId: row.sourceId,
    namespace: row.namespace,
    displayName: row.displayName,
    adapterKind: row.adapterKind,
    url: row.url,
    enabled: row.enabled,
    builtinPreset: row.builtinPreset,
    authHeaders: row.authHeadersJson,
    config: row.configJson,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

function presetToStored(
  preset: BuiltinRegistryPresetDefinition,
  overrideRow?: PluginRegistrySourceModel
): StoredRegistrySource {
  return {
    sourceId: preset.sourceId,
    namespace: preset.namespace,
    displayName: preset.displayName,
    adapterKind: preset.adapterKind,
    url: preset.url,
    enabled: overrideRow ? overrideRow.enabled : preset.defaultEnabled,
    builtinPreset: true,
    authHeaders: {},
    config: preset.config,
    createdAt: overrideRow ? overrideRow.createdAt.getTime() : 0,
    updatedAt: overrideRow ? overrideRow.updatedAt.getTime() : 0,
  };
}

/**
 * SQLite repository for Registry source configurations and built-in preset
 * enablement overrides.
 */
export function createRegistrySourceRepository(db: Database) {
  const listStored = async (): Promise<StoredRegistrySource[]> => {
    const rows = await db
      .select()
      .from(plugin_registry_source_table)
      .orderBy(asc(plugin_registry_source_table.createdAt));

    const overrideByNamespace = new Map<string, PluginRegistrySourceModel>();
    const customSources: StoredRegistrySource[] = [];

    for (const row of rows) {
      if (BUILTIN_BY_NAMESPACE.has(row.namespace)) {
        overrideByNamespace.set(row.namespace, row);
      } else {
        customSources.push(rowToStored(row));
      }
    }

    const presets = BUILTIN_REGISTRY_PRESETS.map((preset) =>
      presetToStored(preset, overrideByNamespace.get(preset.namespace))
    );
    return [...presets, ...customSources];
  };

  const findStoredById = async (
    sourceId: string
  ): Promise<StoredRegistrySource | null> => {
    const preset = BUILTIN_BY_ID.get(sourceId);
    if (preset) {
      const [row] = await db
        .select()
        .from(plugin_registry_source_table)
        .where(eq(plugin_registry_source_table.namespace, preset.namespace))
        .limit(1);
      return presetToStored(preset, row);
    }

    const [row] = await db
      .select()
      .from(plugin_registry_source_table)
      .where(eq(plugin_registry_source_table.sourceId, sourceId))
      .limit(1);
    return row ? rowToStored(row) : null;
  };

  const findStoredByNamespace = async (
    namespace: string
  ): Promise<StoredRegistrySource | null> => {
    const preset = BUILTIN_BY_NAMESPACE.get(namespace);
    if (preset) {
      const [row] = await db
        .select()
        .from(plugin_registry_source_table)
        .where(eq(plugin_registry_source_table.namespace, preset.namespace))
        .limit(1);
      return presetToStored(preset, row);
    }

    const [row] = await db
      .select()
      .from(plugin_registry_source_table)
      .where(eq(plugin_registry_source_table.namespace, namespace))
      .limit(1);
    return row ? rowToStored(row) : null;
  };

  return {
    listStored,
    findStoredById,
    findStoredByNamespace,

    async listPublic(): Promise<RegistrySourceRecord[]> {
      const stored = await listStored();
      return stored.map(toPublicRegistrySource);
    },

    async create(
      input: CreateRegistrySourceInput
    ): Promise<StoredRegistrySource> {
      const namespace = input.namespace.trim().toLowerCase();
      if (!isValidRegistryNamespace(namespace)) {
        throw new ApiError("BAD_REQUEST", {
          message: `Invalid Registry namespace "${input.namespace}".`,
        });
      }
      if (isBuiltinRegistryNamespace(namespace)) {
        throw new ApiError("REGISTRY_PRESET_READONLY", {
          data: { namespace },
        });
      }

      const existing = await findStoredByNamespace(namespace);
      if (existing) {
        throw new ApiError("REGISTRY_ALREADY_EXISTS", {
          data: { namespace },
        });
      }

      const url = input.url.trim();
      if (url === "") {
        throw new ApiError("BAD_REQUEST", {
          message: "Custom Registry source requires a non-empty url.",
        });
      }
      assertNoUrlCredentials(url);

      const authHeaders = input.authHeaders ?? {};
      validateRegistryAuthHeaders(authHeaders, url);

      const now = new Date();
      const sourceId = randomUUID();
      const [row] = await db
        .insert(plugin_registry_source_table)
        .values({
          sourceId,
          namespace,
          displayName: input.displayName.trim(),
          adapterKind: input.adapterKind,
          url,
          enabled: input.enabled ?? true,
          builtinPreset: false,
          authHeadersJson: { ...authHeaders },
          configJson: input.config ?? {},
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      if (!row) {
        throw new Error("Failed to insert plugin_registry_source row.");
      }
      return rowToStored(row);
    },

    async update(
      sourceId: string,
      patch: UpdateRegistrySourceInput
    ): Promise<StoredRegistrySource> {
      const preset = BUILTIN_BY_ID.get(sourceId);
      if (preset) {
        if (
          patch.url !== undefined ||
          patch.displayName !== undefined ||
          patch.authHeaders !== undefined ||
          patch.config !== undefined
        ) {
          throw new ApiError("REGISTRY_PRESET_READONLY", {
            data: { namespace: preset.namespace },
          });
        }
        const nextEnabled = patch.enabled ?? preset.defaultEnabled;
        const now = new Date();
        const [existing] = await db
          .select()
          .from(plugin_registry_source_table)
          .where(eq(plugin_registry_source_table.namespace, preset.namespace))
          .limit(1);

        if (existing) {
          const [updated] = await db
            .update(plugin_registry_source_table)
            .set({ enabled: nextEnabled, updatedAt: now })
            .where(eq(plugin_registry_source_table.sourceId, existing.sourceId))
            .returning();
          return presetToStored(preset, updated);
        }

        const [inserted] = await db
          .insert(plugin_registry_source_table)
          .values({
            sourceId: preset.sourceId,
            namespace: preset.namespace,
            displayName: preset.displayName,
            adapterKind: preset.adapterKind,
            url: preset.url,
            enabled: nextEnabled,
            builtinPreset: true,
            authHeadersJson: {},
            configJson: preset.config,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        return presetToStored(preset, inserted);
      }

      const existing = await findStoredById(sourceId);
      if (!existing) {
        throw new ApiError("REGISTRY_NOT_FOUND", {
          data: { identifier: sourceId },
        });
      }

      const nextUrl = patch.url === undefined ? existing.url : patch.url.trim();
      if (nextUrl === "") {
        throw new ApiError("BAD_REQUEST", {
          message: "Custom Registry source requires a non-empty url.",
        });
      }
      assertNoUrlCredentials(nextUrl);
      const nextHeaders =
        patch.authHeaders === undefined
          ? existing.authHeaders
          : patch.authHeaders;
      validateRegistryAuthHeaders(nextHeaders, nextUrl);

      const [row] = await db
        .update(plugin_registry_source_table)
        .set({
          ...(patch.displayName === undefined
            ? {}
            : { displayName: patch.displayName.trim() }),
          ...(patch.url === undefined ? {} : { url: nextUrl }),
          ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          ...(patch.authHeaders === undefined
            ? {}
            : { authHeadersJson: { ...nextHeaders } }),
          ...(patch.config === undefined ? {} : { configJson: patch.config }),
          updatedAt: new Date(),
        })
        .where(eq(plugin_registry_source_table.sourceId, sourceId))
        .returning();

      if (!row) {
        throw new ApiError("REGISTRY_NOT_FOUND", {
          data: { identifier: sourceId },
        });
      }
      return rowToStored(row);
    },

    async delete(sourceId: string): Promise<boolean> {
      const preset = BUILTIN_BY_ID.get(sourceId);
      if (preset) {
        throw new ApiError("REGISTRY_PRESET_READONLY", {
          data: { namespace: preset.namespace },
        });
      }

      const deleted = await db
        .delete(plugin_registry_source_table)
        .where(eq(plugin_registry_source_table.sourceId, sourceId))
        .returning({ sourceId: plugin_registry_source_table.sourceId });
      if (deleted.length === 0) {
        throw new ApiError("REGISTRY_NOT_FOUND", {
          data: { identifier: sourceId },
        });
      }
      return true;
    },
  };
}

export type RegistrySourceRepository = ReturnType<
  typeof createRegistrySourceRepository
>;
