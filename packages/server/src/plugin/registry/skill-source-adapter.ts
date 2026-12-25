import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  isFloatingVersionPin,
  isPackageRelativePath,
  isValidGitCommitSha,
  isValidSemver,
} from "@workspace/shared/plugin";
import type {
  DiscoverPage,
  DiscoverQuery,
  RegistryItemRef,
  RegistryItemSummary,
  RequestedPin,
  ResolvedPin,
} from "@workspace/shared/plugin";
import { z } from "zod";

import { ApiError } from "../../errors";
import { resolveContainedPackagePath } from "../path-containment";
import {
  computeDirectoryIntegrity,
  verifyDirectoryIntegrity,
} from "./integrity";
import { fetchRegistryBuffer, fetchRegistryJson, tryOriginOf } from "./ports";
import type {
  RegistryAdapter,
  RegistryAdapterContext,
  ResolvedRegistryItem,
} from "./types";

const WELL_KNOWN_PATHS = [
  "/.well-known/agent-skills/index.json",
  "/.well-known/skills/index.json",
] as const;

const wellKnownSkillEntrySchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  version: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  files: z.array(z.string().min(1)).optional(),
  digest: z.string().min(1).optional(),
  sha256: z.string().min(1).optional(),
});

const wellKnownIndexSchema = z.object({
  skills: z.array(wellKnownSkillEntrySchema),
});

type WellKnownSkillEntry = z.infer<typeof wellKnownSkillEntrySchema>;

interface CachedWellKnownIndex {
  readonly indexUrl: string;
  readonly skills: readonly WellKnownSkillEntry[];
}

interface CachedGitHubSkills {
  readonly commitSha: string;
  readonly skills: readonly {
    readonly name: string;
    readonly description: string;
    readonly path?: string;
  }[];
}

function normalizeGitHubRepo(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  const httpsMatch =
    /^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/i.exec(trimmed);
  if (httpsMatch?.[1]) {
    return httpsMatch[1];
  }
  return trimmed.replace(/\.git$/, "");
}

function parseSkillsShLocator(
  sourceStr: string,
  fallbackName?: string
): { readonly repo: string; readonly skillName: string } | null {
  const trimmed = sourceStr.trim();
  const atIndex = trimmed.indexOf("@");
  if (atIndex > 0) {
    const repo = normalizeGitHubRepo(trimmed.slice(0, atIndex));
    const skillName = trimmed.slice(atIndex + 1).trim();
    if (repo.includes("/") && skillName.length > 0) {
      return { repo, skillName };
    }
  }
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length >= 3) {
    return {
      repo: `${parts[0]}/${parts[1]}`,
      skillName: parts.slice(2).join("/"),
    };
  }
  if (parts.length === 2 && fallbackName) {
    return { repo: `${parts[0]}/${parts[1]}`, skillName: fallbackName };
  }
  return null;
}

function copyDirectoryVerified(sourceDir: string, targetDir: string): void {
  mkdirSync(targetDir, { recursive: true });
  const sourceReal = realpathSync(sourceDir);

  const walk = (current: string, relPrefix: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
          data: {
            path: path.join(relPrefix, entry.name),
            reason:
              "Symlinks are not permitted inside staged standalone Skills.",
          },
        });
      }
      const destPath = path.join(targetDir, relPrefix, entry.name);
      if (stat.isDirectory()) {
        mkdirSync(destPath, { recursive: true });
        walk(fullPath, path.join(relPrefix, entry.name));
      } else if (stat.isFile()) {
        cpSync(fullPath, destPath);
      }
    }
  };

  walk(sourceReal, "");
}

function detectSkillMode(
  ctx: RegistryAdapterContext
): "well-known" | "github" | "skills-sh" {
  const configured = ctx.source.config.skillMode;
  if (configured !== undefined) {
    return configured;
  }
  const url = ctx.source.url.trim().toLowerCase();
  if (url === "https://skills.sh" || url.startsWith("https://skills.sh/")) {
    return "skills-sh";
  }
  if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(ctx.source.url.trim())) {
    return "github";
  }
  if (url.startsWith("https://github.com/")) {
    return "github";
  }
  return "well-known";
}

/**
 * Resolve one well-known Skill file path and require the URL to stay inside the
 * Skill's own directory. An absolute path, a scheme, a protocol-relative target,
 * or an encoded traversal can otherwise fetch outside the Skill root.
 */
