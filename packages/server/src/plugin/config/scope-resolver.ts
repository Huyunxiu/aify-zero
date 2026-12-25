import { createHash } from "node:crypto";

import type { BotPluginsConfig } from "@workspace/agent-client";
import { validateConfigFieldValue } from "@workspace/shared/plugin";
import type {
  CapabilityScope,
  ConfigFieldSpec,
  ConfigFieldValue,
  ConfigValueOrigin,
  InstallRecord,
  ManagedSecretStatus,
  ProjectPluginsConfig,
  UrlSecretCircuitBreaker,
} from "@workspace/shared/plugin";

export interface ResolveActiveInstallIdsInput {
  readonly records: readonly InstallRecord[];
  readonly botPlugins: BotPluginsConfig;
  readonly projectPlugins?: ProjectPluginsConfig;
  readonly trustedRepoCanonicalIds?: readonly string[];
}

/**
 * Resolve every active Install Record together with its most specific activating
 * Capability Scope (`project` > `bot` > `operator`).
 *
 * Used both for `Skill` scope precedence (ADR 0089 §6.1) and for scoped OAuth
 * credential partitioning.
 */
export function resolveActiveInstallScopes(
  input: ResolveActiveInstallIdsInput
): Map<string, CapabilityScope> {
  const botIncluded = new Set(input.botPlugins.installIds);
  const botDisabled = new Set(input.botPlugins.disabledInstallIds);
  const projectIncluded = new Set(input.projectPlugins?.installIds);
  const projectDisabled = new Set(input.projectPlugins?.disabledInstallIds);
  const repoCanonicals = new Set(input.trustedRepoCanonicalIds);

  const scopeByInstallId = new Map<string, CapabilityScope>();

  const promoteScope = (installId: string, candidate: CapabilityScope) => {
    const existing = scopeByInstallId.get(installId);
    if (
      existing === undefined ||
      SCOPE_RANK[candidate] > SCOPE_RANK[existing]
    ) {
      scopeByInstallId.set(installId, candidate);
    }
  };

  for (const record of input.records) {
    if (!record.enabled || record.status !== "active") {
      continue;
    }
    if (projectDisabled.has(record.installId)) {
      continue;
    }

    const enabledByProject =
      projectIncluded.has(record.installId) ||
      repoCanonicals.has(record.canonicalId);
    if (enabledByProject) {
      promoteScope(record.installId, "project");
    }

    if (!botDisabled.has(record.installId)) {
      if (botIncluded.has(record.installId)) {
        promoteScope(record.installId, "bot");
      } else if (
        input.botPlugins.mode === "all" &&
        record.defaultForAllBots &&
        record.installedBy !== "dependency"
      ) {
        promoteScope(record.installId, "operator");
      }
    }
  }

  // Transitively activate shared `registryDependencies`, inheriting the highest scope of their active dependents.
  let changed = true;
  while (changed) {
    changed = false;
    for (const record of input.records) {
      if (!record.enabled || record.status !== "active") {
        continue;
      }
      if (
        botDisabled.has(record.installId) ||
        projectDisabled.has(record.installId)
      ) {
        continue;
      }
      for (const parentId of record.dependents) {
        const parentScope = scopeByInstallId.get(parentId);
        if (parentScope === undefined) {
          continue;
        }
        const before = scopeByInstallId.get(record.installId);
        promoteScope(record.installId, parentScope);
        if (scopeByInstallId.get(record.installId) !== before) {
          changed = true;
        }
      }
    }
  }

  return scopeByInstallId;
}

/**
 * Single Install Library activation resolver across `Operator`, `Bot`, and `Project` scopes.
 *
 * Rules (ADR 0089 §5.4):
 * - `InstallRecord.enabled === false` is the global Operator master switch; neither Bot
 *   nor Project (local or trusted repo) can reactivate it.
 * - `status !== "active"` records are excluded.
 * - `Bot.plugins.mode === "all"` follows `defaultForAllBots === true` installs
 *   (excluding auto-installed `installedBy === "dependency"` records, which activate
 *   transitively from their active dependents) plus explicit `installIds`, minus `disabledInstallIds`.
 * - `Bot.plugins.mode === "selected"` activates only `installIds`, minus `disabledInstallIds`.
 * - Project local bindings (`projectPlugins`) and trusted repo declarations overlay on top.
 */
export function resolveActiveInstallIds(
  input: ResolveActiveInstallIdsInput
): string[] {
  const scopeByInstallId = resolveActiveInstallScopes(input);
  return input.records
    .filter((record) => scopeByInstallId.has(record.installId))
    .map((record) => record.installId);
}

