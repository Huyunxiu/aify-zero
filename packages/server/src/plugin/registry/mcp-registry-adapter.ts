import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  isFloatingVersionPin,
  isValidSemver,
  isValidSemverRange,
  selectMaxSatisfyingVersion,
  standaloneMcpDescriptorSchema,
} from "@workspace/shared/plugin";
import type {
  ConfigFieldSpec,
  DiscoverPage,
  DiscoverQuery,
  McpDistributionOption,
  McpDistributionType,
  PluginMcpServerSpec,
  RegistryItemLifecycle,
  RegistryItemRef,
  RegistryItemSummary,
  RequestedPin,
} from "@workspace/shared/plugin";

import { ApiError } from "../../errors";
import { STANDALONE_MCP_FILENAME } from "../manifest-loader";
import { PLUGIN_ROOT_TOKEN } from "../path-containment";
import { computeDirectoryIntegrity, verifyBufferIntegrity } from "./integrity";
import { fetchRegistryBuffer, fetchRegistryJson, tryOriginOf } from "./ports";
import type {
  RegistryAdapter,
  RegistryAdapterContext,
  ResolvedRegistryItem,
  RuntimeProbePort,
} from "./types";

const OFFICIAL_META_KEY = "io.modelcontextprotocol.registry/official";

interface RawInputSpec {
  readonly name?: string;
  readonly description?: string;
  readonly isRequired?: boolean;
  readonly isSecret?: boolean;
  readonly default?: string;
  readonly format?: string;
  readonly choices?: readonly string[];
  readonly value?: string;
  readonly type?: string;
  readonly variables?: Readonly<Record<string, RawInputSpec>>;
}

interface RawRemoteSpec {
  readonly type?: string;
  readonly url?: string;
  readonly headers?: readonly RawInputSpec[];
}

interface RawPackageSpec {
  readonly registryType?: string;
  readonly registry_type?: string;
  readonly identifier?: string;
  readonly version?: string;
  readonly runtimeHint?: string;
  readonly runtime_hint?: string;
  readonly fileSha256?: string;
  readonly file_sha256?: string;
  readonly transport?: { readonly type?: string; readonly url?: string };
  readonly environmentVariables?: readonly RawInputSpec[];
  readonly environment_variables?: readonly RawInputSpec[];
  readonly packageArguments?: readonly RawInputSpec[];
  readonly package_arguments?: readonly RawInputSpec[];
  readonly runtimeArguments?: readonly RawInputSpec[];
  readonly runtime_arguments?: readonly RawInputSpec[];
}

interface RawServerJson {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly version: string;
  readonly websiteUrl?: string;
  readonly repository?: { readonly url?: string };
  readonly remotes?: readonly RawRemoteSpec[];
  readonly packages?: readonly RawPackageSpec[];
}

interface RawServerEnvelope {
  readonly server: RawServerJson;
  readonly _meta?: Readonly<
    Record<
      string,
      {
        readonly status?: string;
        readonly isLatest?: boolean;
      }
    >
  >;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEnvelope(raw: unknown): RawServerEnvelope | null {
  if (!isRecord(raw)) {
    return null;
  }
  const serverRaw = isRecord(raw.server) ? raw.server : raw;
  if (
    typeof serverRaw.name !== "string" ||
    typeof serverRaw.version !== "string"
  ) {
    return null;
  }
  const meta = isRecord(raw._meta)
    ? (raw._meta as RawServerEnvelope["_meta"])
    : undefined;
  return {
    server: serverRaw as unknown as RawServerJson,
    ...(meta === undefined ? {} : { _meta: meta }),
  };
}

function extractLifecycleStatus(
  envelope: RawServerEnvelope
): RegistryItemLifecycle {
  const status = envelope._meta?.[OFFICIAL_META_KEY]?.status;
  if (status === "deprecated" || status === "deleted") {
    return status;
  }
  return "active";
}

function normalizeConfigKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_.-]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
}

function isOAuthInput(spec: RawInputSpec): boolean {
  const name = (spec.name ?? "").toLowerCase();
  const desc = (spec.description ?? "").toLowerCase();
  return name.includes("oauth") || desc.includes("oauth");
}

