import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import path from "node:path";

import type { McpAuth, McpServerTransport } from "@workspace/agent";
import { parseSkillDocument } from "@workspace/agent/skill";
import type { SkillDiagnostic, SkillMetadata } from "@workspace/agent/skill";
import {
  countPluginHooks,
  DEFAULT_HOST_VERSION,
  hasPhase1RunnableCapabilities,
  isPackageRelativePath,
  isValidPluginName,
  pluginHookEventSchema,
  pluginHookHandlerSpecSchema,
  pluginMcpServerSpecSchema,
  standaloneMcpDescriptorSchema,
  validateAgentPluginManifest,
  validateAifyPluginManifest,
} from "@workspace/shared/plugin";
import type {
  InstallRecordFormat,
  InstallRecordKind,
  ManifestValidationError,
  ManifestWarning,
  PluginHookEvent,
  PluginHookHandlerSpec,
  PluginHooksSpec,
  PluginManifest,
  PluginMcpServerSpec,
} from "@workspace/shared/plugin";

import {
  assertExistingPathContained,
  isWithinRoot,
  lstatExists,
  PathContainmentError,
  PLUGIN_DATA_TOKEN,
  PLUGIN_ROOT_TOKEN,
  resolveContainedPackagePath,
  resolveStdioCwd,
} from "./path-containment";
import type { PluginPathContext } from "./path-containment";

export const AIFY_MANIFEST_FILENAME = "aify-plugin.json";
export const AGENT_PLUGIN_MANIFEST_FILENAME = "plugin.json";
export const DEFAULT_MCP_FILENAME = "mcp.json";
export const DEFAULT_HOOKS_FILENAME = "hooks.json";
export const DEFAULT_SKILLS_DIRNAME = "skills";
export const SKILL_FILENAME = "SKILL.md";
export const STANDALONE_MCP_FILENAME = "aify-standalone-mcp.json";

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
  readonly auth?: McpAuth;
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
  | "FILESYSTEM_ERROR"
  | "NO_PHASE1_CAPABILITIES";

/** One Skill location to monitor; a failed load may carry tentative in-root candidates. */
export interface PluginSkillWatchTarget {
  readonly path: string;
  /** True when the path is one Skill (its directory or its `SKILL.md` file). */
  readonly singleSkill: boolean;
}

/** Watch targets for one package, including tentative in-root candidates on failed loads. */
export interface PluginWatchPaths {
  readonly skills: readonly PluginSkillWatchTarget[];
  readonly files: readonly string[];
}

