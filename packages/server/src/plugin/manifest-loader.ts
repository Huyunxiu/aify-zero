import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import path from "node:path";

import type { McpServerTransport } from "@workspace/agent";
import { getStringField, parseSkillSource } from "@workspace/agent/skill";
import type { SkillDiagnostic, SkillMetadata } from "@workspace/agent/skill";
import {
  DEFAULT_HOST_VERSION,
  hasPhase1RunnableCapabilities,
  isValidPluginName,
  pluginHookEventSchema,
  pluginHookHandlerSpecSchema,
  pluginMcpServerSpecSchema,
  validateAgentPluginManifest,
  validateAifyPluginManifest,
} from "@workspace/shared/plugin";
import type {
  InstallRecordFormat,
  InstallRecordKind,
  ManifestWarning,
  PluginHookEvent,
  PluginHookHandlerSpec,
  PluginHooksSpec,
  PluginManifest,
  PluginMcpServerSpec,
} from "@workspace/shared/plugin";

import {
  assertExistingPathContained,
  PathContainmentError,
  PLUGIN_DATA_TOKEN,
  PLUGIN_ROOT_TOKEN,
  resolveContainedPackagePath,
  resolveStdioCwd,
} from "./path-containment";

export const AIFY_MANIFEST_FILENAME = "aify-plugin.json";
export const AGENT_PLUGIN_MANIFEST_FILENAME = "plugin.json";
export const DEFAULT_MCP_FILENAME = "mcp.json";
export const DEFAULT_HOOKS_FILENAME = "hooks.json";
export const DEFAULT_SKILLS_DIRNAME = "skills";
export const SKILL_FILENAME = "SKILL.md";

/** One Skill loaded from a Plugin directory or standalone local-link Skill directory. */
export interface LoadedPluginSkill {
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly location: string;
  readonly dirPath: string;
  readonly metadata: SkillMetadata;
  readonly diagnostics?: readonly SkillDiagnostic[];
}

/** One MCP Server normalized from a Plugin Manifest or `mcp.json`. */
export interface LoadedPluginMcpServer {
  readonly serverKey: string;
  /** Plugin MCP servers never honor manifest `autoApprove`; always forced false. */
  readonly autoApprove: false;
  /** Plugin MCP servers default to `deferred` exposure in Tool Catalog. */
  readonly exposure: "deferred";
  /** Optional UI recommendation when the manifest declared `exposure: "direct"`. */
  readonly recommendedExposure?: "direct";
  readonly description?: string;
  readonly transport: McpServerTransport;
}

/** Per-component fault isolated so healthy sibling components continue loading. */
export interface PluginComponentDiagnostic {
  readonly componentType: "skill" | "mcp" | "hook";
  readonly componentKey: string;
  readonly message: string;
}

export type PluginLoadFailureCode =
  | "DIRECTORY_NOT_FOUND"
  | "MANIFEST_NOT_FOUND"
  | "MANIFEST_SYNTAX_ERROR"
  | "MANIFEST_VALIDATION_FAILED"
  | "UNSUPPORTED_MANIFEST_VERSION"
  | "UNSUPPORTED_SCHEMA_VERSION"
  | "HOST_VERSION_TOO_LOW"
  | "PATH_CONTAINMENT_VIOLATION"
  | "NO_PHASE1_CAPABILITIES";

export interface LoadPluginDirectoryOptions {
  /** Persistent `${PLUGIN_DATA}` directory assigned to this Install Record. */
  readonly pluginDataDir: string;
  /** Current Aify Zero host SemVer for `minHostVersion` checks. */
  readonly currentHostVersion?: string;
  /** Allow directories containing only a root `SKILL.md` (used by `local-link`). */
  readonly allowStandaloneSkill?: boolean;
}