function coerceMcpDefault(
  type: ConfigFieldSpec["type"],
  raw: string | undefined,
  choices: readonly string[] | undefined,
  isSecret: boolean | undefined
): ConfigFieldSpec["default"] {
  if (raw === undefined || isSecret === true) {
    return undefined;
  }
  if (type === "number") {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  if (type === "boolean") {
    if (raw === "true") {
      return true;
    }
    if (raw === "false") {
      return false;
    }
    return undefined;
  }
  if (type === "enum") {
    return choices?.includes(raw) ? raw : undefined;
  }
  return raw;
}

function toConfigFieldSpec(label: string, spec: RawInputSpec): ConfigFieldSpec {
  const hasChoices = Array.isArray(spec.choices) && spec.choices.length > 0;
  const type: ConfigFieldSpec["type"] = hasChoices
    ? "enum"
    : spec.format === "number"
      ? "number"
      : spec.format === "boolean"
        ? "boolean"
        : "string";
  const coercedDefault = coerceMcpDefault(
    type,
    spec.default,
    spec.choices,
    spec.isSecret
  );

  return {
    type,
    ...(hasChoices ? { values: [...spec.choices] } : {}),
    title: label,
    ...(spec.description === undefined
      ? {}
      : { description: spec.description }),
    ...(spec.isRequired ? { required: true } : {}),
    ...(spec.isSecret ? { secret: true } : {}),
    ...(coercedDefault === undefined ? {} : { default: coercedDefault }),
    ...(spec.format === "filepath" ? { format: "path" } : {}),
  };
}

/**
 * Normalize non-OAuth Official MCP Registry `KeyValueInput` / `InputSpec`
 * (including `InputWithVariables` templates) into Aify Zero's flat `ConfigFieldSpec` schema (§5.1).
 */
export function normalizeMcpInputsToConfigSchema(
  inputs: readonly RawInputSpec[]
): {
  readonly config: Record<string, ConfigFieldSpec>;
  readonly placeholders: Record<string, string>;
} {
  const config: Record<string, ConfigFieldSpec> = {};
  const placeholders: Record<string, string> = {};

  for (const input of inputs) {
    if (isOAuthInput(input)) {
      continue;
    }

    if (input.value !== undefined && input.variables) {
      let templated = input.value;
      for (const [varName, varSpec] of Object.entries(input.variables)) {
        if (isOAuthInput({ ...varSpec, name: varName })) {
          continue;
        }
        const key = normalizeConfigKey(varName);
        if (!key) {
          continue;
        }
        config[key] = toConfigFieldSpec(varName, varSpec);
        const prefix = varSpec.isSecret ? "secret" : "config";
        templated = templated.replaceAll(
          `{${varName}}`,
          `\${${prefix}.${key}}`
        );
      }
      if (input.name) {
        placeholders[input.name] = templated;
      }
      continue;
    }

    if (!input.name || input.value !== undefined) {
      continue;
    }
    const key = normalizeConfigKey(input.name);
    if (!key) {
      continue;
    }
    config[key] = toConfigFieldSpec(input.name, input);
    const placeholderPrefix = input.isSecret ? "secret" : "config";
    placeholders[input.name] = `\${${placeholderPrefix}.${key}}`;
  }

  return { config, placeholders };
}

function formatMcpArguments(
  specs: readonly RawInputSpec[],
  placeholders: Readonly<Record<string, string>>
): string[] {
  const args: string[] = [];
  for (const arg of specs) {
    const resolvedVal =
      arg.name && placeholders[arg.name] ? placeholders[arg.name]! : arg.value;
    if (resolvedVal === undefined) {
      continue;
    }
    if (arg.type === "positional" || !arg.name) {
      args.push(resolvedVal);
    } else {
      const flag = arg.name.startsWith("-") ? arg.name : `--${arg.name}`;
      args.push(flag, resolvedVal);
    }
  }
  return args;
}

function classifyPackageType(rawType: string): McpDistributionType {
  switch (rawType.toLowerCase()) {
    case "npm": {
      return "npm";
    }
    case "pypi": {
      return "pypi";
    }
    case "mcpb": {
      return "mcpb";
    }
    case "nuget": {
      return "nuget";
    }
    case "cargo": {
      return "cargo";
    }
    case "oci":
    case "docker": {
      return "oci";
    }
    default: {
      return "other";
    }
  }
}

/**
 * Inspect all `remotes` and `packages` declared in `server.json` (`2025-12-11`),
 * recommend `remote` (`streamable-http`) first, probe local runtimes for
 * `npm`/`pypi`, and annotate unsupported types (`nuget`, `cargo`, `oci`, etc.).
 */
export async function resolveMcpServerDistributions(
  server: RawServerJson,
  runtimeProbe: RuntimeProbePort
): Promise<McpDistributionOption[]> {
  const options: McpDistributionOption[] = [];

  for (const [idx, remote] of (server.remotes ?? []).entries()) {
    const rawType = (remote.type ?? "streamable-http").toLowerCase();
    const transportType: "streamable-http" | "sse" =
      rawType === "sse" ? "sse" : "streamable-http";
    if (!remote.url) {
      continue;
    }
    const { config, placeholders } = normalizeMcpInputsToConfigSchema(
      remote.headers ?? []
    );
    const headers: Record<string, string> = {};
    for (const h of remote.headers ?? []) {
      if (!h.name) {
        continue;
      }
      if (placeholders[h.name]) {
        headers[h.name] = placeholders[h.name]!;
      } else if (h.value !== undefined) {
        headers[h.name] = h.value;
      }
    }

    options.push({
      id: `remote:${transportType}:${idx}`,
      type: "remote",
      recommended: false,
      supported: true,
      version: server.version,
      transportType,
      url: remote.url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(Object.keys(config).length > 0 ? { inputs: config } : {}),
    });
  }

  for (const [idx, pkg] of (server.packages ?? []).entries()) {
    const rawRegistryType = pkg.registryType ?? pkg.registry_type ?? "other";
    const type = classifyPackageType(rawRegistryType);
    const { identifier } = pkg;
    const version = pkg.version ?? server.version;
    const runtimeHint = pkg.runtimeHint ?? pkg.runtime_hint;
    const sha256 = pkg.fileSha256 ?? pkg.file_sha256;
    const envSpecs =
      pkg.environmentVariables ?? pkg.environment_variables ?? [];
    const pkgArgSpecs = pkg.packageArguments ?? pkg.package_arguments ?? [];
    const runtimeArgSpecs = pkg.runtimeArguments ?? pkg.runtime_arguments ?? [];

    const { config, placeholders } = normalizeMcpInputsToConfigSchema([
      ...envSpecs,
      ...pkgArgSpecs,
      ...runtimeArgSpecs,
    ]);

    const env: Record<string, string> = {};
    for (const item of envSpecs) {
      if (!item.name) {
        continue;
      }
      if (placeholders[item.name]) {
        env[item.name] = placeholders[item.name]!;
      } else if (item.value !== undefined) {
        env[item.name] = item.value;
      }
    }

    const runtimeArgs = formatMcpArguments(runtimeArgSpecs, placeholders);
    const extraArgs = formatMcpArguments(pkgArgSpecs, placeholders);

    if (type === "npm") {
      const hasNpx = await runtimeProbe.hasCommand("npx");
      const hasNode = await runtimeProbe.hasCommand("node");
      const supported = Boolean(hasNpx && hasNode && identifier && version);
      const unavailableReason =
        !hasNode || !hasNpx
          ? 'Local Node.js runtime ("node" / "npx") is not installed on this machine.'
          : !identifier
            ? "Package is missing an npm identifier."
            : undefined;

      options.push({
        id: `npm:${identifier ?? idx}`,
        type: "npm",
        recommended: false,
        supported,
        ...(unavailableReason ? { unavailableReason } : {}),
        version,
        transportType: "stdio",
        ...(identifier ? { identifier } : {}),
        ...(runtimeHint ? { runtimeHint } : {}),
        command: "npx",
        // Enforce runScripts: false (`--ignore-scripts` + `npm_config_ignore_scripts=true`).
        args: [
          "--yes",
          "--ignore-scripts",
          ...runtimeArgs,
          `${identifier ?? ""}@${version}`,
          ...extraArgs,
        ],
        env: {
          npm_config_ignore_scripts: "true",
          ...env,
        },
        ...(Object.keys(config).length > 0 ? { inputs: config } : {}),
        ...(sha256 ? { sha256 } : {}),
      });
      continue;
    }

    if (type === "pypi") {
      const hasUvx = await runtimeProbe.hasCommand("uvx");
      const supported = Boolean(hasUvx && identifier && version);
      const unavailableReason = !hasUvx
        ? 'Local Python runtime ("uvx") is not installed on this machine.'
        : !identifier
          ? "Package is missing a PyPI identifier."
          : undefined;

      options.push({
        id: `pypi:${identifier ?? idx}`,
        type: "pypi",
        recommended: false,
        supported,
        ...(unavailableReason ? { unavailableReason } : {}),
        version,
        transportType: "stdio",
        ...(identifier ? { identifier } : {}),
        ...(runtimeHint ? { runtimeHint } : {}),
        command: "uvx",
        // Enforce `--no-build` so sdist setup.py lifecycle scripts never execute.
        args: [
          "--no-build",
          ...runtimeArgs,
          `${identifier ?? ""}==${version}`,
          ...extraArgs,
        ],
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(Object.keys(config).length > 0 ? { inputs: config } : {}),
        ...(sha256 ? { sha256 } : {}),
      });
      continue;
    }

    if (type === "mcpb") {
      const hasNode = await runtimeProbe.hasCommand("node");
      const supported = Boolean(hasNode && identifier);
      const unavailableReason = !hasNode
        ? 'Local Node.js runtime ("node") is required to run MCPB bundles.'
        : !identifier
          ? "MCPB package is missing a download URL identifier."
          : undefined;

      options.push({
        id: `mcpb:${idx}`,
        type: "mcpb",
        recommended: false,
        supported,
        ...(unavailableReason ? { unavailableReason } : {}),
        version,
        transportType: "stdio",
        ...(identifier ? { identifier } : {}),
        command: "node",
        args: [
          ...runtimeArgs,
          `${PLUGIN_ROOT_TOKEN}/bundle.mcpb`,
          ...extraArgs,
        ],
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(Object.keys(config).length > 0 ? { inputs: config } : {}),
        ...(sha256 ? { sha256 } : {}),
      });
      continue;
    }

    // nuget, cargo, oci, other: disabled with explicit reason.
    options.push({
      id: `${type}:${identifier ?? idx}`,
      type,
      recommended: false,
      supported: false,
      unavailableReason: `Distribution type "${rawRegistryType}" is not supported in Phase 1.`,
      version,
      ...(identifier ? { identifier } : {}),
      ...(runtimeHint ? { runtimeHint } : {}),
      ...(Object.keys(config).length > 0 ? { inputs: config } : {}),
    });
  }

  // Recommend remote streamable-http first, then remote sse, then first supported local package.
  const recommendedOption =
    options.find(
      (opt) =>
        opt.supported &&
        opt.type === "remote" &&
        opt.transportType === "streamable-http"
    ) ??
    options.find((opt) => opt.supported && opt.type === "remote") ??
    options.find((opt) => opt.supported);

  return options.map((opt) => ({
    ...opt,
    recommended:
      recommendedOption !== undefined && opt.id === recommendedOption.id,
  }));
}

function buildTransportSpec(
  option: McpDistributionOption
): PluginMcpServerSpec {
  if (option.type === "remote") {
    return {
      type: option.transportType === "sse" ? "sse" : "streamable-http",
      url: option.url!,
      ...(option.headers ? { headers: option.headers } : {}),
      exposure: "deferred",
      autoApprove: false,
    };
  }
  return {
    type: "stdio",
    command: option.command!,
    ...(option.args ? { args: option.args } : {}),
    ...(option.env ? { env: option.env } : {}),
    ...(option.type === "mcpb" ? { cwd: PLUGIN_ROOT_TOKEN } : {}),
    exposure: "deferred",
    autoApprove: false,
  };
}

function extractServerName(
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

/**
 * Adapter Class 2: Official MCP Registry (`v0.1`, `server.json` `2025-12-11`).
 *
 * Recommends `remote` (`streamable-http`) by default, supports switching to
 * pinned `npm` (`runScripts: false`), `pypi`, or `mcpb`, and reports clear
 * unavailability reasons for `nuget`, `cargo`, or missing local runtimes.
 */
export function createMcpRegistryAdapter(
  ctx: RegistryAdapterContext
): RegistryAdapter {
  const { source, cache } = ctx;
  const baseUrl = source.url.replace(/\/+$/, "");
  const sourceOrigin = tryOriginOf(baseUrl);

  const getJson = async (endpointPath: string): Promise<unknown> => {
    const url = `${baseUrl}${endpointPath}`;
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
        data: { identifier: endpointPath },
      });
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ApiError("REGISTRY_UNAVAILABLE", {
        data: {
          namespace: source.namespace,
          reason: `Official MCP Registry HTTP ${response.status} from ${url}`,
        },
      });
    }
    return response.data;
  };

  return {
    kind: "mcp-registry",

    async discover(query: DiscoverQuery): Promise<DiscoverPage> {
      if (query.kind !== undefined && query.kind !== "mcp-server") {
        return {
          sourceNamespace: source.namespace,
          adapterKind: "mcp-registry",
          items: [],
          cachedAt: Date.now(),
          stale: false,
        };
      }

      const params = new URLSearchParams();
      if (query.query && query.query.trim() !== "") {
        params.set("search", query.query.trim());
      }
      if (query.limit !== undefined) {
        params.set("limit", String(query.limit));
      }
      if (query.cursor !== undefined) {
        params.set("cursor", query.cursor);
      }
      const qs = params.toString();
      const endpoint = `/v0.1/servers${qs ? `?${qs}` : ""}`;

      const cached = await cache.getOrFetch<{
        readonly envelopes: RawServerEnvelope[];
        readonly nextCursor?: string;
      }>({
        key: `mcp-registry:${source.sourceId}:${endpoint}`,
        namespace: source.namespace,
        ttlMs: source.config.cacheTtlMs,
        offlineOnly: query.offlineOnly,
        refreshCache: query.refreshCache,
        fetcher: async () => {
          const raw = await getJson(endpoint);
          if (!isRecord(raw) || !Array.isArray(raw.servers)) {
            throw new ApiError("REGISTRY_UNAVAILABLE", {
              data: {
                namespace: source.namespace,
                reason: "Invalid Official MCP Registry /v0.1/servers payload.",
              },
            });
          }
          const envelopes: RawServerEnvelope[] = [];
          for (const entry of raw.servers) {
            const parsed = parseEnvelope(entry);
            if (parsed) {
              envelopes.push(parsed);
            }
          }
          const metadata = isRecord(raw.metadata) ? raw.metadata : undefined;
          const nextCursor =
            typeof metadata?.nextCursor === "string" &&
            metadata.nextCursor.length > 0
              ? metadata.nextCursor
              : undefined;
          return { envelopes, ...(nextCursor ? { nextCursor } : {}) };
        },
      });

      const items: RegistryItemSummary[] = [];
      for (const envelope of cached.data.envelopes) {
        const status = extractLifecycleStatus(envelope);
        if (status === "deleted") {
          continue;
        }
        if (status === "deprecated" && !query.includeDeprecated) {
          continue;
        }
        const distributions = await resolveMcpServerDistributions(
          envelope.server,
          ctx.runtimeProbe
        );
        items.push({
          canonicalId: `${source.namespace}/${envelope.server.name}`,
          namespace: source.namespace,
          name: envelope.server.name,
          ...(envelope.server.title
            ? { displayName: envelope.server.title }
            : {}),
          ...(envelope.server.description
            ? { description: envelope.server.description }
            : {}),
          kind: "mcp-server",
          latestVersion: envelope.server.version,
          status,
          locator: `${baseUrl}/v0.1/servers/${encodeURIComponent(envelope.server.name)}/versions/${encodeURIComponent(envelope.server.version)}`,
          ...(envelope.server.websiteUrl
            ? { homepage: envelope.server.websiteUrl }
            : {}),
          ...(envelope.server.repository?.url
            ? { repository: envelope.server.repository.url }
            : {}),
          distributions,
        });
      }

      return {
        sourceNamespace: source.namespace,
        adapterKind: "mcp-registry",
        items,
        ...(cached.data.nextCursor
          ? { nextCursor: cached.data.nextCursor }
          : {}),
        cachedAt: cached.cachedAt,
        stale: cached.stale,
      };
    },

    async resolve(
      itemRef: RegistryItemRef,
      pin?: RequestedPin
    ): Promise<ResolvedRegistryItem> {
      const serverName = extractServerName(source.namespace, itemRef);
      if (!serverName) {
        throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
          data: { identifier: itemRef.canonicalId ?? "(missing)" },
        });
      }
      const canonicalId = `${source.namespace}/${serverName}`;

      if (pin?.version !== undefined && isFloatingVersionPin(pin.version)) {
        throw new ApiError("PLUGIN_PIN_INVALID", {
          data: {
            canonicalId,
            reason: `Floating version pin "${pin.version}" is rejected at lock time.`,
          },
        });
      }

      const encodedName = encodeURIComponent(serverName);
      let envelope: RawServerEnvelope | null = null;
      let availableVersions: string[] = [];

      if (pin?.version !== undefined) {
        if (!isValidSemver(pin.version)) {
          throw new ApiError("PLUGIN_PIN_INVALID", {
            data: {
              canonicalId,
              reason: `Requested version "${pin.version}" is not valid SemVer.`,
            },
          });
        }
        const raw = await getJson(
          `/v0.1/servers/${encodedName}/versions/${encodeURIComponent(pin.version)}`
        );
        envelope = parseEnvelope(raw);
        availableVersions = [pin.version];
      } else {
        const rawList = await getJson(`/v0.1/servers/${encodedName}/versions`);
        const entries =
          isRecord(rawList) && Array.isArray(rawList.servers)
            ? rawList.servers.map(parseEnvelope).filter((e) => e !== null)
            : [];
        const activeEntries = entries.filter(
          (entry) => extractLifecycleStatus(entry) !== "deleted"
        );
        availableVersions = activeEntries
          .map((e) => e.server.version)
          .filter(isValidSemver);

        if (pin?.range !== undefined) {
          if (!isValidSemverRange(pin.range)) {
            throw new ApiError("PLUGIN_PIN_INVALID", {
              data: {
                canonicalId,
                reason: `Requested version range "${pin.range}" is invalid.`,
              },
            });
          }
          const matchedVersion = selectMaxSatisfyingVersion(availableVersions, [
            pin.range,
          ]);
          envelope =
            activeEntries.find((e) => e.server.version === matchedVersion) ??
            null;
        } else {
          envelope =
            activeEntries.find(
              (e) => e._meta?.[OFFICIAL_META_KEY]?.isLatest === true
            ) ??
            activeEntries[0] ??
            null;
        }
      }

      if (!envelope) {
        throw new ApiError("REGISTRY_ITEM_NOT_FOUND", {
          data: { identifier: canonicalId },
        });
      }

      if (!isValidSemver(envelope.server.version)) {
        throw new ApiError("PLUGIN_PIN_INVALID", {
          data: {
            canonicalId,
            reason: `Upstream MCP Registry version "${envelope.server.version}" is not exact SemVer.`,
          },
        });
      }

      const distributions = await resolveMcpServerDistributions(
        envelope.server,
        ctx.runtimeProbe
      );

      let selected: McpDistributionOption | undefined;
      if (pin?.distribution !== undefined) {
        selected = distributions.find(
          (opt) => opt.id === pin.distribution || opt.type === pin.distribution
        );
        if (!selected) {
          throw new ApiError("PLUGIN_DISTRIBUTION_UNSUPPORTED", {
            data: {
              canonicalId,
              distribution: pin.distribution,
              reason: `Distribution "${pin.distribution}" is not offered by "${serverName}".`,
            },
          });
        }
        if (!selected.supported) {
          throw new ApiError("PLUGIN_DISTRIBUTION_UNSUPPORTED", {
            data: {
              canonicalId,
              distribution: selected.id,
              reason:
                selected.unavailableReason ??
                `Distribution "${selected.id}" is unsupported on this host.`,
            },
          });
        }
      } else {
        selected = distributions.find(
          (opt) => opt.recommended && opt.supported
        );
        if (!selected) {
          const firstReason =
            distributions[0]?.unavailableReason ??
            "No supported distribution is available on this host.";
          throw new ApiError("PLUGIN_DISTRIBUTION_UNSUPPORTED", {
            data: {
              canonicalId,
              distribution: distributions[0]?.id ?? "none",
              reason: firstReason,
            },
          });
        }
      }

      const pinnedVersion = selected.version ?? envelope.server.version;
      if (
        isFloatingVersionPin(pinnedVersion) ||
        !isValidSemver(pinnedVersion)
      ) {
        throw new ApiError("PLUGIN_PIN_INVALID", {
          data: {
            canonicalId,
            reason: `Selected distribution version "${pinnedVersion}" is not an exact SemVer pin.`,
          },
        });
      }
      const transport = buildTransportSpec(selected);
      const serverJson = envelope.server;

      return {
        canonicalId,
        name: serverJson.name,
        ...(serverJson.title ? { displayName: serverJson.title } : {}),
        ...(serverJson.description
          ? { description: serverJson.description }
          : {}),
        kind: "mcp-server",
        format: "standalone",
        source: {
          kind: "registry",
          locator: `${baseUrl}/v0.1/servers/${encodedName}/versions/${encodeURIComponent(serverJson.version)}`,
          registryNamespace: source.namespace,
          distribution: selected.id,
        },
        pin: {
          version: pinnedVersion,
        },
        registryDependencies: {},
        distributions,
        selectedDistribution: selected,
        ...(selected.inputs ? { configSchema: selected.inputs } : {}),
        availableVersions,
        async materialize(stagingDir: string) {
          mkdirSync(stagingDir, { recursive: true });

          if (selected.type === "mcpb" && selected.identifier) {
            // Never forward Registry auth headers to third-party bundle download origins.
            const downloaded = await fetchRegistryBuffer({
              url: selected.identifier,
              namespace: source.namespace,
              fetch: ctx.fetch,
              authHeaders: source.authHeaders,
              ...(sourceOrigin === null
                ? {}
                : { allowedAuthOrigin: sourceOrigin }),
              env: ctx.env,
              secretLookup: ctx.secretLookup,
            });
            if (downloaded.status < 200 || downloaded.status >= 300) {
              throw new ApiError("REGISTRY_UNAVAILABLE", {
                data: {
                  namespace: source.namespace,
                  reason: `Failed downloading MCPB bundle (${downloaded.status}).`,
                },
              });
            }
            if (selected.sha256) {
              const expected = selected.sha256.includes(":")
                ? selected.sha256
                : `sha256:${selected.sha256}`;
              verifyBufferIntegrity(canonicalId, downloaded.bytes, expected);
            }
            writeFileSync(
              path.join(stagingDir, "bundle.mcpb"),
              downloaded.bytes
            );
          }

          const descriptor = standaloneMcpDescriptorSchema.parse({
            schemaVersion: 1,
            canonicalId,
            name: serverJson.name,
            version: pinnedVersion,
            ...(serverJson.description
              ? { description: serverJson.description }
              : {}),
            distributionId: selected.id,
            distributionType: selected.type,
            transport,
            ...(selected.inputs ? { config: selected.inputs } : {}),
          });
          writeFileSync(
            path.join(stagingDir, STANDALONE_MCP_FILENAME),
            JSON.stringify(descriptor, null, 2),
            "utf-8"
          );

          const integrity = computeDirectoryIntegrity(stagingDir);
          return {
            integrity,
            pin: {
              version: pinnedVersion,
              integrity,
            },
          };
        },
      };
    },
  };
}