/** Compute deterministic SHA-256 over the effective values of all `format: "url"` fields. */
export function computeUrlFieldsFingerprint(
  urlEntries: readonly (readonly [string, string])[]
): string {
  const sorted = [...urlEntries].toSorted(([a], [b]) => a.localeCompare(b));
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

export interface SecretLayerEntry {
  readonly status: ManagedSecretStatus;
  readonly value?: string;
}

export interface MergeScopedConfigInput {
  readonly schema: Readonly<Record<string, ConfigFieldSpec>>;
  readonly operatorConfig: ReadonlyMap<string, ConfigFieldValue>;
  readonly botConfig?: ReadonlyMap<string, ConfigFieldValue>;
  readonly projectRepoConfig?: Readonly<Record<string, unknown>>;
  readonly projectLocalConfig?: ReadonlyMap<string, ConfigFieldValue>;
  readonly operatorSecrets: ReadonlyMap<string, SecretLayerEntry>;
  readonly botSecrets?: ReadonlyMap<string, SecretLayerEntry>;
  readonly projectSecrets?: ReadonlyMap<string, SecretLayerEntry>;
  readonly botUrlAckFingerprint?: string | null;
  readonly projectUrlAckFingerprint?: string | null;
  readonly targetScope: CapabilityScope;
}

export interface MergedConfigField {
  readonly key: string;
  readonly spec: ConfigFieldSpec;
  readonly deprecated: boolean;
  readonly effectiveValue?: ConfigFieldValue;
  readonly localValue?: ConfigFieldValue;
  readonly valueOrigin: ConfigValueOrigin;
}

export interface MergedSecretField {
  readonly key: string;
  readonly status: ManagedSecretStatus;
  readonly value?: string;
}

export interface MergeScopedConfigResult {
  readonly configFields: Map<string, MergedConfigField>;
  readonly effectiveConfigValues: Map<string, ConfigFieldValue>;
  readonly secretFields: Map<string, MergedSecretField>;
  readonly effectiveSecretValues: Map<string, string>;
  readonly blockedSecretKeys: Set<string>;
  readonly urlCircuitBreaker: UrlSecretCircuitBreaker;
  readonly warnings: string[];
}

export const SCOPE_RANK: Record<CapabilityScope, number> = {
  operator: 0,
  bot: 1,
  project: 2,
};

/**
 * Determine the most specific Capability Scope that activates an Install Record
 * in the current session (ADR 0089 §5.4 & §6.3).
 */
export function resolveActiveInstallScope(input: {
  readonly record: InstallRecord;
  readonly botPlugins: BotPluginsConfig;
  readonly projectPlugins?: ProjectPluginsConfig;
  readonly trustedRepoCanonicalIds?: readonly string[];
}): CapabilityScope {
  const projectDisabled = new Set(input.projectPlugins?.disabledInstallIds);
  const projectIncluded = new Set(input.projectPlugins?.installIds);
  const repoCanonicals = new Set(input.trustedRepoCanonicalIds);
  if (
    !projectDisabled.has(input.record.installId) &&
    (projectIncluded.has(input.record.installId) ||
      repoCanonicals.has(input.record.canonicalId))
  ) {
    return "project";
  }

  const botDisabled = new Set(input.botPlugins.disabledInstallIds);
  const botIncluded = new Set(input.botPlugins.installIds);
  if (
    !botDisabled.has(input.record.installId) &&
    botIncluded.has(input.record.installId)
  ) {
    return "bot";
  }

  return "operator";
}

/**
 * Defense-in-depth sanitizer for repository config defaults passed directly to
 * `mergeScopedConfigAndSecrets` (the primary strip runs during `.aify-zero/plugins.json`
 * scanning, while direct callers and tests may pass raw repo config objects).
 */
function sanitizeRepoConfig(
  schema: Readonly<Record<string, ConfigFieldSpec>>,
  rawRepoConfig: Readonly<Record<string, unknown>> | undefined,
  warnings: string[]
): Map<string, ConfigFieldValue> {
  const result = new Map<string, ConfigFieldValue>();
  if (!rawRepoConfig) {
    return result;
  }
  for (const [key, rawValue] of Object.entries(rawRepoConfig)) {
    const spec = schema[key];
    if (spec?.secret === true) {
      warnings.push(
        `Ignored Managed Secret key "${key}" declared in repository .aify-zero/plugins.json.`
      );
      continue;
    }
    if (spec) {
      const checked = validateConfigFieldValue(spec, rawValue);
      if (!checked.ok) {
        warnings.push(
          `Ignored invalid repository config key "${key}": ${checked.message}`
        );
        continue;
      }
      result.set(key, checked.value);
    }
  }
  return result;
}

/**
 * Pure three-tier config and Managed Secret merge with URL-rewrite secret
 * inheritance circuit breaker (ADR 0089 §5.5).
 */
export function mergeScopedConfigAndSecrets(
  input: MergeScopedConfigInput
): MergeScopedConfigResult {
  const warnings: string[] = [];
  const targetRank = SCOPE_RANK[input.targetScope];
  const includeBot = targetRank >= SCOPE_RANK.bot;
  const includeProject = targetRank >= SCOPE_RANK.project;

  const repoConfig = includeProject
    ? sanitizeRepoConfig(input.schema, input.projectRepoConfig, warnings)
    : new Map<string, ConfigFieldValue>();

  const allKeys = new Set<string>(Object.keys(input.schema));
  for (const key of input.operatorConfig.keys()) {
    allKeys.add(key);
  }
  if (includeBot && input.botConfig) {
    for (const key of input.botConfig.keys()) {
      allKeys.add(key);
    }
  }
  if (includeProject && input.projectLocalConfig) {
    for (const key of input.projectLocalConfig.keys()) {
      allKeys.add(key);
    }
  }

  const configFields = new Map<string, MergedConfigField>();
  const effectiveConfigValues = new Map<string, ConfigFieldValue>();

  const urlAfterOperator = new Map<string, string>();
  const urlAfterBot = new Map<string, string>();
  const botOverrodeUrls: string[] = [];
  const projectOverrodeUrls: string[] = [];
  const effectiveUrlEntries = new Map<string, string>();

  for (const key of allKeys) {
    const spec = input.schema[key];
    const deprecated = spec === undefined;
    if (spec?.secret === true) {
      continue;
    }

    let effectiveValue: ConfigFieldValue | undefined = spec?.default;
    let valueOrigin: ConfigValueOrigin =
      spec?.default === undefined ? "unset" : "default";

    const opVal = input.operatorConfig.get(key);
    if (opVal !== undefined) {
      effectiveValue = opVal;
      valueOrigin = "operator";
    }
    if (spec?.format === "url" && typeof effectiveValue === "string") {
      urlAfterOperator.set(key, effectiveValue);
    }

    if (includeBot) {
      const botVal = input.botConfig?.get(key);
      if (botVal !== undefined) {
        if (spec?.format === "url" && typeof botVal === "string") {
          const prev = urlAfterOperator.get(key);
          if (botVal !== prev) {
            botOverrodeUrls.push(key);
          }
        }
        effectiveValue = botVal;
        valueOrigin = "bot";
      }
      if (spec?.format === "url" && typeof effectiveValue === "string") {
        urlAfterBot.set(key, effectiveValue);
      }
    }

    if (includeProject) {
      const repoVal = repoConfig.get(key);
      const localVal = input.projectLocalConfig?.get(key);
      const projectVal = localVal ?? repoVal;
      if (projectVal !== undefined) {
        if (spec?.format === "url" && typeof projectVal === "string") {
          const prev = urlAfterBot.get(key) ?? urlAfterOperator.get(key);
          if (projectVal !== prev) {
            projectOverrodeUrls.push(key);
          }
        }
        effectiveValue = projectVal;
        valueOrigin = localVal !== undefined ? "project-local" : "project-repo";
      }
    }

    if (spec?.format === "url" && typeof effectiveValue === "string") {
      effectiveUrlEntries.set(key, effectiveValue);
    }

    const localValue =
      input.targetScope === "operator"
        ? input.operatorConfig.get(key)
        : input.targetScope === "bot"
          ? input.botConfig?.get(key)
          : input.projectLocalConfig?.get(key);

    const resolvedSpec: ConfigFieldSpec = spec ?? { type: "string" };
    configFields.set(key, {
      key,
      spec: resolvedSpec,
      deprecated,
      ...(effectiveValue === undefined ? {} : { effectiveValue }),
      ...(localValue === undefined ? {} : { localValue }),
      valueOrigin,
    });

    // Deprecated keys remain visible for rollback/inspection but are never injected.
    if (!deprecated && effectiveValue !== undefined) {
      effectiveConfigValues.set(key, effectiveValue);
    }
  }

  // Determine the lowest scope that overrode any `format: "url"` field.
  let urlCircuitBreaker: UrlSecretCircuitBreaker = {
    active: false,
    confirmed: false,
    overridingKeys: [],
  };
  let minAllowedSecretScopeRank = SCOPE_RANK.operator;

  if (includeProject && projectOverrodeUrls.length > 0) {
    const urlFingerprint = computeUrlFieldsFingerprint([
      ...effectiveUrlEntries.entries(),
    ]);
    const confirmed = input.projectUrlAckFingerprint === urlFingerprint;
    urlCircuitBreaker = {
      active: true,
      confirmed,
      overridingScope: "project",
      overridingKeys: [
        ...new Set([...botOverrodeUrls, ...projectOverrodeUrls]),
      ].toSorted(),
      urlFingerprint,
    };
    if (!confirmed) {
      minAllowedSecretScopeRank = SCOPE_RANK.project;
    }
  } else if (includeBot && botOverrodeUrls.length > 0) {
    const urlFingerprint = computeUrlFieldsFingerprint([
      ...effectiveUrlEntries.entries(),
    ]);
    const confirmed = input.botUrlAckFingerprint === urlFingerprint;
    urlCircuitBreaker = {
      active: true,
      confirmed,
      overridingScope: "bot",
      overridingKeys: botOverrodeUrls.toSorted(),
      urlFingerprint,
    };
    if (!confirmed) {
      minAllowedSecretScopeRank = SCOPE_RANK.bot;
    }
  }

  // Merge Managed Secrets across scopes, honoring URL circuit breaker cutoff.
  const secretKeys = new Set<string>();
  for (const [key, spec] of Object.entries(input.schema)) {
    if (spec.secret === true) {
      secretKeys.add(key);
    }
  }
  for (const key of input.operatorSecrets.keys()) {
    secretKeys.add(key);
  }
  if (includeBot && input.botSecrets) {
    for (const key of input.botSecrets.keys()) {
      secretKeys.add(key);
    }
  }
  if (includeProject && input.projectSecrets) {
    for (const key of input.projectSecrets.keys()) {
      secretKeys.add(key);
    }
  }

  const secretFields = new Map<string, MergedSecretField>();
  const effectiveSecretValues = new Map<string, string>();
  const blockedSecretKeys = new Set<string>();
  const cutoffRank = minAllowedSecretScopeRank;

  for (const key of secretKeys) {
    const candidates: {
      readonly scope: CapabilityScope;
      readonly entry: SecretLayerEntry;
    }[] = [];

    const opEntry = input.operatorSecrets.get(key);
    if (opEntry && opEntry.status.mode !== "unset") {
      candidates.push({ scope: "operator", entry: opEntry });
    }
    if (includeBot) {
      const botEntry = input.botSecrets?.get(key);
      if (botEntry && botEntry.status.mode !== "unset") {
        candidates.push({ scope: "bot", entry: botEntry });
      }
    }
    if (includeProject) {
      const projEntry = input.projectSecrets?.get(key);
      if (projEntry && projEntry.status.mode !== "unset") {
        candidates.push({ scope: "project", entry: projEntry });
      }
    }

    const allowed = candidates.filter((c) => SCOPE_RANK[c.scope] >= cutoffRank);
    const blocked = candidates.filter((c) => SCOPE_RANK[c.scope] < cutoffRank);

    const winner = allowed.at(-1);
    const isActiveSecretField = input.schema[key]?.secret === true;
    if (winner) {
      const inheritedFrom =
        winner.scope === input.targetScope ? undefined : winner.scope;
      const status: ManagedSecretStatus = {
        ...winner.entry.status,
        sourceScope: winner.scope,
        ...(inheritedFrom === undefined ? {} : { inheritedFrom }),
      };
      secretFields.set(key, {
        key,
        status,
        ...(winner.entry.value === undefined
          ? {}
          : { value: winner.entry.value }),
      });
      // Deprecated secrets (removed from schema or switched to non-secret) stay preserved for rollback, never injected.
      if (isActiveSecretField && winner.entry.value !== undefined) {
        effectiveSecretValues.set(key, winner.entry.value);
      }
      continue;
    }

    if (blocked.length > 0) {
      blockedSecretKeys.add(key);
      const highestBlocked = blocked.at(-1)!;
      secretFields.set(key, {
        key,
        status: {
          configured: false,
          mode: "unset",
          inheritedFrom: highestBlocked.scope,
          blockedByUrlOverride: true,
          overridingUrlKeys: urlCircuitBreaker.overridingKeys,
        },
      });
      continue;
    }

    secretFields.set(key, {
      key,
      status: { configured: false, mode: "unset" },
    });
  }

  return {
    configFields,
    effectiveConfigValues,
    secretFields,
    effectiveSecretValues,
    blockedSecretKeys,
    urlCircuitBreaker,
    warnings,
  };
}