function resolveWellKnownSkillFileUrl(skillBaseUrl: URL, rel: string): URL {
  const normalized = rel.startsWith("./") ? rel : `./${rel}`;
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(rel);
  if (
    rel.startsWith("/") ||
    rel.includes("\\") ||
    rel.includes("\0") ||
    hasScheme ||
    !isPackageRelativePath(normalized)
  ) {
    throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
      data: {
        path: rel,
        reason: `Well-known Skill file path "${rel}" escapes the skill root.`,
      },
    });
  }

  const fileUrl = new URL(normalized, skillBaseUrl);
  let basePath: string;
  let filePath: string;
  try {
    basePath = path.posix.normalize(decodeURIComponent(skillBaseUrl.pathname));
    filePath = path.posix.normalize(decodeURIComponent(fileUrl.pathname));
  } catch {
    throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
      data: {
        path: rel,
        reason: `Well-known Skill file path "${rel}" cannot be decoded inside the skill root.`,
      },
    });
  }
  const basePrefix = basePath.endsWith("/") ? basePath : `${basePath}/`;
  if (
    fileUrl.origin !== skillBaseUrl.origin ||
    !filePath.startsWith(basePrefix)
  ) {
    throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
      data: {
        path: rel,
        reason: `Well-known Skill file path "${rel}" escapes the skill root.`,
      },
    });
  }
  return fileUrl;
}

/**
 * Adapter Class 3: Standard Skill Sources.
 *
 * - `skills.sh` and GitHub `owner/repo` delegate discovery and extraction to the
 *   official `skills` library with pre-resolved 40-char Git `commitSha` locking,
 *   telemetry disabled, and symlink rejection.
 * - `/.well-known/agent-skills/index.json` (fallback `/.well-known/skills/index.json`)
 *   runs through the unified authenticated HTTP client and offline index cache.
 */