export type LoadPluginDirectoryResult =
  | {
      readonly ok: true;
      readonly rootPath: string;
      readonly kind: InstallRecordKind;
      readonly format: InstallRecordFormat;
      readonly manifest: PluginManifest;
      readonly skills: readonly LoadedPluginSkill[];
      readonly mcpServers: readonly LoadedPluginMcpServer[];
      readonly hooks: PluginHooksSpec;
      readonly warnings: readonly ManifestWarning[];
      readonly componentDiagnostics: readonly PluginComponentDiagnostic[];
    }
  | {
      readonly ok: false;
      readonly code: PluginLoadFailureCode;
      readonly message: string;
      readonly warnings: readonly ManifestWarning[];
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toSkillMetadata(data: unknown): SkillMetadata {
  if (!isRecord(data)) {
    return {};
  }
  return data;
}

function substitutePlaceholders(
  value: string,
  pluginRootReal: string,
  pluginDataDir: string
): string {
  return value
    .replaceAll(PLUGIN_ROOT_TOKEN, pluginRootReal)
    .replaceAll(PLUGIN_DATA_TOKEN, pluginDataDir);
}

function substituteRecord(
  record: Record<string, string> | undefined,
  pluginRootReal: string,
  pluginDataDir: string
): Record<string, string> {
  if (!record) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(record)) {
    result[key] = substitutePlaceholders(val, pluginRootReal, pluginDataDir);
  }
  return result;
}

function sanitizeStandaloneName(raw: string): string {
  const normalized = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9.-]+/g, "-")
    .replaceAll(/--+/g, "-")
    .replaceAll(/\.\.+/g, ".")
    .replaceAll(/^[.-]+|[.-]+$/g, "")
    .slice(0, 64)
    .replaceAll(/[.-]+$/g, "");
  return isValidPluginName(normalized) ? normalized : "local-skill";
}