export interface LoadPluginDirectoryOptions {
  /** Persistent `${PLUGIN_DATA}` directory assigned to this Install Record. */
  readonly pluginDataDir: string;
  /** Current Aify Zero host SemVer for `minHostVersion` checks. */
  readonly currentHostVersion?: string;
  /** Allow directories containing only a root `SKILL.md` (used by `local-link` and standalone Skill installs). */
  readonly allowStandaloneSkill?: boolean;
  /** Fallback Skill name for `managed-copy` standalone Skills whose revision folder is `rev-<hash>`. */
  readonly standaloneSkillFallbackName?: string;
  /** Allow directories containing a root `aify-standalone-mcp.json` (used by standalone MCP Server installs). */
  readonly allowStandaloneMcp?: boolean;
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
      readonly watchPaths: PluginWatchPaths;
    }
  | {
      readonly ok: false;
      readonly code: PluginLoadFailureCode;
      readonly message: string;
      readonly warnings: readonly ManifestWarning[];
      readonly watchPaths?: PluginWatchPaths;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function substitutePlaceholders(value: string, ctx: PluginPathContext): string {
  return value
    .replaceAll(PLUGIN_ROOT_TOKEN, ctx.rootReal)
    .replaceAll(PLUGIN_DATA_TOKEN, ctx.dataDir);
}

function tentativeWatchPath(
  pluginRootReal: string,
  ref: string
): string | null {
  try {
    return resolveContainedPackagePath(pluginRootReal, ref, {
      allowMissing: true,
    });
  } catch {
    if (!isPackageRelativePath(ref)) {
      return null;
    }
    const candidate = path.resolve(pluginRootReal, ref);
    return isWithinRoot(pluginRootReal, candidate) ? candidate : null;
  }
}

function substituteRecord(
  record: Record<string, string> | undefined,
  ctx: PluginPathContext
): Record<string, string> {
  if (!record) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(record)) {
    result[key] = substitutePlaceholders(val, ctx);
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

  const document = parseSkillDocument(source, fallbackName);
  if (!document) {
    return {
      ok: false,
      message: `Unparsable SKILL.md front matter at "${skillFilePath}".`,
    };
  }

  return {
    ok: true,
    skill: {
      name: document.name,
      description: document.description,
      content: document.content,
      location: skillFilePath,
      dirPath: path.dirname(skillFilePath),
      metadata: document.metadata,
      ...(document.diagnostics === undefined
        ? {}
        : { diagnostics: document.diagnostics }),
    },
  };
}

function loadJsonComponentMap(input: {
  readonly pluginRootReal: string;
  readonly componentType: "mcp" | "hook";
  readonly inlineMap: Record<string, unknown> | undefined;
  readonly fileRef: string | undefined;
  readonly defaultFilename: string;
  readonly wrapperKey: string;
  readonly componentDiagnostics: PluginComponentDiagnostic[];
  readonly onWatchFile: (filePath: string) => void;
}): Record<string, unknown> | undefined {
  if (input.inlineMap !== undefined) {
    const unwrapped = input.inlineMap[input.wrapperKey];
    return isRecord(unwrapped) ? unwrapped : input.inlineMap;
  }

  let fileReal: string;
  let label: string;

  if (input.fileRef !== undefined) {
    try {
      fileReal = resolveContainedPackagePath(
        input.pluginRootReal,
        input.fileRef,
        {
          allowMissing: false,
        }
      );
    } catch (error) {
      const tentative = tentativeWatchPath(input.pluginRootReal, input.fileRef);
      if (tentative !== null) {
        input.onWatchFile(tentative);
      }
      throw error;
    }
    input.onWatchFile(fileReal);
    label = input.fileRef;
  } else {
    const defaultCandidate = path.join(
      input.pluginRootReal,
      input.defaultFilename
    );
    input.onWatchFile(defaultCandidate);
    if (!lstatExists(defaultCandidate)) {
      return undefined;
    }
    fileReal = assertExistingPathContained(
      input.pluginRootReal,
      defaultCandidate
    );
    label = input.defaultFilename;
  }

  const parsed = readJsonFile(fileReal);
  if (!parsed.ok) {
    input.componentDiagnostics.push({
      componentType: input.componentType,
      componentKey: `${input.componentType}:${label}`,
      message: `Failed to parse "${label}": ${parsed.message}`,
    });
    return undefined;
  }
  if (!isRecord(parsed.value)) {
    input.componentDiagnostics.push({
      componentType: input.componentType,
      componentKey: `${input.componentType}:${label}`,
      message: `"${label}" must be a JSON object.`,
    });
    return undefined;
  }

  const wrapped = parsed.value[input.wrapperKey];
  return isRecord(wrapped) ? wrapped : parsed.value;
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
  componentDiagnostics: PluginComponentDiagnostic[],
  watchTargets: PluginSkillWatchTarget[]
): LoadedPluginSkill[] {
  const skills: LoadedPluginSkill[] = [];
  const seenLocations = new Set<string>();

  const loadOneSkillDir = (dirPathReal: string) => {
    const skillMdCandidate = path.join(dirPathReal, SKILL_FILENAME);
    if (!lstatExists(skillMdCandidate)) {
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
      try {
        containerReal = resolveContainedPackagePath(
          pluginRootReal,
          containerRef,
          {
            allowMissing: false,
          }
        );
      } catch (error) {
        const tentative = tentativeWatchPath(pluginRootReal, containerRef);
        if (tentative !== null) {
          watchTargets.push({ path: tentative, singleSkill: false });
        }
        throw error;
      }
    } else {
      const candidate = path.join(pluginRootReal, DEFAULT_SKILLS_DIRNAME);
      watchTargets.push({ path: candidate, singleSkill: false });
      if (!lstatExists(candidate)) {
        return;
      }
      containerReal = assertExistingPathContained(pluginRootReal, candidate);
    }

    const stat = lstatSync(containerReal);
    if (stat.isFile()) {
      watchTargets.push({
        path: containerReal,
        singleSkill: path.basename(containerReal) === SKILL_FILENAME,
      });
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

    const singleSkill =
      explicit && lstatExists(path.join(containerReal, SKILL_FILENAME));
    watchTargets.push({ path: containerReal, singleSkill });
    if (singleSkill) {
      loadOneSkillDir(containerReal);
      return;
    }

    const entries = readdirSync(containerReal, {
      withFileTypes: true,
    }).toSorted((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childPath = path.join(containerReal, entry.name);
      const childReal = assertExistingPathContained(pluginRootReal, childPath);
      if (!lstatSync(childReal).isDirectory()) {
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
  ctx: PluginPathContext
): LoadedPluginMcpServer {
  const recommendedExposure =
    spec.exposure === "direct" ? ("direct" as const) : undefined;

  if (spec.command !== undefined) {
    const resolvedCwd = resolveStdioCwd(ctx, spec.cwd);
    const transport: McpServerTransport = {
      type: "stdio",
      command: substitutePlaceholders(spec.command, ctx),
      args: (spec.args ?? []).map((arg) => substitutePlaceholders(arg, ctx)),
      env: substituteRecord(spec.env, ctx),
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
  const transport: McpServerTransport = {
    type: remoteType,
    url: substitutePlaceholders(spec.url ?? "", ctx),
    headers: substituteRecord(spec.headers, ctx),
  };

  return {
    serverKey,
    autoApprove: false,
    exposure: "deferred",
    ...(recommendedExposure === undefined ? {} : { recommendedExposure }),
    ...(spec.auth === undefined ? {} : { auth: spec.auth }),
    ...(spec.description === undefined
      ? {}
      : { description: spec.description }),
    transport,
  };
}

function loadMcpFromRoot(
  ctx: PluginPathContext,
  mcpField: string | Record<string, PluginMcpServerSpec> | undefined,
  rawInlineMcp: Record<string, unknown> | undefined,
  componentDiagnostics: PluginComponentDiagnostic[],
  onWatchFile: (filePath: string) => void
): LoadedPluginMcpServer[] {
  const rawEntries = loadJsonComponentMap({
    pluginRootReal: ctx.rootReal,
    componentType: "mcp",
    inlineMap:
      rawInlineMcp ?? (typeof mcpField === "object" ? mcpField : undefined),
    fileRef: typeof mcpField === "string" ? mcpField : undefined,
    defaultFilename: DEFAULT_MCP_FILENAME,
    wrapperKey: "mcpServers",
    componentDiagnostics,
    onWatchFile,
  });
  if (!rawEntries) {
    return [];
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

    servers.push(normalizeMcpServerEntry(serverKey, validated.data, ctx));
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
  ctx: PluginPathContext,
  hooksField: string | PluginHooksSpec | undefined,
  rawInlineHooks: Record<string, unknown> | undefined,
  componentDiagnostics: PluginComponentDiagnostic[],
  onWatchFile: (filePath: string) => void
): PluginHooksSpec {
  const rawEvents = loadJsonComponentMap({
    pluginRootReal: ctx.rootReal,
    componentType: "hook",
    inlineMap:
      rawInlineHooks ??
      (typeof hooksField === "object"
        ? (hooksField as Record<string, unknown>)
        : undefined),
    fileRef: typeof hooksField === "string" ? hooksField : undefined,
    defaultFilename: DEFAULT_HOOKS_FILENAME,
    wrapperKey: "hooks",
    componentDiagnostics,
    onWatchFile,
  });
  if (!rawEvents) {
    return {};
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
      const resolvedCwd = resolveStdioCwd(ctx, handler.cwd);
      validHandlers.push({
        ...handler,
        command: substitutePlaceholders(handler.command, ctx),
        ...(handler.args === undefined
          ? {}
          : {
              args: handler.args.map((arg) => substitutePlaceholders(arg, ctx)),
            }),
        ...(handler.env === undefined
          ? {}
          : { env: substituteRecord(handler.env, ctx) }),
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
  for (const viewer of manifest.ui?.fileViewers ?? []) {
    checkUiEntry(viewer.entry);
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

function buildWatchPaths(
  skillTargets: readonly PluginSkillWatchTarget[],
  fileTargets: ReadonlySet<string>
): PluginWatchPaths {
  const skills = new Map<string, PluginSkillWatchTarget>();
  for (const target of skillTargets) {
    skills.set(target.path, target);
  }
  return {
    skills: [...skills.values()].toSorted((a, b) =>
      a.path.localeCompare(b.path)
    ),
    files: [...fileTargets].toSorted(),
  };
}

function isFilesystemError(
  error: unknown
): error is Error & { readonly code: string } {
  if (!(error instanceof Error)) {
    return false;
  }
  const { code } = error as NodeJS.ErrnoException;
  return typeof code === "string" && /^E[A-Z0-9]+$/u.test(code);
}

function hasPathContainmentIssue(
  errors: readonly ManifestValidationError[]
): boolean {
  return errors.some(
    (err) =>
      err.message.includes('start with "./"') ||
      err.message.includes("package-relative")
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

  const ctx: PluginPathContext = {
    rootReal: pluginRootReal,
    dataDir: options.pluginDataDir,
  };

  const aifyCandidate = path.join(pluginRootReal, AIFY_MANIFEST_FILENAME);
  const agentPluginCandidate = path.join(
    pluginRootReal,
    AGENT_PLUGIN_MANIFEST_FILENAME
  );
  const rootSkillCandidate = path.join(pluginRootReal, SKILL_FILENAME);
  const standaloneMcpCandidate = path.join(
    pluginRootReal,
    STANDALONE_MCP_FILENAME
  );
  const watchSkillTargets: PluginSkillWatchTarget[] = [];
  const watchFileTargets = new Set<string>();
  const collectWatchFile = (filePath: string) => {
    watchFileTargets.add(filePath);
  };
  const partialWatchPaths = (): PluginWatchPaths | undefined =>
    watchSkillTargets.length === 0 && watchFileTargets.size === 0
      ? undefined
      : buildWatchPaths(watchSkillTargets, watchFileTargets);

  try {
    let format: InstallRecordFormat;
    const kind: InstallRecordKind = "plugin";
    let manifest: PluginManifest;
    let rawInlineMcp: Record<string, unknown> | undefined;
    let rawInlineHooks: Record<string, unknown> | undefined;
    let allowHooksDiscovery = true;

    if (lstatExists(aifyCandidate)) {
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
        isolateInlineComponents: true,
      });
      warnings.push(...validated.warnings);
      if (!validated.ok) {
        const [first] = validated.errors;
        const code: PluginLoadFailureCode =
          first?.code === "UNSUPPORTED_MANIFEST_VERSION"
            ? "UNSUPPORTED_MANIFEST_VERSION"
            : first?.code === "HOST_VERSION_TOO_LOW"
              ? "HOST_VERSION_TOO_LOW"
              : hasPathContainmentIssue(validated.errors)
                ? "PATH_CONTAINMENT_VIOLATION"
                : "MANIFEST_VALIDATION_FAILED";
        return {
          ok: false,
          code,
          message: validated.errors.map((e) => e.message).join("; "),
          warnings,
        };
      }
      format = "aify-native";
      ({ manifest, rawInlineMcp, rawInlineHooks } = validated);
    } else if (lstatExists(agentPluginCandidate)) {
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
      const validated = validateAgentPluginManifest(rawJson.value, {
        isolateInlineComponents: true,
      });
      warnings.push(...validated.warnings);
      if (!validated.ok) {
        const [first] = validated.errors;
        const code: PluginLoadFailureCode =
          first?.code === "UNSUPPORTED_SCHEMA_VERSION"
            ? "UNSUPPORTED_SCHEMA_VERSION"
            : hasPathContainmentIssue(validated.errors)
              ? "PATH_CONTAINMENT_VIOLATION"
              : "MANIFEST_VALIDATION_FAILED";
        return {
          ok: false,
          code,
          message: validated.errors.map((e) => e.message).join("; "),
          warnings,
        };
      }
      format = "agent-plugins";
      allowHooksDiscovery = validated.schemaVersion === "1.1.0";
      ({ manifest, rawInlineMcp, rawInlineHooks } = validated);
    } else if (
      options.allowStandaloneSkill &&
      lstatExists(rootSkillCandidate)
    ) {
      const skillReal = assertExistingPathContained(
        pluginRootReal,
        rootSkillCandidate
      );
      const dirName =
        options.standaloneSkillFallbackName ?? path.basename(pluginRootReal);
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
        watchPaths: { skills: [], files: [] },
      };
    } else if (
      options.allowStandaloneMcp &&
      lstatExists(standaloneMcpCandidate)
    ) {
      const mcpReal = assertExistingPathContained(
        pluginRootReal,
        standaloneMcpCandidate
      );
      const rawJson = readJsonFile(mcpReal);
      if (!rawJson.ok) {
        return {
          ok: false,
          code: "MANIFEST_SYNTAX_ERROR",
          message: `Invalid JSON in ${STANDALONE_MCP_FILENAME}: ${rawJson.message}`,
          warnings,
        };
      }
      const parsed = standaloneMcpDescriptorSchema.safeParse(rawJson.value);
      if (!parsed.success) {
        return {
          ok: false,
          code: "MANIFEST_VALIDATION_FAILED",
          message: parsed.error.issues.map((i) => i.message).join("; "),
          warnings,
        };
      }
      const descriptor = parsed.data;
      const normalizedName = sanitizeStandaloneName(descriptor.name);
      const server = normalizeMcpServerEntry(
        normalizedName,
        descriptor.transport,
        ctx
      );
      return {
        ok: true,
        rootPath: pluginRootReal,
        kind: "mcp-server",
        format: "standalone",
        manifest: {
          manifestVersion: 1,
          name: normalizedName,
          version: descriptor.version,
          ...(descriptor.description
            ? { description: descriptor.description }
            : {}),
          ...(descriptor.config ? { config: descriptor.config } : {}),
        },
        skills: [],
        mcpServers: [server],
        hooks: {},
        warnings,
        componentDiagnostics: [],
        watchPaths: { skills: [], files: [] },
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
      componentDiagnostics,
      watchSkillTargets
    );
    const mcpServers = loadMcpFromRoot(
      ctx,
      manifest.mcp,
      rawInlineMcp,
      componentDiagnostics,
      collectWatchFile
    );
    const hooks = allowHooksDiscovery
      ? loadHooksFromRoot(
          ctx,
          manifest.hooks,
          rawInlineHooks,
          componentDiagnostics,
          collectWatchFile
        )
      : {};

    const hasRunnable = hasPhase1RunnableCapabilities(manifest, {
      skillCount: skills.length,
      mcpCount: mcpServers.length,
      hookCount: countPluginHooks(hooks),
    });
    const watchPaths = buildWatchPaths(watchSkillTargets, watchFileTargets);

    if (!hasRunnable && componentDiagnostics.length === 0) {
      return {
        ok: false,
        code: "NO_PHASE1_CAPABILITIES",
        message: `Plugin "${manifest.name}" declares no supported capabilities (Skills, MCP Servers, Plugin Hooks, or registry dependencies).`,
        warnings,
        watchPaths,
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
      watchPaths,
    };
  } catch (error) {
    const watchPaths = partialWatchPaths();
    if (error instanceof PathContainmentError) {
      return {
        ok: false,
        code: "PATH_CONTAINMENT_VIOLATION",
        message: error.message,
        warnings,
        ...(watchPaths === undefined ? {} : { watchPaths }),
      };
    }
    if (isFilesystemError(error)) {
      return {
        ok: false,
        code: "FILESYSTEM_ERROR",
        message: `Filesystem error while loading Plugin: ${error.message}`,
        warnings,
        ...(watchPaths === undefined ? {} : { watchPaths }),
      };
    }
    throw error;
  }
}
