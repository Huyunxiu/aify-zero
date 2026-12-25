import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  compareSemver,
  isFloatingVersionPin,
  isPackageRelativePath,
  isValidGitCommitSha,
  isValidSemver,
  isValidSemverRange,
  registryItemKindSchema,
  satisfiesSemverRange,
  selectMaxSatisfyingVersion,
  standaloneMcpDescriptorSchema,
} from "@workspace/shared/plugin";
import type {
  ConfigFieldSpec,
  DiscoverPage,
  DiscoverQuery,
  PluginMcpServerSpec,
  RegistryItemKind,
  RegistryItemRef,
  RegistryItemSummary,
  RequestedPin,
  ResolvedPin,
} from "@workspace/shared/plugin";
import { z } from "zod";

import { ApiError } from "../../errors";
import {
  AIFY_MANIFEST_FILENAME,
  STANDALONE_MCP_FILENAME,
} from "../manifest-loader";
import { resolveContainedPackagePath } from "../path-containment";
import {
  computeDirectoryIntegrity,
  verifyDirectoryIntegrity,
} from "./integrity";
import { fetchRegistryJson, tryOriginOf } from "./ports";
import { assertNoUrlCredentials } from "./registry-auth";
import type {
  RegistryAdapter,
  RegistryAdapterContext,
  ResolvedRegistryItem,
} from "./types";