function readJsonFile(
  filePath: string
): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    const rawText = readFileSync(filePath, "utf-8");
    return { ok: true, value: JSON.parse(rawText) as unknown };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function parseSkillFile(
  skillFilePath: string,
  fallbackName: string
): { ok: true; skill: LoadedPluginSkill } | { ok: false; message: string } {
  let source: string;
  try {
    source = readFileSync(skillFilePath, "utf-8");
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  const parsedResult = parseSkillSource(source);
  if (!parsedResult) {
    return {
      ok: false,
      message: `Unparsable SKILL.md front matter at "${skillFilePath}".`,
    };
  }

  const { parsed, recovered } = parsedResult;
  const metadata = toSkillMetadata(parsed.data);
  const declaredName = getStringField(metadata.name);
  const name = declaredName ?? fallbackName;
  const description = getStringField(metadata.description) ?? "";

  const diagnostics: SkillDiagnostic[] = [];
  if (recovered) {
    diagnostics.push({ code: "front-matter-recovered" });
  }
  if (declaredName && declaredName !== fallbackName) {
    diagnostics.push({ code: "name-mismatch", detail: fallbackName });
  }
  if (description === "") {
    diagnostics.push({ code: "missing-description" });
  }

  return {
    ok: true,
    skill: {
      name,
      description,
      content: parsed.content,
      location: skillFilePath,
      dirPath: path.dirname(skillFilePath),
      metadata,
      ...(diagnostics.length > 0 ? { diagnostics } : {}),
    },
  };
}

/**
 * Scan `./skills/<name>/SKILL.md` direct child directories only (non-recursive).
 *
 * Throws `PathContainmentError` if any referenced directory or symlink escapes
 * `pluginRootReal`. Malformed individual `SKILL.md` files degrade into
 * `componentDiagnostics` without disabling healthy sibling skills.
 */
function loadSkillsFromRoot(
  pluginRootReal: string,
  skillsField: string | readonly string[] | undefined,
  componentDiagnostics: PluginComponentDiagnostic[]
): LoadedPluginSkill[] {
  const skills: LoadedPluginSkill[] = [];
  const seenLocations = new Set<string>();

  const loadOneSkillDir = (dirPathReal: string) => {
    const skillMdCandidate = path.join(dirPathReal, SKILL_FILENAME);
    let hasSkillMd = false;
    try {
      lstatSync(skillMdCandidate);
      hasSkillMd = true;
    } catch {
      hasSkillMd = false;
    }
    if (!hasSkillMd) {
      return;
    }

    const skillMdReal = assertExistingPathContained(
      pluginRootReal,
      skillMdCandidate
    );
    if (seenLocations.has(skillMdReal)) {
      return;
    }
    seenLocations.add(skillMdReal);

    const dirName = path.basename(dirPathReal);
    const parsed = parseSkillFile(skillMdReal, dirName);
    if (!parsed.ok) {
      componentDiagnostics.push({
        componentType: "skill",
        componentKey: `skill:${dirName}`,
        message: parsed.message,
      });
      return;
    }
    skills.push(parsed.skill);
  };

  const scanSkillsContainer = (containerRef: string, explicit: boolean) => {
    let containerReal: string;
    if (explicit) {
      containerReal = resolveContainedPackagePath(
        pluginRootReal,
        containerRef,
        {
          allowMissing: false,
        }
      );
    } else {
      const candidate = path.join(pluginRootReal, DEFAULT_SKILLS_DIRNAME);
      try {
        lstatSync(candidate);
      } catch {
        return;
      }
      containerReal = assertExistingPathContained(pluginRootReal, candidate);
    }

    // If an explicit entry points directly to a directory with SKILL.md (or SKILL.md itself)
    const stat = lstatSync(containerReal);
    if (stat.isFile()) {
      if (path.basename(containerReal) === SKILL_FILENAME) {
        const dirName = path.basename(path.dirname(containerReal));
        const parsed = parseSkillFile(containerReal, dirName);
        if (!parsed.ok) {
          componentDiagnostics.push({
            componentType: "skill",
            componentKey: `skill:${dirName}`,
            message: parsed.message,
          });
        } else if (!seenLocations.has(containerReal)) {
          seenLocations.add(containerReal);
          skills.push(parsed.skill);
        }
      }
      return;
    }

    if (!stat.isDirectory()) {
      return;
    }

    const directSkillCandidate = path.join(containerReal, SKILL_FILENAME);
    let hasDirectSkill = false;
    try {
      lstatSync(directSkillCandidate);
      hasDirectSkill = true;
    } catch {
      hasDirectSkill = false;
    }
    if (explicit && hasDirectSkill) {
      loadOneSkillDir(containerReal);
      return;
    }

    // Direct child directories only: ./skills/<skill-name>/SKILL.md (non-recursive).
    const entries = readdirSync(containerReal, {
      withFileTypes: true,
    }).toSorted((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childPath = path.join(containerReal, entry.name);
      const childReal = assertExistingPathContained(pluginRootReal, childPath);
      const childStat = lstatSync(childReal);
      if (!childStat.isDirectory()) {
        continue;
      }
      loadOneSkillDir(childReal);
    }
  };

  if (skillsField === undefined) {
    scanSkillsContainer(`./${DEFAULT_SKILLS_DIRNAME}`, false);
  } else if (typeof skillsField === "string") {
    scanSkillsContainer(skillsField, true);
  } else {
    for (const entry of skillsField) {
      scanSkillsContainer(entry, true);
    }
  }

  return skills;
}

function normalizeMcpServerEntry(
  serverKey: string,
  spec: PluginMcpServerSpec,
  pluginRootReal: string,
  pluginDataDir: string
): LoadedPluginMcpServer {
  const recommendedExposure =
    spec.exposure === "direct" ? ("direct" as const) : undefined;

  if (spec.command !== undefined) {
    const resolvedCwd = resolveStdioCwd(
      pluginRootReal,
      pluginDataDir,
      spec.cwd
    );
    const transport: McpServerTransport = {
      type: "stdio",
      command: substitutePlaceholders(
        spec.command,
        pluginRootReal,
        pluginDataDir
      ),
      args: (spec.args ?? []).map((arg) =>
        substitutePlaceholders(arg, pluginRootReal, pluginDataDir)
      ),
      env: substituteRecord(spec.env, pluginRootReal, pluginDataDir),
      ...(resolvedCwd === undefined ? {} : { cwd: resolvedCwd }),
    };

    return {
      serverKey,
      autoApprove: false,
      exposure: "deferred",
      ...(recommendedExposure === undefined ? {} : { recommendedExposure }),
      ...(spec.description === undefined
        ? {}
        : { description: spec.description }),
      transport,
    };
  }

  const remoteType = spec.type === "sse" ? "sse" : "http";
  const resolvedUrl = substitutePlaceholders(
    spec.url ?? "",
    pluginRootReal,
    pluginDataDir
  );
  // Validate URL format after placeholder resolution (allow placeholder templates like ${config.url} as-is until config injection in Slice 3).
  const transport: McpServerTransport = {
    type: remoteType,
    url: resolvedUrl,
    headers: substituteRecord(spec.headers, pluginRootReal, pluginDataDir),
  };

  return {
    serverKey,
    autoApprove: false,
    exposure: "deferred",
    ...(recommendedExposure === undefined ? {} : { recommendedExposure }),
    ...(spec.description === undefined
      ? {}
      : { description: spec.description }),
    transport,
  };
}

function loadMcpFromRoot(
  pluginRootReal: string,
  pluginDataDir: string,
  mcpField: string | Record<string, PluginMcpServerSpec> | undefined,
  componentDiagnostics: PluginComponentDiagnostic[]
): LoadedPluginMcpServer[] {
  let rawEntries: Record<string, unknown> | undefined;

  if (typeof mcpField === "string") {
    const fileReal = resolveContainedPackagePath(pluginRootReal, mcpField, {
      allowMissing: false,
    });
    const parsed = readJsonFile(fileReal);
    if (!parsed.ok) {
      componentDiagnostics.push({
        componentType: "mcp",
        componentKey: `mcp:${mcpField}`,
        message: `Failed to parse MCP config "${mcpField}": ${parsed.message}`,
      });
      return [];
    }
    if (!isRecord(parsed.value)) {
      componentDiagnostics.push({
        componentType: "mcp",
        componentKey: `mcp:${mcpField}`,
        message: `MCP config "${mcpField}" must be a JSON object.`,
      });
      return [];
    }
    rawEntries = isRecord(parsed.value.mcpServers)
      ? parsed.value.mcpServers
      : parsed.value;
  } else if (mcpField !== undefined) {
    rawEntries = mcpField;
  } else {
    const defaultCandidate = path.join(pluginRootReal, DEFAULT_MCP_FILENAME);
    let exists = false;
    try {
      lstatSync(defaultCandidate);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) {
      return [];
    }
    const fileReal = assertExistingPathContained(
      pluginRootReal,
      defaultCandidate
    );
    const parsed = readJsonFile(fileReal);
    if (!parsed.ok) {
      componentDiagnostics.push({
        componentType: "mcp",
        componentKey: `mcp:${DEFAULT_MCP_FILENAME}`,
        message: `Failed to parse ${DEFAULT_MCP_FILENAME}: ${parsed.message}`,
      });
      return [];
    }
    if (!isRecord(parsed.value)) {
      componentDiagnostics.push({
        componentType: "mcp",
        componentKey: `mcp:${DEFAULT_MCP_FILENAME}`,
        message: `${DEFAULT_MCP_FILENAME} must be a JSON object.`,
      });
      return [];
    }
    rawEntries = isRecord(parsed.value.mcpServers)
      ? parsed.value.mcpServers
      : parsed.value;
  }

  const servers: LoadedPluginMcpServer[] = [];
  for (const [serverKey, entry] of Object.entries(rawEntries)) {
    if (serverKey === "$schema") {
      continue;
    }
    const validated = pluginMcpServerSpecSchema.safeParse(entry);
    if (!validated.success) {
      componentDiagnostics.push({
        componentType: "mcp",
        componentKey: `mcp:${serverKey}`,
        message: validated.error.issues.map((i) => i.message).join("; "),
      });
      continue;
    }

    // Path containment violations on stdio cwd propagate as package errors.
    servers.push(
      normalizeMcpServerEntry(
        serverKey,
        validated.data,
        pluginRootReal,
        pluginDataDir
      )
    );
  }

  return servers;
}

function normalizeRawHookEntry(
  raw: unknown
):
  | { ok: true; handler: PluginHookHandlerSpec }
  | { ok: false; message: string } {
  if (!isRecord(raw)) {
    return { ok: false, message: "Hook entry must be an object." };
  }
  const normalized: Record<string, unknown> = { ...raw };
  // agent-plugins.org uses `timeout` in seconds; convert to `timeoutMs` when absent.
  if (
    typeof raw.timeout === "number" &&
    raw.timeout > 0 &&
    raw.timeoutMs === undefined
  ) {
    normalized.timeoutMs = Math.min(Math.round(raw.timeout * 1000), 120_000);
    delete normalized.timeout;
  }

  const parsed = pluginHookHandlerSpecSchema.safeParse(normalized);
  if (!parsed.success) {
    return {
      ok: false,
      message: parsed.error.issues.map((i) => i.message).join("; "),
    };
  }
  return { ok: true, handler: parsed.data };
}

function loadHooksFromRoot(
  pluginRootReal: string,
  pluginDataDir: string,
  hooksField: string | PluginHooksSpec | undefined,
  componentDiagnostics: PluginComponentDiagnostic[]
): PluginHooksSpec {
  let rawEvents: Record<string, unknown> | undefined;

  if (typeof hooksField === "string") {
    const fileReal = resolveContainedPackagePath(pluginRootReal, hooksField, {
      allowMissing: false,
    });
    const parsed = readJsonFile(fileReal);
    if (!parsed.ok) {
      componentDiagnostics.push({
        componentType: "hook",
        componentKey: `hook:${hooksField}`,
        message: `Failed to parse hooks file "${hooksField}": ${parsed.message}`,
      });
      return {};
    }
    if (!isRecord(parsed.value)) {
      componentDiagnostics.push({
        componentType: "hook",
        componentKey: `hook:${hooksField}`,
        message: `Hooks file "${hooksField}" must be a JSON object.`,
      });
      return {};
    }
    rawEvents = isRecord(parsed.value.hooks)
      ? parsed.value.hooks
      : parsed.value;
  } else if (hooksField !== undefined) {
    rawEvents = hooksField as Record<string, unknown>;
  } else {
    const defaultCandidate = path.join(pluginRootReal, DEFAULT_HOOKS_FILENAME);
    let exists = false;
    try {
      lstatSync(defaultCandidate);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) {
      return {};
    }
    const fileReal = assertExistingPathContained(
      pluginRootReal,
      defaultCandidate
    );
    const parsed = readJsonFile(fileReal);
    if (!parsed.ok) {
      componentDiagnostics.push({
        componentType: "hook",
        componentKey: `hook:${DEFAULT_HOOKS_FILENAME}`,
        message: `Failed to parse ${DEFAULT_HOOKS_FILENAME}: ${parsed.message}`,
      });
      return {};
    }
    if (!isRecord(parsed.value)) {
      componentDiagnostics.push({
        componentType: "hook",
        componentKey: `hook:${DEFAULT_HOOKS_FILENAME}`,
        message: `${DEFAULT_HOOKS_FILENAME} must be a JSON object.`,
      });
      return {};
    }
    rawEvents = isRecord(parsed.value.hooks)
      ? parsed.value.hooks
      : parsed.value;
  }

  const hooks: Record<string, PluginHookHandlerSpec[]> = {};
  for (const [eventName, list] of Object.entries(rawEvents)) {
    if (eventName === "$schema") {
      continue;
    }
    const parsedEvent = pluginHookEventSchema.safeParse(eventName);
    if (!parsedEvent.success) {
      componentDiagnostics.push({
        componentType: "hook",
        componentKey: `hook:${eventName}`,
        message: `Unknown Plugin Hook lifecycle event "${eventName}".`,
      });
      continue;
    }
    if (!Array.isArray(list)) {
      componentDiagnostics.push({
        componentType: "hook",
        componentKey: `hook:${eventName}`,
        message: `Hook event "${eventName}" must map to an array of handlers.`,
      });
      continue;
    }

    const validHandlers: PluginHookHandlerSpec[] = [];
    for (let idx = 0; idx < list.length; idx += 1) {
      const normalized = normalizeRawHookEntry(list[idx]);
      if (!normalized.ok) {
        componentDiagnostics.push({
          componentType: "hook",
          componentKey: `hook:${eventName}[${idx}]`,
          message: normalized.message,
        });
        continue;
      }

      const { handler } = normalized;
      const resolvedCwd = resolveStdioCwd(
        pluginRootReal,
        pluginDataDir,
        handler.cwd
      );
      validHandlers.push({
        ...handler,
        command: substitutePlaceholders(
          handler.command,
          pluginRootReal,
          pluginDataDir
        ),
        ...(handler.args === undefined
          ? {}
          : {
              args: handler.args.map((arg) =>
                substitutePlaceholders(arg, pluginRootReal, pluginDataDir)
              ),
            }),
        ...(handler.env === undefined
          ? {}
          : {
              env: substituteRecord(handler.env, pluginRootReal, pluginDataDir),
            }),
        ...(resolvedCwd === undefined ? {} : { cwd: resolvedCwd }),
      });
    }

    if (validHandlers.length > 0) {
      hooks[parsedEvent.data] = validHandlers;
    }
  }

  return hooks as Partial<Record<PluginHookEvent, PluginHookHandlerSpec[]>>;
}

function validateReservedPhase2Paths(
  pluginRootReal: string,
  manifest: PluginManifest
): void {
  for (const theme of manifest.themes ?? []) {
    resolveContainedPackagePath(pluginRootReal, theme.file, {
      allowMissing: true,
    });
  }

  const checkUiEntry = (entry: string) => {
    if (entry.startsWith("ui://")) {
      return;
    }
    resolveContainedPackagePath(pluginRootReal, entry, {
      allowMissing: true,
    });
  };

  for (const view of manifest.ui?.toolViews ?? []) {
    checkUiEntry(view.entry);
  }
  for (const tab of manifest.ui?.panelTabs ?? []) {
    checkUiEntry(tab.entry);
  }
  for (const page of manifest.ui?.pages ?? []) {
    checkUiEntry(page.entry);
  }

  for (const botTpl of manifest.templates?.bots ?? []) {
    if (typeof botTpl === "string") {
      resolveContainedPackagePath(pluginRootReal, botTpl, {
        allowMissing: true,
      });
    } else if (typeof botTpl.avatar === "string") {
      resolveContainedPackagePath(pluginRootReal, botTpl.avatar, {
        allowMissing: true,
      });
    }
  }

  for (const autoTpl of manifest.templates?.automations ?? []) {
    if (typeof autoTpl === "string") {
      resolveContainedPackagePath(pluginRootReal, autoTpl, {
        allowMissing: true,
      });
    }
  }
}

function countHooks(hooks: PluginHooksSpec): number {
  return Object.values(hooks).reduce(
    (sum, handlers) => sum + (handlers?.length ?? 0),
    0
  );
}

/**
 * Load, validate, and normalize a Plugin directory (or standalone Skill directory)
 * from disk with strict path containment and single-component fault isolation.
 */
export function loadPluginDirectory(
  dirPath: string,
  options: LoadPluginDirectoryOptions
): LoadPluginDirectoryResult {
  const warnings: ManifestWarning[] = [];

  if (!existsSync(dirPath)) {
    return {
      ok: false,
      code: "DIRECTORY_NOT_FOUND",
      message: `Plugin directory does not exist: "${dirPath}".`,
      warnings,
    };
  }

  let pluginRootReal: string;
  try {
    pluginRootReal = realpathSync(dirPath);
    if (!lstatSync(pluginRootReal).isDirectory()) {
      return {
        ok: false,
        code: "DIRECTORY_NOT_FOUND",
        message: `Plugin path is not a directory: "${dirPath}".`,
        warnings,
      };
    }
  } catch (error) {
    return {
      ok: false,
      code: "DIRECTORY_NOT_FOUND",
      message: error instanceof Error ? error.message : String(error),
      warnings,
    };
  }

  const aifyCandidate = path.join(pluginRootReal, AIFY_MANIFEST_FILENAME);
  const agentPluginCandidate = path.join(
    pluginRootReal,
    AGENT_PLUGIN_MANIFEST_FILENAME
  );
  const rootSkillCandidate = path.join(pluginRootReal, SKILL_FILENAME);

  const hasAifyManifest = (() => {
    try {
      lstatSync(aifyCandidate);
      return true;
    } catch {
      return false;
    }
  })();
  const hasAgentPluginManifest = (() => {
    try {
      lstatSync(agentPluginCandidate);
      return true;
    } catch {
      return false;
    }
  })();
  const hasRootSkill = (() => {
    try {
      lstatSync(rootSkillCandidate);
      return true;
    } catch {
      return false;
    }
  })();

  try {
    let format: InstallRecordFormat;
    const kind: InstallRecordKind = "plugin";
    let manifest: PluginManifest;

    if (hasAifyManifest) {
      const manifestReal = assertExistingPathContained(
        pluginRootReal,
        aifyCandidate
      );
      const rawJson = readJsonFile(manifestReal);
      if (!rawJson.ok) {
        return {
          ok: false,
          code: "MANIFEST_SYNTAX_ERROR",
          message: `Invalid JSON in ${AIFY_MANIFEST_FILENAME}: ${rawJson.message}`,
          warnings,
        };
      }
      const validated = validateAifyPluginManifest(rawJson.value, {
        currentHostVersion: options.currentHostVersion ?? DEFAULT_HOST_VERSION,
      });
      warnings.push(...validated.warnings);
      if (!validated.ok) {
        const [first] = validated.errors;
        const code: PluginLoadFailureCode =
          first?.code === "UNSUPPORTED_MANIFEST_VERSION"
            ? "UNSUPPORTED_MANIFEST_VERSION"
            : first?.code === "HOST_VERSION_TOO_LOW"
              ? "HOST_VERSION_TOO_LOW"
              : "MANIFEST_VALIDATION_FAILED";
        return {
          ok: false,
          code,
          message: validated.errors.map((e) => e.message).join("; "),
          warnings,
        };
      }
      format = "aify-native";
      ({ manifest } = validated);
    } else if (hasAgentPluginManifest) {
      const manifestReal = assertExistingPathContained(
        pluginRootReal,
        agentPluginCandidate
      );
      const rawJson = readJsonFile(manifestReal);
      if (!rawJson.ok) {
        return {
          ok: false,
          code: "MANIFEST_SYNTAX_ERROR",
          message: `Invalid JSON in ${AGENT_PLUGIN_MANIFEST_FILENAME}: ${rawJson.message}`,
          warnings,
        };
      }
      const validated = validateAgentPluginManifest(rawJson.value);
      warnings.push(...validated.warnings);
      if (!validated.ok) {
        const [first] = validated.errors;
        const code: PluginLoadFailureCode =
          first?.code === "UNSUPPORTED_SCHEMA_VERSION"
            ? "UNSUPPORTED_SCHEMA_VERSION"
            : "MANIFEST_VALIDATION_FAILED";
        return {
          ok: false,
          code,
          message: validated.errors.map((e) => e.message).join("; "),
          warnings,
        };
      }
      format = "agent-plugins";
      ({ manifest } = validated);
    } else if (options.allowStandaloneSkill && hasRootSkill) {
      const skillReal = assertExistingPathContained(
        pluginRootReal,
        rootSkillCandidate
      );
      const dirName = path.basename(pluginRootReal);
      const parsed = parseSkillFile(skillReal, dirName);
      if (!parsed.ok) {
        return {
          ok: false,
          code: "MANIFEST_SYNTAX_ERROR",
          message: parsed.message,
          warnings,
        };
      }
      const normalizedName = sanitizeStandaloneName(parsed.skill.name);
      return {
        ok: true,
        rootPath: pluginRootReal,
        kind: "skill",
        format: "standalone",
        manifest: {
          manifestVersion: 1,
          name: normalizedName,
          version: "0.0.0",
          ...(parsed.skill.description
            ? { description: parsed.skill.description }
            : {}),
        },
        skills: [parsed.skill],
        mcpServers: [],
        hooks: {},
        warnings,
        componentDiagnostics: [],
      };
    } else {
      return {
        ok: false,
        code: "MANIFEST_NOT_FOUND",
        message: `Directory "${dirPath}" contains no ${AIFY_MANIFEST_FILENAME}, ${AGENT_PLUGIN_MANIFEST_FILENAME}, or root ${SKILL_FILENAME}.`,
        warnings,
      };
    }

    validateReservedPhase2Paths(pluginRootReal, manifest);

    const componentDiagnostics: PluginComponentDiagnostic[] = [];
    const skills = loadSkillsFromRoot(
      pluginRootReal,
      manifest.skills,
      componentDiagnostics
    );
    const mcpServers = loadMcpFromRoot(
      pluginRootReal,
      options.pluginDataDir,
      manifest.mcp,
      componentDiagnostics
    );
    const hooks = loadHooksFromRoot(
      pluginRootReal,
      options.pluginDataDir,
      manifest.hooks,
      componentDiagnostics
    );

    const hasRunnable = hasPhase1RunnableCapabilities(manifest, {
      skillCount: skills.length,
      mcpCount: mcpServers.length,
      hookCount: countHooks(hooks),
    });

    if (!hasRunnable && componentDiagnostics.length === 0) {
      return {
        ok: false,
        code: "NO_PHASE1_CAPABILITIES",
        message: `Plugin "${manifest.name}" declares no Phase 1 runnable capabilities (skills, mcp, hooks, or registryDependencies). Phase 2 declarations and hostModules alone cannot be installed in Phase 1.`,
        warnings,
      };
    }

    return {
      ok: true,
      rootPath: pluginRootReal,
      kind,
      format,
      manifest,
      skills,
      mcpServers,
      hooks,
      warnings,
      componentDiagnostics,
    };
  } catch (error) {
    if (error instanceof PathContainmentError) {
      return {
        ok: false,
        code: "PATH_CONTAINMENT_VIOLATION",
        message: error.message,
        warnings,
      };
    }
    throw error;
  }
}
