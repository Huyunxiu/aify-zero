import type {
  DiscoverPage,
  DiscoverQuery,
  RegistryItemRef,
  RegistrySourceRecord,
  RequestedPin,
} from "@workspace/shared/plugin";

import { ApiError } from "../../errors";
import { createAifyJsonAdapter } from "./aify-json-adapter";
import { createDirectSourceAdapter } from "./direct-source-adapter";
import { createMcpRegistryAdapter } from "./mcp-registry-adapter";
import {
  createDefaultGitRunner,
  createDefaultRuntimeProbe,
  createDefaultSkillsClient,
} from "./ports";
import type { RegistryIndexCache } from "./registry-index-cache";
import { toPublicRegistrySource } from "./registry-source.repository";
import type {
  CreateRegistrySourceInput,
  RegistrySourceRepository,
  StoredRegistrySource,
  UpdateRegistrySourceInput,
} from "./registry-source.repository";
import { createSkillSourceAdapter } from "./skill-source-adapter";
import type {
  GitRunnerPort,
  RegistryAdapter,
  RegistryAdapterContext,
  RegistryFetchFn,
  ResolvedRegistryItem,
  RuntimeProbePort,
  SkillsClientPort,
} from "./types";

export interface CreateRegistryServiceOptions {
  readonly repo: RegistrySourceRepository;
  readonly cache: RegistryIndexCache;
  readonly fetch?: RegistryFetchFn;
  readonly git?: GitRunnerPort;
  readonly runtimeProbe?: RuntimeProbePort;
  readonly skillsClient?: SkillsClientPort;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly secretLookup?: (key: string) => string | undefined;
}

function extractNamespaceFromRef(ref: RegistryItemRef): string | null {
  if (ref.namespace) {
    return ref.namespace;
  }
  if (ref.canonicalId?.startsWith("@")) {
    const slash = ref.canonicalId.indexOf("/");
    if (slash > 1) {
      return ref.canonicalId.slice(0, slash);
    }
  }
  return null;
}

/**
 * Unified Registry coordinator routing discovery and resolution across the four
 * built-in adapter classes while keeping `discover()` secret-transparent.
 */