const aifyReleaseSchema = z.object({
  version: z.string().min(1),
  integrity: z.string().min(1).optional(),
  registryDependencies: z.record(z.string(), z.string().min(1)).optional(),
  manifest: z.record(z.string(), z.unknown()).optional(),
  files: z.record(z.string(), z.string()).optional(),
  mcp: z
    .object({
      transport: z.record(z.string(), z.unknown()),
      config: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  git: z
    .object({
      url: z.string().min(1),
      commitSha: z.string().min(1),
      subpath: z.string().min(1).optional(),
    })
    .optional(),
});

const aifyItemEntrySchema = z.object({
  name: z.string().min(1),
  displayName: z.string().min(1).optional(),
  description: z.string().optional(),
  kind: registryItemKindSchema.default("plugin"),
  homepage: z.string().min(1).optional(),
  repository: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  latestVersion: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  integrity: z.string().min(1).optional(),
  registryDependencies: z.record(z.string(), z.string().min(1)).optional(),
  manifest: z.record(z.string(), z.unknown()).optional(),
  files: z.record(z.string(), z.string()).optional(),
  mcp: z
    .object({
      transport: z.record(z.string(), z.unknown()),
      config: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  git: z
    .object({
      url: z.string().min(1),
      commitSha: z.string().min(1),
      subpath: z.string().min(1).optional(),
    })
    .optional(),
  versions: z
    .record(z.string(), aifyReleaseSchema.omit({ version: true }))
    .optional(),
});

const aifyRegistryIndexSchema = z.object({
  namespace: z.string().optional(),
  itemUrlTemplate: z.string().min(1).optional(),
  items: z.array(aifyItemEntrySchema).default([]),
});

type AifyItemEntry = z.infer<typeof aifyItemEntrySchema>;
type AifyRelease = z.infer<typeof aifyReleaseSchema>;
type AifyRegistryIndex = z.infer<typeof aifyRegistryIndexSchema>;

function isLocalPathOrFileUrl(url: string): boolean {
  return (
    url.startsWith("file://") ||
    path.isAbsolute(url) ||
    url.startsWith("./") ||
    url.startsWith("../")
  );
}

function readLocalJson(url: string, namespace: string): unknown {
  const filePath = url.startsWith("file://") ? fileURLToPath(url) : url;
  if (!existsSync(filePath)) {
    throw new ApiError("REGISTRY_UNAVAILABLE", {
      data: { namespace, reason: `Local registry file not found: ${filePath}` },
    });
  }
  return JSON.parse(readFileSync(filePath, "utf-8")) as unknown;
}

function normalizeReleases(item: AifyItemEntry): Map<string, AifyRelease> {
  const map = new Map<string, AifyRelease>();
  if (item.versions) {
    for (const [ver, rel] of Object.entries(item.versions)) {
      map.set(ver, { version: ver, ...rel });
    }
  }
  if (item.version) {
    map.set(item.version, {
      version: item.version,
      ...(item.integrity === undefined ? {} : { integrity: item.integrity }),
      ...(item.registryDependencies === undefined
        ? {}
        : { registryDependencies: item.registryDependencies }),
      ...(item.manifest === undefined ? {} : { manifest: item.manifest }),
      ...(item.files === undefined ? {} : { files: item.files }),
      ...(item.mcp === undefined ? {} : { mcp: item.mcp }),
      ...(item.git === undefined ? {} : { git: item.git }),
    });
  }
  return map;
}

function pickLatestVersion(item: AifyItemEntry): string | undefined {
  if (item.latestVersion && isValidSemver(item.latestVersion)) {
    return item.latestVersion;
  }
  const versions = [...normalizeReleases(item).keys()].filter(isValidSemver);
  if (versions.length === 0) {
    return item.version;
  }
  versions.sort((a, b) => compareSemver(b, a));
  return versions[0];
}

function extractItemName(
  namespace: string,
  ref: RegistryItemRef
): string | null {
  if (ref.name && ref.name.trim() !== "") {
    return ref.name.trim();
  }
  if (ref.canonicalId) {
    const prefix = `${namespace}/`;
    if (ref.canonicalId.startsWith(prefix)) {
      return ref.canonicalId.slice(prefix.length);
    }
  }
  return null;
}

function writeInlineFiles(
  stagingDir: string,
  files: Readonly<Record<string, string>>
): void {
  mkdirSync(stagingDir, { recursive: true });
  for (const [relPath, content] of Object.entries(files)) {
    const normalized = relPath.startsWith("./") ? relPath : `./${relPath}`;
    if (!isPackageRelativePath(normalized)) {
      throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
        data: {
          path: relPath,
          reason: `Registry item file path "${relPath}" escapes the package root.`,
        },
      });
    }
    const target = resolveContainedPackagePath(stagingDir, normalized, {
      allowMissing: true,
    });
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, "utf-8");
  }
}

/**
 * Adapter Class 1: Aify `@namespace` Static JSON Store.
 *
 * Supports inline `registry.json` catalogs as well as URL templates such as
 * `https://acme.com/r/{name}.json`, isolating canonical IDs under `@namespace/<name>`.
 */
export function createAifyJsonAdapter(
  ctx: RegistryAdapterContext
): RegistryAdapter {
  const { source, cache } = ctx;

  const sourceOrigin = tryOriginOf(source.url);

  const fetchJson = async (url: string): Promise<unknown> => {
    if (isLocalPathOrFileUrl(url)) {
      return readLocalJson(url, source.namespace);
    }
    const response = await fetchRegistryJson({
      url,
      namespace: source.namespace,
      fetch: ctx.fetch,
      authHeaders: source.authHeaders,
      ...(sourceOrigin === null ? {} : { allowedAuthOrigin: sourceOrigin }),
      env: ctx.env,
      secretLookup: ctx.secretLookup,
    });
    if (response.status === 404) {
      throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
        data: { identifier: url },
      });
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ApiError("REGISTRY_UNAVAILABLE", {
        data: {
          namespace: source.namespace,
          reason: `Registry HTTP ${response.status} from ${url}`,
        },
      });
    }
    return response.data;
  };

  const loadIndex = async (
    query: Pick<DiscoverQuery, "offlineOnly" | "refreshCache"> = {}
  ): Promise<{
    readonly index: AifyRegistryIndex;
    readonly cachedAt: number;
    readonly stale: boolean;
  }> => {
    if (source.url.trim() === "") {
      return {
        index: { items: [] },
        cachedAt: Date.now(),
        stale: false,
      };
    }

    const result = await cache.getOrFetch<AifyRegistryIndex>({
      key: `aify-json:${source.sourceId}:${source.url}`,
      namespace: source.namespace,
      ttlMs: source.config.cacheTtlMs,
      offlineOnly: query.offlineOnly,
      refreshCache: query.refreshCache,
      fetcher: async () => {
        const raw = await fetchJson(source.url);
        const parsed = aifyRegistryIndexSchema.safeParse(raw);
        if (!parsed.success) {
          throw new ApiError("REGISTRY_UNAVAILABLE", {
            data: {
              namespace: source.namespace,
              reason: `Invalid Aify registry.json format: ${parsed.error.issues
                .map((i) => i.message)
                .join("; ")}`,
            },
          });
        }
        return parsed.data;
      },
    });
    return {
      index: result.data,
      cachedAt: result.cachedAt,
      stale: result.stale,
    };
  };

  const resolveDetailItem = async (
    index: AifyRegistryIndex,
    name: string
  ): Promise<AifyItemEntry> => {
    const listed = index.items.find((entry) => entry.name === name);
    const detailUrl =
      listed?.url ??
      (index.itemUrlTemplate
        ? index.itemUrlTemplate.replaceAll("{name}", encodeURIComponent(name))
        : undefined);

    if (
      listed &&
      (listed.kind === "theme" ||
        listed.kind === "template" ||
        listed.files !== undefined ||
        listed.manifest !== undefined ||
        listed.mcp !== undefined ||
        listed.git !== undefined ||
        listed.versions !== undefined)
    ) {
      return listed;
    }

    if (detailUrl) {
      let resolvedUrl: string;
      if (isLocalPathOrFileUrl(source.url)) {
        resolvedUrl =
          isLocalPathOrFileUrl(detailUrl) || detailUrl.startsWith("http")
            ? detailUrl
            : new URL(detailUrl, source.url).toString();
      } else {
        let parsedDetailUrl: URL;
        try {
          parsedDetailUrl = new URL(detailUrl, source.url);
        } catch {
          throw new ApiError("REGISTRY_UNAVAILABLE", {
            data: {
              namespace: source.namespace,
              reason: `Invalid Registry item URL "${detailUrl}" for a remote source.`,
            },
          });
        }
        if (
          parsedDetailUrl.protocol !== "http:" &&
          parsedDetailUrl.protocol !== "https:"
        ) {
          throw new ApiError("REGISTRY_UNAVAILABLE", {
            data: {
              namespace: source.namespace,
              reason: `Registry item URL "${detailUrl}" must use http(s) for a remote source.`,
            },
          });
        }
        resolvedUrl = parsedDetailUrl.toString();
      }
      const raw = await fetchJson(resolvedUrl);
      const parsed = aifyItemEntrySchema.safeParse(raw);
      if (!parsed.success) {
        throw new ApiError("REGISTRY_UNAVAILABLE", {
          data: {
            namespace: source.namespace,
            reason: `Invalid Aify Registry Item JSON for "${name}".`,
          },
        });
      }
      return parsed.data;
    }

    if (listed) {
      return listed;
    }

    throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
      data: { identifier: `${source.namespace}/${name}` },
    });
  };

  return {
    kind: "aify-json",

    async discover(query: DiscoverQuery): Promise<DiscoverPage> {
      const { index, cachedAt, stale } = await loadIndex(query);
      const needle = query.query?.trim().toLowerCase() ?? "";

      let summaries: RegistryItemSummary[] = index.items.map((item) => {
        const latestVersion = pickLatestVersion(item);
        return {
          canonicalId: `${source.namespace}/${item.name}`,
          namespace: source.namespace,
          name: item.name,
          ...(item.displayName === undefined
            ? {}
            : { displayName: item.displayName }),
          ...(item.description === undefined
            ? {}
            : { description: item.description }),
          kind: item.kind,
          ...(latestVersion === undefined ? {} : { latestVersion }),
          locator: item.url ?? source.url,
          ...(item.homepage === undefined ? {} : { homepage: item.homepage }),
          ...(item.repository === undefined
            ? {}
            : { repository: item.repository }),
        };
      });

      if (query.kind !== undefined) {
        summaries = summaries.filter((item) => item.kind === query.kind);
      }
      if (needle !== "") {
        summaries = summaries.filter(
          (item) =>
            item.name.toLowerCase().includes(needle) ||
            (item.displayName?.toLowerCase().includes(needle) ?? false) ||
            (item.description?.toLowerCase().includes(needle) ?? false)
        );
      }
      if (query.limit !== undefined) {
        summaries = summaries.slice(0, query.limit);
      }

      return {
        sourceNamespace: source.namespace,
        adapterKind: "aify-json",
        items: summaries,
        cachedAt,
        stale,
      };
    },

    async resolve(
      itemRef: RegistryItemRef,
      pin?: RequestedPin
    ): Promise<ResolvedRegistryItem> {
      const name = extractItemName(source.namespace, itemRef);
      if (!name) {
        throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
          data: { identifier: itemRef.canonicalId ?? "(missing)" },
        });
      }
      const canonicalId = `${source.namespace}/${name}`;

      if (pin?.version !== undefined && isFloatingVersionPin(pin.version)) {
        throw new ApiError("PLUGIN_PIN_INVALID", {
          data: {
            canonicalId,
            reason: `Floating version pin "${pin.version}" is prohibited.`,
          },
        });
      }

      const { index } = await loadIndex();
      const detail = await resolveDetailItem(index, name);

      if (detail.kind === "theme" || detail.kind === "template") {
        throw new ApiError("PLUGIN_NO_PHASE1_CAPABILITIES", {
          data: {
            path: canonicalId,
            reason: `Registry Item kind "${detail.kind}" is reserved for Phase 2 and cannot be installed in Phase 1.`,
          },
        });
      }

      const releases = normalizeReleases(detail);
      const availableVersions = [...releases.keys()].filter(isValidSemver);

      let chosenVersion: string | null = null;
      if (pin?.version !== undefined) {
        if (!isValidSemver(pin.version)) {
          throw new ApiError("PLUGIN_PIN_INVALID", {
            data: {
              canonicalId,
              reason: `Requested version "${pin.version}" is not valid SemVer.`,
            },
          });
        }
        chosenVersion = releases.has(pin.version) ? pin.version : null;
      } else if (pin?.range !== undefined) {
        if (!isValidSemverRange(pin.range)) {
          throw new ApiError("PLUGIN_PIN_INVALID", {
            data: {
              canonicalId,
              reason: `Requested range "${pin.range}" is not a valid SemVer range.`,
            },
          });
        }
        chosenVersion = selectMaxSatisfyingVersion(availableVersions, [
          pin.range,
        ]);
      } else {
        chosenVersion = pickLatestVersion(detail) ?? null;
      }

      if (
        chosenVersion === null ||
        !releases.has(chosenVersion) ||
        (pin?.range !== undefined &&
          !satisfiesSemverRange(chosenVersion, pin.range))
      ) {
        throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
          data: {
            identifier: `${canonicalId}@${pin?.version ?? pin?.range ?? "latest"}`,
          },
        });
      }

      const release = releases.get(chosenVersion)!;
      if (release.git) {
        assertNoUrlCredentials(release.git.url);
      }
      const fileManifestDeps = (() => {
        const rawManifestFile =
          release.files?.[AIFY_MANIFEST_FILENAME] ??
          release.files?.[`./${AIFY_MANIFEST_FILENAME}`];
        if (!rawManifestFile) {
          return {};
        }
        try {
          const parsed = JSON.parse(rawManifestFile) as {
            registryDependencies?: Record<string, string>;
          };
          return parsed.registryDependencies &&
            typeof parsed.registryDependencies === "object"
            ? parsed.registryDependencies
            : {};
        } catch {
          return {};
        }
      })();
      const manifestDeps =
        release.manifest &&
        typeof release.manifest.registryDependencies === "object" &&
        release.manifest.registryDependencies !== null
          ? (release.manifest.registryDependencies as Record<string, string>)
          : {};
      const registryDependencies: Record<string, string> = {
        ...fileManifestDeps,
        ...manifestDeps,
        ...release.registryDependencies,
      };

      const itemKind: Exclude<RegistryItemKind, "theme" | "template"> =
        detail.kind;
      const initialPin: ResolvedPin = {
        version: release.version,
        ...(release.git?.commitSha ? { commitSha: release.git.commitSha } : {}),
        ...(release.integrity ? { integrity: release.integrity } : {}),
      };

      const format =
        itemKind === "plugin" ? "aify-native" : ("standalone" as const);

      return {
        canonicalId,
        name: detail.name,
        ...(detail.displayName === undefined
          ? {}
          : { displayName: detail.displayName }),
        ...(detail.description === undefined
          ? {}
          : { description: detail.description }),
        kind: itemKind,
        format,
        source: {
          kind: "registry",
          locator: detail.url ?? source.url,
          registryNamespace: source.namespace,
        },
        pin: initialPin,
        registryDependencies,
        availableVersions,
        async materialize(stagingDir: string) {
          mkdirSync(stagingDir, { recursive: true });

          if (release.git) {
            if (!isValidGitCommitSha(release.git.commitSha)) {
              throw new ApiError("PLUGIN_PIN_INVALID", {
                data: {
                  canonicalId,
                  reason: `Release Git commitSha "${release.git.commitSha}" must be a 40-char lowercase SHA.`,
                },
              });
            }
            if (release.git.subpath) {
              const tempClone = mkdtempSync(
                path.join(tmpdir(), "aify-json-git-")
              );
              try {
                await ctx.git.cloneAtCommit(
                  release.git.url,
                  release.git.commitSha,
                  tempClone
                );
                const subRef = release.git.subpath.startsWith("./")
                  ? release.git.subpath
                  : `./${release.git.subpath}`;
                const subReal = resolveContainedPackagePath(tempClone, subRef);
                cpSync(subReal, stagingDir, { recursive: true });
              } finally {
                rmSync(tempClone, { recursive: true, force: true });
              }
            } else {
              await ctx.git.cloneAtCommit(
                release.git.url,
                release.git.commitSha,
                stagingDir
              );
            }
          } else if (itemKind === "mcp-server" && release.mcp) {
            const descriptor = standaloneMcpDescriptorSchema.parse({
              schemaVersion: 1,
              canonicalId,
              name: detail.name,
              version: release.version,
              ...(detail.description === undefined
                ? {}
                : { description: detail.description }),
              distributionId: "registry",
              distributionType: "remote",
              transport: release.mcp.transport as PluginMcpServerSpec,
              ...(release.mcp.config === undefined
                ? {}
                : {
                    config: release.mcp.config as Record<
                      string,
                      ConfigFieldSpec
                    >,
                  }),
            });
            writeFileSync(
              path.join(stagingDir, STANDALONE_MCP_FILENAME),
              JSON.stringify(descriptor, null, 2),
              "utf-8"
            );
          } else {
            if (release.files) {
              writeInlineFiles(stagingDir, release.files);
            }
            if (release.manifest) {
              writeFileSync(
                path.join(stagingDir, AIFY_MANIFEST_FILENAME),
                JSON.stringify(release.manifest, null, 2),
                "utf-8"
              );
            }
          }

          const computed = computeDirectoryIntegrity(stagingDir);
          if (release.integrity) {
            verifyDirectoryIntegrity(
              canonicalId,
              stagingDir,
              release.integrity
            );
          }

          return {
            integrity: computed,
            pin: {
              ...initialPin,
              integrity: computed,
            },
          };
        },
      };
    },
  };
}