export function createSkillSourceAdapter(
  ctx: RegistryAdapterContext
): RegistryAdapter {
  const { source, cache } = ctx;
  const mode = detectSkillMode(ctx);

  const sourceOrigin = tryOriginOf(source.url);

  const loadWellKnownIndex = async (
    query: Pick<DiscoverQuery, "offlineOnly" | "refreshCache"> = {}
  ): Promise<{
    readonly data: CachedWellKnownIndex;
    readonly cachedAt: number;
    readonly stale: boolean;
  }> => {
    const baseUrl = source.url.replace(/\/+$/, "");
    const candidateUrls = baseUrl.endsWith(".json")
      ? [baseUrl]
      : WELL_KNOWN_PATHS.map((suffix) => `${baseUrl}${suffix}`);

    return await cache.getOrFetch<CachedWellKnownIndex>({
      key: `well-known:${source.sourceId}:${baseUrl}`,
      namespace: source.namespace,
      ttlMs: source.config.cacheTtlMs,
      offlineOnly: query.offlineOnly,
      refreshCache: query.refreshCache,
      fetcher: async () => {
        let lastStatus = 404;
        for (const indexUrl of candidateUrls) {
          const response = await fetchRegistryJson({
            url: indexUrl,
            namespace: source.namespace,
            fetch: ctx.fetch,
            authHeaders: source.authHeaders,
            ...(sourceOrigin === null
              ? {}
              : { allowedAuthOrigin: sourceOrigin }),
            env: ctx.env,
            secretLookup: ctx.secretLookup,
          });
          lastStatus = response.status;
          if (response.status === 404) {
            continue;
          }
          if (response.status < 200 || response.status >= 300) {
            throw new ApiError("REGISTRY_UNAVAILABLE", {
              data: {
                namespace: source.namespace,
                reason: `Well-known Skill index returned HTTP ${response.status} from ${indexUrl}.`,
              },
            });
          }
          const parsed = wellKnownIndexSchema.safeParse(response.data);
          if (!parsed.success) {
            throw new ApiError("REGISTRY_UNAVAILABLE", {
              data: {
                namespace: source.namespace,
                reason: `Invalid well-known Skill index JSON at ${indexUrl}.`,
              },
            });
          }
          return { indexUrl, skills: parsed.data.skills };
        }

        throw new ApiError("REGISTRY_UNAVAILABLE", {
          data: {
            namespace: source.namespace,
            reason: `No well-known Skill index found at ${baseUrl} (HTTP ${lastStatus}).`,
          },
        });
      },
    });
  };

  const resolveViaSkillsLib = async (params: {
    readonly canonicalId: string;
    readonly repo: string;
    readonly skillName: string;
    readonly description?: string;
    readonly requestedPin?: RequestedPin;
  }): Promise<ResolvedRegistryItem> => {
    if (
      params.requestedPin?.version !== undefined &&
      isFloatingVersionPin(params.requestedPin.version)
    ) {
      throw new ApiError("PLUGIN_PIN_INVALID", {
        data: {
          canonicalId: params.canonicalId,
          reason: `Floating version pin "${params.requestedPin.version}" is rejected at lock time.`,
        },
      });
    }

    if (
      params.requestedPin?.commitSha !== undefined &&
      !isValidGitCommitSha(params.requestedPin.commitSha)
    ) {
      throw new ApiError("PLUGIN_PIN_INVALID", {
        data: {
          canonicalId: params.canonicalId,
          reason: `Git commitSha "${params.requestedPin.commitSha}" must be a 40-char lowercase SHA.`,
        },
      });
    }

    const repoUrl = `https://github.com/${params.repo}.git`;
    const commitSha =
      params.requestedPin?.commitSha ??
      (await ctx.git.resolveRef(
        repoUrl,
        params.requestedPin?.ref ?? source.config.branch
      ));

    if (!isValidGitCommitSha(commitSha)) {
      throw new ApiError("PLUGIN_PIN_INVALID", {
        data: {
          canonicalId: params.canonicalId,
          reason: `Could not lock a 40-char commitSha for ${params.repo}.`,
        },
      });
    }

    return {
      canonicalId: params.canonicalId,
      name: params.skillName,
      ...(params.description ? { description: params.description } : {}),
      kind: "skill",
      format: "standalone",
      source: {
        kind: "registry",
        locator: `${params.repo}@${params.skillName}`,
        registryNamespace: source.namespace,
      },
      pin: {
        commitSha,
      },
      registryDependencies: {},
      async materialize(stagingDir: string) {
        const tempWork = mkdtempSync(path.join(tmpdir(), "aify-skills-lib-"));
        let resolved: Awaited<
          ReturnType<typeof ctx.skillsClient.resolveSource>
        > | null = null;
        try {
          resolved = await ctx.skillsClient.resolveSource(params.repo, {
            ref: commitSha,
            cwd: tempWork,
          });
          const result = await ctx.skillsClient.installSkills(resolved, {
            cwd: tempWork,
            skills: [params.skillName],
            agents: ["universal"],
            mode: "copy",
            lockfile: false,
            telemetry: false,
            audit: false,
            duplicates: "error",
            symlinks: "reject",
          });
          if (result.failed.length > 0 || result.installed.length === 0) {
            const firstError =
              result.failed[0]?.message ??
              `Skill "${params.skillName}" was not found in ${params.repo}.`;
            throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
              data: { identifier: `${params.repo}@${params.skillName}` },
              message: firstError,
            });
          }

          const installedPath = result.installed[0]!.path;
          if (!existsSync(installedPath)) {
            throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
              data: { identifier: `${params.repo}@${params.skillName}` },
            });
          }

          copyDirectoryVerified(installedPath, stagingDir);
          const integrity = computeDirectoryIntegrity(stagingDir);
          const finalCommit =
            resolved.source.commit &&
            isValidGitCommitSha(resolved.source.commit)
              ? resolved.source.commit
              : commitSha;
          const finalPin: ResolvedPin = {
            commitSha: finalCommit,
            integrity,
          };
          return { integrity, pin: finalPin };
        } finally {
          if (resolved !== null) {
            await resolved.dispose();
          }
          rmSync(tempWork, { recursive: true, force: true });
        }
      },
    };
  };

  return {
    kind: "skill-source",

    async discover(query: DiscoverQuery): Promise<DiscoverPage> {
      if (query.kind !== undefined && query.kind !== "skill") {
        return {
          sourceNamespace: source.namespace,
          adapterKind: "skill-source",
          items: [],
          cachedAt: Date.now(),
          stale: false,
        };
      }

      if (mode === "skills-sh") {
        const searchTerm = query.query?.trim() || "skills";
        const limit = query.limit ?? 20;
        const cached = await cache.getOrFetch<readonly RegistryItemSummary[]>({
          key: `skills-sh:${source.sourceId}:${searchTerm}:${limit}`,
          namespace: source.namespace,
          ttlMs: source.config.cacheTtlMs,
          offlineOnly: query.offlineOnly,
          refreshCache: query.refreshCache,
          fetcher: async () => {
            const res = await ctx.skillsClient.searchSkills(searchTerm, {
              limit,
            });
            const items: RegistryItemSummary[] = [];
            for (const hit of res.skills) {
              const parsed = parseSkillsShLocator(hit.source, hit.name);
              if (!parsed) {
                continue;
              }
              items.push({
                canonicalId: `${source.namespace}/${parsed.repo}/${parsed.skillName}`,
                namespace: source.namespace,
                name: parsed.skillName,
                kind: "skill",
                locator: `${parsed.repo}@${parsed.skillName}`,
                ...(hit.installs === undefined
                  ? {}
                  : { installs: hit.installs }),
                ...(hit.url === undefined ? {} : { homepage: hit.url }),
                repository: `https://github.com/${parsed.repo}`,
              });
            }
            return items;
          },
        });

        return {
          sourceNamespace: source.namespace,
          adapterKind: "skill-source",
          items: [...cached.data],
          cachedAt: cached.cachedAt,
          stale: cached.stale,
        };
      }

      if (mode === "github") {
        const repo = normalizeGitHubRepo(source.url);
        const cached = await cache.getOrFetch<CachedGitHubSkills>({
          key: `github-skills:${source.sourceId}:${repo}:${source.config.branch ?? "HEAD"}`,
          namespace: source.namespace,
          ttlMs: source.config.cacheTtlMs,
          offlineOnly: query.offlineOnly,
          refreshCache: query.refreshCache,
          fetcher: async () => {
            const commitSha = await ctx.git.resolveRef(
              `https://github.com/${repo}.git`,
              source.config.branch
            );
            const resolved = await ctx.skillsClient.resolveSource(repo, {
              ref: commitSha,
            });
            try {
              return {
                commitSha,
                skills: resolved.skills.map((s) => ({
                  name: s.name,
                  description: s.description,
                  ...(s.path === undefined ? {} : { path: s.path }),
                })),
              };
            } finally {
              await resolved.dispose();
            }
          },
        });

        const needle = query.query?.trim().toLowerCase() ?? "";
        let items: RegistryItemSummary[] = cached.data.skills.map((skill) => ({
          canonicalId: `${source.namespace}/${skill.name}`,
          namespace: source.namespace,
          name: skill.name,
          description: skill.description,
          kind: "skill",
          locator: `${repo}@${skill.name}`,
          repository: `https://github.com/${repo}`,
        }));

        if (needle !== "") {
          items = items.filter(
            (item) =>
              item.name.toLowerCase().includes(needle) ||
              (item.description?.toLowerCase().includes(needle) ?? false)
          );
        }
        if (query.limit !== undefined) {
          items = items.slice(0, query.limit);
        }

        return {
          sourceNamespace: source.namespace,
          adapterKind: "skill-source",
          items,
          cachedAt: cached.cachedAt,
          stale: cached.stale,
        };
      }

      // mode === "well-known"
      const cached = await loadWellKnownIndex(query);
      const needle = query.query?.trim().toLowerCase() ?? "";
      let items: RegistryItemSummary[] = cached.data.skills.map((entry) => ({
        canonicalId: `${source.namespace}/${entry.name}`,
        namespace: source.namespace,
        name: entry.name,
        ...(entry.description === undefined
          ? {}
          : { description: entry.description }),
        kind: "skill",
        ...(entry.version === undefined
          ? {}
          : { latestVersion: entry.version }),
        locator: entry.url ?? cached.data.indexUrl,
      }));

      if (needle !== "") {
        items = items.filter(
          (item) =>
            item.name.toLowerCase().includes(needle) ||
            (item.description?.toLowerCase().includes(needle) ?? false)
        );
      }
      if (query.limit !== undefined) {
        items = items.slice(0, query.limit);
      }

      return {
        sourceNamespace: source.namespace,
        adapterKind: "skill-source",
        items,
        cachedAt: cached.cachedAt,
        stale: cached.stale,
      };
    },

    async resolve(
      itemRef: RegistryItemRef,
      pin?: RequestedPin
    ): Promise<ResolvedRegistryItem> {
      if (mode === "skills-sh") {
        const rawSource =
          itemRef.locator ??
          (itemRef.canonicalId?.startsWith(`${source.namespace}/`)
            ? itemRef.canonicalId.slice(source.namespace.length + 1)
            : undefined) ??
          "";
        const parsed = parseSkillsShLocator(rawSource, itemRef.name);
        if (!parsed) {
          throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
            data: { identifier: itemRef.canonicalId ?? rawSource },
          });
        }
        return await resolveViaSkillsLib({
          canonicalId: `${source.namespace}/${parsed.repo}/${parsed.skillName}`,
          repo: parsed.repo,
          skillName: parsed.skillName,
          requestedPin: pin,
        });
      }

      if (mode === "github") {
        const repo = normalizeGitHubRepo(source.url);
        const skillName =
          itemRef.name?.trim() ||
          (itemRef.canonicalId?.startsWith(`${source.namespace}/`)
            ? itemRef.canonicalId.slice(source.namespace.length + 1)
            : "");
        if (!skillName) {
          throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
            data: { identifier: itemRef.canonicalId ?? repo },
          });
        }
        return await resolveViaSkillsLib({
          canonicalId: `${source.namespace}/${skillName}`,
          repo,
          skillName,
          requestedPin: pin,
        });
      }

      // mode === "well-known"
      const skillName =
        itemRef.name?.trim() ||
        (itemRef.canonicalId?.startsWith(`${source.namespace}/`)
          ? itemRef.canonicalId.slice(source.namespace.length + 1)
          : "");
      if (!skillName) {
        throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
          data: { identifier: itemRef.canonicalId ?? source.url },
        });
      }
      const canonicalId = `${source.namespace}/${skillName}`;
      if (pin?.version !== undefined && isFloatingVersionPin(pin.version)) {
        throw new ApiError("PLUGIN_PIN_INVALID", {
          data: {
            canonicalId,
            reason: `Floating version pin "${pin.version}" is rejected at lock time.`,
          },
        });
      }

      const { data } = await loadWellKnownIndex();
      const entry = data.skills.find((s) => s.name === skillName);
      if (!entry) {
        throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
          data: { identifier: canonicalId },
        });
      }

      const resolvedVersion =
        entry.version && isValidSemver(entry.version) ? entry.version : "0.0.0";
      if (pin?.version !== undefined && pin.version !== resolvedVersion) {
        throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
          data: { identifier: `${canonicalId}@${pin.version}` },
        });
      }

      const indexBase = new URL(data.indexUrl);
      const skillBaseUrl = entry.url
        ? new URL(
            entry.url.endsWith("/") ? entry.url : `${entry.url}/`,
            indexBase
          )
        : new URL(`${encodeURIComponent(entry.name)}/`, indexBase);
      const filesToFetch =
        entry.files && entry.files.length > 0 ? entry.files : ["SKILL.md"];
      const expectedDigest = entry.digest ?? entry.sha256;

      return {
        canonicalId,
        name: entry.name,
        ...(entry.description ? { description: entry.description } : {}),
        kind: "skill",
        format: "standalone",
        source: {
          kind: "registry",
          locator: skillBaseUrl.toString(),
          registryNamespace: source.namespace,
        },
        pin: {
          version: resolvedVersion,
          ...(expectedDigest ? { integrity: expectedDigest } : {}),
        },
        registryDependencies: {},
        async materialize(stagingDir: string) {
          mkdirSync(stagingDir, { recursive: true });
          for (const rel of filesToFetch) {
            const normalized = rel.startsWith("./") ? rel : `./${rel}`;
            const fileUrl = resolveWellKnownSkillFileUrl(skillBaseUrl, rel);
            const response = await fetchRegistryBuffer({
              url: fileUrl.toString(),
              namespace: source.namespace,
              fetch: ctx.fetch,
              authHeaders: source.authHeaders,
              allowedAuthOrigin: indexBase.origin,
              env: ctx.env,
              secretLookup: ctx.secretLookup,
            });
            if (response.status < 200 || response.status >= 300) {
              throw new ApiError("REGISTRY_UNAVAILABLE", {
                data: {
                  namespace: source.namespace,
                  reason: `Failed fetching Skill file "${rel}" (HTTP ${response.status}).`,
                },
              });
            }
            const dest = resolveContainedPackagePath(stagingDir, normalized, {
              allowMissing: true,
            });
            mkdirSync(path.dirname(dest), { recursive: true });
            writeFileSync(dest, response.bytes);
          }

          const integrity = computeDirectoryIntegrity(stagingDir);
          if (expectedDigest) {
            verifyDirectoryIntegrity(canonicalId, stagingDir, expectedDigest);
          }
          return {
            integrity,
            pin: {
              version: resolvedVersion,
              integrity,
            },
          };
        },
      };
    },
  };
}