export function createRegistryService(options: CreateRegistryServiceOptions) {
  const fetchFn = options.fetch ?? globalThis.fetch;
  const git = options.git ?? createDefaultGitRunner();
  const runtimeProbe = options.runtimeProbe ?? createDefaultRuntimeProbe();
  const skillsClient = options.skillsClient ?? createDefaultSkillsClient();
  const env = options.env ?? process.env;

  const createAdapterForSource = (
    source: StoredRegistrySource
  ): RegistryAdapter => {
    const ctx: RegistryAdapterContext = {
      source,
      cache: options.cache,
      fetch: fetchFn,
      git,
      runtimeProbe,
      skillsClient,
      env,
      ...(options.secretLookup === undefined
        ? {}
        : { secretLookup: options.secretLookup }),
    };

    switch (source.adapterKind) {
      case "aify-json": {
        return createAifyJsonAdapter(ctx);
      }
      case "mcp-registry": {
        return createMcpRegistryAdapter(ctx);
      }
      case "skill-source": {
        return createSkillSourceAdapter(ctx);
      }
      case "direct-source": {
        return createDirectSourceAdapter(ctx);
      }
      default: {
        const unreachable: never = source.adapterKind;
        throw new Error(`Unknown Registry adapterKind: ${String(unreachable)}`);
      }
    }
  };

  return {
    async listSources(): Promise<RegistrySourceRecord[]> {
      return await options.repo.listPublic();
    },

    async createSource(
      input: CreateRegistrySourceInput
    ): Promise<RegistrySourceRecord> {
      const created = await options.repo.create(input);
      return toPublicRegistrySource(created);
    },

    async updateSource(
      sourceId: string,
      patch: UpdateRegistrySourceInput
    ): Promise<RegistrySourceRecord> {
      const updated = await options.repo.update(sourceId, patch);
      return toPublicRegistrySource(updated);
    },

    async deleteSource(
      sourceId: string
    ): Promise<{ readonly sourceId: string; readonly deleted: boolean }> {
      await options.repo.delete(sourceId);
      return { sourceId, deleted: true };
    },

    async discover(
      params: {
        readonly sourceId?: string;
        readonly namespace?: string;
        readonly query?: DiscoverQuery;
      } = {}
    ): Promise<DiscoverPage[]> {
      const query = params.query ?? {};

      if (params.sourceId !== undefined || params.namespace !== undefined) {
        const source =
          params.sourceId !== undefined
            ? await options.repo.findStoredById(params.sourceId)
            : await options.repo.findStoredByNamespace(params.namespace!);
        if (!source) {
          throw new ApiError("REGISTRY_NOT_FOUND", {
            data: { identifier: params.sourceId ?? params.namespace ?? "" },
          });
        }
        if (!source.enabled) {
          const reason = `Registry "${source.namespace}" is disabled.`;
          throw new ApiError("REGISTRY_UNAVAILABLE", {
            message: reason,
            data: {
              namespace: source.namespace,
              reason,
            },
          });
        }
        const adapter = createAdapterForSource(source);
        return [await adapter.discover(query)];
      }

      const allSources = await options.repo.listStored();
      const sources = allSources.filter((s) => s.enabled);
      const pages: DiscoverPage[] = [];
      for (const source of sources) {
        const adapter = createAdapterForSource(source);
        pages.push(await adapter.discover(query));
      }
      return pages;
    },

    async resolve(
      itemRef: RegistryItemRef,
      pin?: RequestedPin,
      resolveOptions?: {
        readonly ephemeralRegistries?: ReadonlyMap<string, string>;
      }
    ): Promise<ResolvedRegistryItem> {
      // Ad-hoc direct local directory install (managed-copy).
      if (itemRef.directLocalPath !== undefined) {
        const synthetic: StoredRegistrySource = {
          sourceId: "direct:local",
          namespace: "local",
          displayName: "Direct Local Directory",
          adapterKind: "direct-source",
          url: itemRef.directLocalPath,
          enabled: true,
          builtinPreset: false,
          authHeaders: {},
          config: { directMode: "local" },
          createdAt: 0,
          updatedAt: 0,
        };
        const adapter = createAdapterForSource(synthetic);
        return await adapter.resolve(itemRef, pin);
      }

      // Ad-hoc direct Git repository URL install.
      if (itemRef.directUrl !== undefined) {
        const synthetic: StoredRegistrySource = {
          sourceId: "direct:git",
          namespace: "git",
          displayName: "Direct Git Repository",
          adapterKind: "direct-source",
          url: itemRef.directUrl,
          enabled: true,
          builtinPreset: false,
          authHeaders: {},
          config: { directMode: "git" },
          createdAt: 0,
          updatedAt: 0,
        };
        const adapter = createAdapterForSource(synthetic);
        return await adapter.resolve(itemRef, pin);
      }

      const namespace = extractNamespaceFromRef(itemRef);
      if (!namespace) {
        throw new ApiError("REGISTRY_NOT_FOUND", {
          data: { identifier: itemRef.canonicalId ?? "(missing namespace)" },
        });
      }

      const source = await options.repo.findStoredByNamespace(namespace);
      if (!source) {
        const ephemeralUrl =
          resolveOptions?.ephemeralRegistries?.get(namespace);
        if (ephemeralUrl !== undefined) {
          const synthetic: StoredRegistrySource = {
            sourceId: `project-ephemeral:${namespace}`,
            namespace,
            displayName: `Project Registry ${namespace}`,
            adapterKind: "aify-json",
            url: ephemeralUrl,
            enabled: true,
            builtinPreset: false,
            authHeaders: {},
            config: {},
            createdAt: 0,
            updatedAt: 0,
          };
          const adapter = createAdapterForSource(synthetic);
          return await adapter.resolve(itemRef, pin);
        }
        throw new ApiError("REGISTRY_NOT_FOUND", {
          data: { identifier: namespace },
        });
      }
      if (!source.enabled) {
        const reason = `Registry "${source.namespace}" is disabled. Enable it before installing items from it.`;
        throw new ApiError("REGISTRY_UNAVAILABLE", {
          message: reason,
          data: {
            namespace: source.namespace,
            reason,
          },
        });
      }

      const adapter = createAdapterForSource(source);
      return await adapter.resolve(itemRef, pin);
    },
  };
}

export type RegistryService = ReturnType<typeof createRegistryService>;
