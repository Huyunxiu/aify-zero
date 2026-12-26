import type { ApprovalPolicy } from "@workspace/agent-client";
import type { ExecResult } from "@workspace/sandbox";
import { logger } from "@workspace/shared/logger";
import {
  isFailClosedPluginHook,
  PLUGIN_HOOK_EXTENSION_ID,
} from "@workspace/shared/plugin";
import type {
  CapabilityScope,
  PluginHookDecision,
  PluginHookEscapeAction,
  PluginHookEvent,
  PluginHookGuardFailure,
  PluginHookHandlerSpec,
  PluginHookMatcher,
  PluginHookRuntimeStatus,
  PluginHookStdinPayload,
  PluginHookWarning,
  ToolProfile,
} from "@workspace/shared/plugin";

import type {
  PostToolCallResult,
  PreToolCallResult,
  SessionStartHookEvent,
  SessionStartHookResult,
  ToolCallHookEvent,
  ToolEndEvent,
  TurnEndEvent,
  UserPromptHookEvent,
  UserPromptHookResult,
} from "../../hooks-manager";
import type { SessionKind } from "../../storage/types";
import { Capabilities } from "../capabilities";
import { Extension } from "../types";
import type { ExtensionAPI } from "../types";

export { PLUGIN_HOOK_EXTENSION_ID };

const DEFAULT_HOOK_TIMEOUT_MS = 30_000;
const MAX_HOOK_TIMEOUT_MS = 120_000;
const STDIN_FIELD_LIMIT_BYTES = 64 * 1024;
const STDIO_LIMIT_BYTES = 64 * 1024;
const SESSION_START_CONTEXT_LIMIT_BYTES = 8 * 1024;
const TURN_HOOK_CONTEXT_LIMIT_BYTES = 4 * 1024;
const COMBINED_EVENT_CONTEXT_LIMIT_BYTES = 16 * 1024;
const MAX_CONSECUTIVE_FAILURES_BEFORE_MUTE = 3;

const TRUNCATION_MARKER = "\n[...truncated]";
const STDERR_EXCERPT_LIMIT_BYTES = 1024;
const ESCAPE_ACTIONS: readonly PluginHookEscapeAction[] = [
  "rollback",
  "disable-hook",
  "disable-all-hooks",
];

const FILE_READ_TOOLS = new Set(["read-file", "glob", "grep"]);
const FILE_MODIFY_TOOLS = new Set(["write-file", "edit-file", "delete-file"]);
const SHELL_TOOLS = new Set(["bash", "powershell"]);

/** One resolved Plugin Hook (or fail-closed `needs-config-blocking` guard) mounted for a session. */
export interface PluginHookRuntimeEntry {
  readonly installId?: string;
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly scope: CapabilityScope;
  readonly hookKey: string;
  readonly hookId?: string;
  readonly event: PluginHookEvent;
  readonly pluginRoot: string;
  readonly pluginDataDir: string;
  readonly handler?: PluginHookHandlerSpec;
  /**
   * Present when a fail-closed `PreToolUse` hook (`onError: "deny"`) is missing
   * required configuration or blocked by the URL-rewrite secret circuit breaker.
   */
  readonly needsConfigBlocking?: {
    readonly missingKeys: readonly string[];
    readonly blockedSecretKeys: readonly string[];
    readonly reason?: string;
    readonly matcher?: PluginHookMatcher;
  };
}

export interface PluginHookExtensionOptions {
  /** Deterministically ordered hook entries (`operator -> bot -> project`, `canonicalId`, manifest order). */
  readonly entries: readonly PluginHookRuntimeEntry[];
  /** Global emergency kill switch (`UserSettings.pluginHooksEnabled`). Defaults to enabled. */
  readonly isEnabled?: () => boolean | Promise<boolean>;
  /** Upper bound for an on-demand canvas hook evaluation. */
  readonly toolTimeoutMs?: number;
  /** Redacts active Managed Secrets from subprocess stdout/stderr and error text. */
  readonly redactText?: (text: string) => string;
  /**
   * Optional integrity gate invoked before launching a local hook subprocess.
   * Returning `{ ok: false, reason }` blocks execution without spawning the process.
   */
  readonly verifyBeforeLaunch?: (
    entry: PluginHookRuntimeEntry
  ) =>
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: string }
    | Promise<
        { readonly ok: true } | { readonly ok: false; readonly reason: string }
      >;
}

interface HookFailureTracker {
  consecutiveFailures: number;
  muted: boolean;
  lastError?: string;
}

interface ParsedHookOutput {
  readonly decision: PluginHookDecision;
  readonly reason?: string;
  readonly additionalContext?: string;
}

interface SingleHookRunResult {
  readonly entry: PluginHookRuntimeEntry;
  readonly decision: PluginHookDecision;
  readonly reason?: string;
  readonly additionalContext?: string;
  readonly guardFailure?: PluginHookGuardFailure;
}

/** Map a tool name to the standard Plugin Hook `tool_profile` category. */
export function classifyToolProfile(toolName: string): ToolProfile {
  if (FILE_READ_TOOLS.has(toolName)) {
    return "file.read";
  }
  if (FILE_MODIFY_TOOLS.has(toolName)) {
    return "file.modify";
  }
  if (SHELL_TOOLS.has(toolName)) {
    return "shell";
  }
  if (toolName === "web-fetch") {
    return "web.fetch";
  }
  if (toolName === "web-search") {
    return "web.search";
  }
  if (toolName.includes("__")) {
    return "mcp";
  }
  return "other";
}

/** Evaluate a declarative native `matcher` against a tool name and profile before spawning. */
export function matchesPluginHookMatcher(
  matcher: PluginHookMatcher | undefined,
  toolName: string,
  toolProfile: ToolProfile
): boolean {
  if (matcher === undefined) {
    return true;
  }
  if (typeof matcher === "string") {
    return matcher === toolName || matcher === toolProfile;
  }
  if (
    matcher.toolProfile !== undefined &&
    matcher.toolProfile !== toolProfile
  ) {
    return false;
  }
  if (matcher.toolName !== undefined && matcher.toolName !== toolName) {
    return false;
  }
  return true;
}

function truncateUtf8Bytes(
  value: string,
  maxBytes: number,
  marker = TRUNCATION_MARKER
): { text: string; truncated: boolean } {
  const buf = Buffer.from(value, "utf-8");
  if (buf.byteLength <= maxBytes) {
    return { text: value, truncated: false };
  }
  const markerBytes = Buffer.byteLength(marker, "utf-8");
  const keepBytes = Math.max(0, maxBytes - markerBytes);
  let slice = buf.subarray(0, keepBytes).toString("utf-8");
  while (slice.endsWith("\uFFFD") && slice.length > 0) {
    slice = slice.slice(0, -1);
  }
  return { text: `${slice}${marker}`, truncated: true };
}

function truncateStdinValue(
  value: unknown,
  maxBytes = STDIN_FIELD_LIMIT_BYTES
): { value: unknown; truncated: boolean } {
  if (value === undefined) {
    return { value: undefined, truncated: false };
  }
  if (typeof value === "string") {
    const res = truncateUtf8Bytes(value, maxBytes);
    return { value: res.text, truncated: res.truncated };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? "";
  } catch {
    serialized = "[unserializable]";
  }
  if (Buffer.byteLength(serialized, "utf-8") <= maxBytes) {
    return { value, truncated: false };
  }
  const res = truncateUtf8Bytes(serialized, maxBytes);
  return { value: res.text, truncated: true };
}

function collectBoundedChunk(
  chunks: Buffer[],
  currentBytes: number,
  chunk: Buffer,
  limitBytes: number
): number {
  if (currentBytes >= limitBytes) {
    return currentBytes;
  }
  const remaining = limitBytes - currentBytes;
  if (chunk.byteLength <= remaining) {
    chunks.push(chunk);
    return currentBytes + chunk.byteLength;
  }
  chunks.push(chunk.subarray(0, remaining));
  return limitBytes;
}

function parseHookStdout(
  rawStdout: string,
  event: PluginHookEvent
): { ok: true; value: ParsedHookOutput } | { ok: false; error: string } {
  const trimmed = rawStdout.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: { decision: "continue" } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (error) {
    return {
      ok: false,
      error: `Invalid JSON stdout: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "Hook stdout JSON must be an object." };
  }

  const record = parsed as Record<string, unknown>;
  let decision: PluginHookDecision = "continue";
  if (record.decision !== undefined) {
    if (typeof record.decision !== "string") {
      return { ok: false, error: "Hook decision must be a string." };
    }
    switch (record.decision) {
      case "allow":
      case "continue": {
        decision = "continue";
        break;
      }
      case "deny": {
        decision =
          event === "PreToolUse" || event === "UserPromptSubmit"
            ? "deny"
            : "continue";
        break;
      }
      case "ask": {
        decision = event === "PreToolUse" ? "ask" : "continue";
        break;
      }
      default: {
        return {
          ok: false,
          error: `Unsupported hook decision "${record.decision}".`,
        };
      }
    }
  }

  const reason =
    typeof record.reason === "string" && record.reason.trim().length > 0
      ? record.reason.trim()
      : undefined;

  const additionalContext =
    typeof record.additional_context === "string" &&
    record.additional_context.length > 0
      ? record.additional_context
      : undefined;

  return {
    ok: true,
    value: {
      decision,
      ...(reason === undefined ? {} : { reason }),
      ...(additionalContext === undefined ? {} : { additionalContext }),
    },
  };
}

function combineAdditionalContext(
  results: readonly SingleHookRunResult[],
  perHookLimitBytes: number
): string | undefined {
  const blocks: string[] = [];
  for (const item of results) {
    if (!item.additionalContext) {
      continue;
    }
    const header = `[plugin:${item.entry.canonicalId}]\n`;
    const bodyLimit = Math.max(
      1,
      perHookLimitBytes - Buffer.byteLength(header, "utf-8")
    );
    const body = truncateUtf8Bytes(item.additionalContext, bodyLimit).text;
    blocks.push(`${header}${body}`);
  }
  if (blocks.length === 0) {
    return undefined;
  }
  const joined = blocks.join("\n\n");
  return truncateUtf8Bytes(joined, COMBINED_EVENT_CONTEXT_LIMIT_BYTES).text;
}

function failureStateKey(entry: PluginHookRuntimeEntry): string {
  return `${entry.canonicalId}\0${entry.event}\0${entry.hookKey}`;
}

/**
 * Built-in kernel Extension bridging the five Plugin Hook lifecycle events
 * (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`)
 * to short-lived subprocesses running inside the session Sandbox (ADR 0089 §4).
 */
export class PluginHookExtension extends Extension {
  readonly #entriesByEvent = new Map<
    PluginHookEvent,
    PluginHookRuntimeEntry[]
  >();
  readonly #trackers = new Map<string, HookFailureTracker>();
  readonly #allEntries: readonly PluginHookRuntimeEntry[];
  readonly #isEnabled: () => boolean | Promise<boolean>;
  readonly #redactText: (text: string) => string;
  readonly #verifyBeforeLaunch?: PluginHookExtensionOptions["verifyBeforeLaunch"];
  readonly #toolTimeoutMs: number;
  #canvasHost: unknown;

  constructor(options: PluginHookExtensionOptions) {
    super({ id: PLUGIN_HOOK_EXTENSION_ID, name: "Plugin Hooks" });
    this.#allEntries = options.entries;
    this.#isEnabled = options.isEnabled ?? (() => true);
    this.#redactText = options.redactText ?? ((text) => text);
    this.#verifyBeforeLaunch = options.verifyBeforeLaunch;
    this.#toolTimeoutMs = options.toolTimeoutMs ?? 3000;

    for (const entry of options.entries) {
      const bucket = this.#entriesByEvent.get(entry.event) ?? [];
      bucket.push(entry);
      this.#entriesByEvent.set(entry.event, bucket);
    }
  }

  #callApi(sessionId: string): ExtensionAPI {
    return {
      agent: { sessionId },
      environment: (this.#canvasHost as { environment?: unknown } | undefined)
        ?.environment ?? {
        primaryProjectDir: process.cwd(),
        sandbox: {
          execFile: () =>
            Promise.reject(new Error("Canvas hooks require the host sandbox.")),
        },
      },
      stream: { signal: (_name: string, _payload: unknown) => undefined },
      optional: (capability: unknown) => {
        const host = this.#canvasHost as Record<string, unknown> | undefined;
        return capability === Capabilities.approvalPolicy
          ? () => host?.approvalPolicy ?? "edit"
          : undefined;
      },
      on: () => undefined,
    } as unknown as ExtensionAPI;
  }

  /** Bind host sandbox and approval context for canvas evaluations only. */
  setCanvasHost(host: unknown): void {
    this.#canvasHost = host;
  }

  /** Run an on-demand canvas hook without a kernel turn or interactive approval hold. */
  async callPreToolUse(
    input: Omit<
      ToolCallHookEvent,
      "messages" | "turnId" | "stepId" | "toolCallId"
    >
  ): Promise<PreToolCallResult | null> {
    const entries = this.#entriesByEvent.get("PreToolUse") ?? [];
    if (entries.length === 0 || !(await this.#isEnabled())) {
      return null;
    }
    const signal = input.abortSignal
      ? AbortSignal.any([
          input.abortSignal,
          AbortSignal.timeout(this.#toolTimeoutMs),
        ])
      : AbortSignal.timeout(this.#toolTimeoutMs);
    return await this.#onPreToolUse(this.#callApi(input.sessionId), entries, {
      ...input,
      turnId: "canvas",
      stepId: "canvas",
      toolCallId: `canvas:${input.toolName}`,
      messages: [],
      abortSignal: signal,
    });
  }

  /** Run a PostToolUse check after an already authorized canvas tool call. */
  async callPost(
    input: Omit<ToolEndEvent, "turnId" | "stepId" | "toolCallId">
  ): Promise<PostToolCallResult | null> {
    const entries = this.#entriesByEvent.get("PostToolUse") ?? [];
    if (entries.length === 0 || !(await this.#isEnabled())) {
      return null;
    }
    await this.#onPostToolUse(this.#callApi(input.sessionId), entries, {
      ...input,
      turnId: "canvas",
      stepId: "canvas",
      toolCallId: "canvas",
      ...(input.abortSignal === undefined
        ? { abortSignal: AbortSignal.timeout(this.#toolTimeoutMs) }
        : {}),
    });
    return null;
  }

  override init(api: ExtensionAPI): void {
    const sessionStartEntries = this.#entriesByEvent.get("SessionStart");
    if (sessionStartEntries && sessionStartEntries.length > 0) {
      api.on("session_start", (event) =>
        this.#onSessionStart(api, sessionStartEntries, event)
      );
    }

    const userPromptEntries = this.#entriesByEvent.get("UserPromptSubmit");
    if (userPromptEntries && userPromptEntries.length > 0) {
      api.on("user_prompt", (event) =>
        this.#onUserPromptSubmit(api, userPromptEntries, event)
      );
    }

    const preToolEntries = this.#entriesByEvent.get("PreToolUse");
    if (preToolEntries && preToolEntries.length > 0) {
      api.on(
        "pre_tool_call",
        (event) => this.#onPreToolUse(api, preToolEntries, event),
        { inheritInSubagent: true }
      );
    }

    const postToolEntries = this.#entriesByEvent.get("PostToolUse");
    if (postToolEntries && postToolEntries.length > 0) {
      api.on(
        "post_tool_call",
        (event) => this.#onPostToolUse(api, postToolEntries, event),
        { inheritInSubagent: true }
      );
    }

    const stopEntries = this.#entriesByEvent.get("Stop");
    if (stopEntries && stopEntries.length > 0) {
      api.on("turn_end", (event) => this.#onTurnEnd(api, stopEntries, event));
    }
  }

  /** Inspect per-hook failure counts and auto-mute state for this Assembly Generation. */
  getRuntimeStatuses(): PluginHookRuntimeStatus[] {
    return this.#allEntries.map((entry) => {
      const tracker = this.#trackers.get(failureStateKey(entry));
      return {
        canonicalId: entry.canonicalId,
        pluginName: entry.pluginName,
        hookKey: entry.hookKey,
        ...(entry.hookId === undefined ? {} : { hookId: entry.hookId }),
        event: entry.event,
        consecutiveFailures: tracker?.consecutiveFailures ?? 0,
        muted: tracker?.muted ?? false,
        ...(tracker?.lastError === undefined
          ? {}
          : { lastError: tracker.lastError }),
      };
    });
  }

  #resolvePolicy(api: ExtensionAPI): ApprovalPolicy {
    return api.optional(Capabilities.approvalPolicy)?.() ?? "edit";
  }

  #resolveSessionKind(api: ExtensionAPI, eventSessionId: string): SessionKind {
    if (eventSessionId !== api.agent.sessionId) {
      return "subagent";
    }
    return (
      api.environment.sessionKind ??
      (api.environment.isSubagent ? "subagent" : "main")
    );
  }

  #resolveToolAbortSignal(
    api: ExtensionAPI,
    event: ToolCallHookEvent
  ): AbortSignal | undefined {
    if (event.abortSignal !== undefined) {
      return event.abortSignal;
    }
    return event.sessionId === api.agent.sessionId
      ? api.optional(Capabilities.abortSignal)?.()
      : undefined;
  }

  #getOrCreateTracker(entry: PluginHookRuntimeEntry): HookFailureTracker {
    const key = failureStateKey(entry);
    let tracker = this.#trackers.get(key);
    if (!tracker) {
      tracker = { consecutiveFailures: 0, muted: false };
      this.#trackers.set(key, tracker);
    }
    return tracker;
  }

  async #onSessionStart(
    api: ExtensionAPI,
    entries: readonly PluginHookRuntimeEntry[],
    event: SessionStartHookEvent
  ): Promise<SessionStartHookResult | null> {
    if (!(await this.#isEnabled())) {
      return null;
    }

    const payload: PluginHookStdinPayload = {
      event: "SessionStart",
      session_id: event.sessionId,
      session_kind: event.sessionKind,
      approval_policy: event.approvalPolicy,
      project_dir: event.projectDir,
    };

    const signal = api.optional(Capabilities.abortSignal)?.();
    const results = await Promise.all(
      entries.map((entry) => this.#executeEntry(api, entry, payload, signal))
    );

    const additionalContext = combineAdditionalContext(
      results,
      SESSION_START_CONTEXT_LIMIT_BYTES
    );
    return additionalContext === undefined ? null : { additionalContext };
  }

  async #onUserPromptSubmit(
    api: ExtensionAPI,
    entries: readonly PluginHookRuntimeEntry[],
    event: UserPromptHookEvent
  ): Promise<UserPromptHookResult | null> {
    if (!(await this.#isEnabled())) {
      return null;
    }

    const promptField = truncateUtf8Bytes(
      event.userPrompt,
      STDIN_FIELD_LIMIT_BYTES
    );
    const payload: PluginHookStdinPayload = {
      event: "UserPromptSubmit",
      session_id: event.sessionId,
      session_kind: event.sessionKind,
      approval_policy: event.approvalPolicy,
      project_dir: event.projectDir,
      user_prompt: promptField.text,
      ...(promptField.truncated ? { truncated: true } : {}),
    };

    const signal = api.optional(Capabilities.abortSignal)?.();
    const results = await Promise.all(
      entries.map((entry) => this.#executeEntry(api, entry, payload, signal))
    );

    const denied = results.find((r) => r.decision === "deny");
    const additionalContext = combineAdditionalContext(
      results,
      TURN_HOOK_CONTEXT_LIMIT_BYTES
    );

    if (denied) {
      return {
        decision: "deny",
        ...(denied.reason === undefined ? {} : { reason: denied.reason }),
        ...(additionalContext === undefined ? {} : { additionalContext }),
      };
    }

    return additionalContext === undefined
      ? null
      : { decision: "continue", additionalContext };
  }

  async #onPreToolUse(
    api: ExtensionAPI,
    entries: readonly PluginHookRuntimeEntry[],
    event: ToolCallHookEvent
  ): Promise<PreToolCallResult | null> {
    if (!(await this.#isEnabled())) {
      return null;
    }

    const toolProfile = classifyToolProfile(event.toolName);
    const matching = entries.filter((entry) => {
      const matcher = entry.needsConfigBlocking
        ? entry.needsConfigBlocking.matcher
        : entry.handler?.matcher;
      return matchesPluginHookMatcher(matcher, event.toolName, toolProfile);
    });
    if (matching.length === 0) {
      return null;
    }

    const inputField = truncateStdinValue(event.input);
    const payload: PluginHookStdinPayload = {
      event: "PreToolUse",
      session_id: event.sessionId,
      session_kind: this.#resolveSessionKind(api, event.sessionId),
      approval_policy: this.#resolvePolicy(api),
      project_dir: api.environment.primaryProjectDir,
      tool_name: event.toolName,
      tool_profile: toolProfile,
      tool_input: inputField.value,
      ...(inputField.truncated ? { truncated: true } : {}),
    };

    const signal = this.#resolveToolAbortSignal(api, event);
    const results = await Promise.all(
      matching.map((entry) => this.#executeEntry(api, entry, payload, signal))
    );

    const additionalContext = combineAdditionalContext(
      results,
      TURN_HOOK_CONTEXT_LIMIT_BYTES
    );

    const denied = results.find((r) => r.decision === "deny");
    if (denied) {
      return {
        decision: "deny",
        ...(denied.reason === undefined ? {} : { reason: denied.reason }),
        ...(denied.guardFailure === undefined
          ? {}
          : { approvalExtension: denied.guardFailure }),
        ...(additionalContext === undefined ? {} : { additionalContext }),
      };
    }

    const asked = results.find((r) => r.decision === "ask");
    if (asked) {
      return {
        decision: "ask",
        ...(asked.reason === undefined ? {} : { reason: asked.reason }),
        ...(additionalContext === undefined ? {} : { additionalContext }),
      };
    }

    return additionalContext === undefined ? null : { additionalContext };
  }

  async #onPostToolUse(
    api: ExtensionAPI,
    entries: readonly PluginHookRuntimeEntry[],
    event: ToolEndEvent
  ): Promise<PostToolCallResult | null> {
    if (event.outcome === "denied" || !(await this.#isEnabled())) {
      return null;
    }

    const toolProfile = classifyToolProfile(event.toolName);
    const matching = entries.filter((entry) =>
      matchesPluginHookMatcher(
        entry.handler?.matcher,
        event.toolName,
        toolProfile
      )
    );
    if (matching.length === 0) {
      return null;
    }

    const inputField = truncateStdinValue(event.input);
    const outputField = truncateStdinValue(event.output);
    const errorField =
      event.errorText === undefined
        ? undefined
        : truncateUtf8Bytes(event.errorText, STDIN_FIELD_LIMIT_BYTES);
    const truncated =
      inputField.truncated ||
      outputField.truncated ||
      (errorField?.truncated ?? false);

    const payload: PluginHookStdinPayload = {
      event: "PostToolUse",
      session_id: event.sessionId,
      session_kind: this.#resolveSessionKind(api, event.sessionId),
      approval_policy: this.#resolvePolicy(api),
      project_dir: api.environment.primaryProjectDir,
      tool_name: event.toolName,
      tool_profile: toolProfile,
      tool_input: inputField.value,
      tool_outcome: event.outcome,
      ...(outputField.value === undefined
        ? {}
        : { tool_output: outputField.value }),
      ...(errorField === undefined ? {} : { error_text: errorField.text }),
      ...(truncated ? { truncated: true } : {}),
    };

    const signal = this.#resolveToolAbortSignal(api, event);
    const results = await Promise.all(
      matching.map((entry) => this.#executeEntry(api, entry, payload, signal))
    );

    const additionalContext = combineAdditionalContext(
      results,
      TURN_HOOK_CONTEXT_LIMIT_BYTES
    );
    return additionalContext === undefined ? null : { additionalContext };
  }

  #onTurnEnd(
    api: ExtensionAPI,
    entries: readonly PluginHookRuntimeEntry[],
    event: TurnEndEvent
  ): void {
    if (event.status !== "done") {
      return;
    }

    const runStop = async (taskSignal: AbortSignal) => {
      if (!(await this.#isEnabled())) {
        return;
      }
      const userField = truncateUtf8Bytes(
        event.userText ?? "",
        STDIN_FIELD_LIMIT_BYTES
      );
      const assistantField = truncateUtf8Bytes(
        event.assistantText ?? "",
        STDIN_FIELD_LIMIT_BYTES
      );
      const truncated = userField.truncated || assistantField.truncated;
      const payload: PluginHookStdinPayload = {
        event: "Stop",
        session_id: event.sessionId,
        session_kind: this.#resolveSessionKind(api, event.sessionId),
        approval_policy: this.#resolvePolicy(api),
        project_dir: api.environment.primaryProjectDir,
        user_prompt: userField.text,
        assistant_reply: assistantField.text,
        ...(truncated ? { truncated: true } : {}),
      };

      await Promise.all(
        entries.map((entry) =>
          this.#executeEntry(api, entry, payload, taskSignal)
        )
      );
    };

    const tasks = api.optional(Capabilities.tasks);
    if (tasks) {
      tasks.spawn("plugin-hook:stop", (signal) => runStop(signal));
    } else {
      void runStop(new AbortController().signal).catch((error: unknown) => {
        logger.warn("[plugin-hook] async Stop hook failed", error);
      });
    }
  }

  async #executeEntry(
    api: ExtensionAPI,
    entry: PluginHookRuntimeEntry,
    payload: PluginHookStdinPayload,
    signal?: AbortSignal
  ): Promise<SingleHookRunResult> {
    if (entry.needsConfigBlocking) {
      const reason = this.#redactText(
        entry.needsConfigBlocking.reason ??
          `Plugin "${entry.pluginName}" guard hook "${entry.hookKey}" requires configuration before tools can run.`
      );
      const failure: PluginHookGuardFailure = {
        kind: "needs-config-blocking",
        canonicalId: entry.canonicalId,
        pluginName: entry.pluginName,
        hookKey: entry.hookKey,
        ...(entry.hookId === undefined ? {} : { hookId: entry.hookId }),
        stderrExcerpt: reason,
        reason,
        actions: ESCAPE_ACTIONS,
      };
      api.stream.signal("plugin-hook-guard-failure", failure);
      return {
        entry,
        decision: "deny",
        reason,
        guardFailure: failure,
      };
    }

    const { handler } = entry;
    if (!handler) {
      return { entry, decision: "continue" };
    }

    const isFailClosedGuard = isFailClosedPluginHook(entry.event, handler);
    const tracker = this.#getOrCreateTracker(entry);

    if (!isFailClosedGuard && tracker.muted) {
      return { entry, decision: "continue" };
    }

    if (this.#verifyBeforeLaunch !== undefined) {
      const verified = await this.#verifyBeforeLaunch(entry);
      if (!verified.ok) {
        return this.#handleExecutionFailure(
          api,
          entry,
          tracker,
          isFailClosedGuard,
          `Integrity check failed before launch: ${verified.reason}`,
          verified.reason
        );
      }
    }

    const timeoutMs = Math.min(
      Math.max(1, handler.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS),
      MAX_HOOK_TIMEOUT_MS
    );
    const effectiveTimeoutMs = Math.min(timeoutMs, this.#toolTimeoutMs);
    const stdinText = JSON.stringify(payload);
    const cwd = handler.cwd ?? api.environment.primaryProjectDir;
    const env: NodeJS.ProcessEnv = {
      ...handler.env,
      PLUGIN_ROOT: entry.pluginRoot,
      PLUGIN_DATA: entry.pluginDataDir,
    };

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;

    const onData = (channel: "stdout" | "stderr", chunk: Buffer) => {
      if (channel === "stdout") {
        stdoutBytes = collectBoundedChunk(
          stdoutChunks,
          stdoutBytes,
          chunk,
          STDIO_LIMIT_BYTES
        );
      } else {
        stderrBytes = collectBoundedChunk(
          stderrChunks,
          stderrBytes,
          chunk,
          STDIO_LIMIT_BYTES
        );
      }
    };

    let execResult: ExecResult;
    try {
      execResult =
        handler.args !== undefined
          ? await api.environment.sandbox.execFile(
              handler.command,
              handler.args,
              {
                cwd,
                env,
                envMode: "clean",
                stdin: stdinText,
                timeoutMs: effectiveTimeoutMs,
                ...(signal === undefined ? {} : { signal }),
                onData,
              }
            )
          : await api.environment.sandbox.exec(handler.command, {
              cwd,
              env,
              envMode: "clean",
              stdin: stdinText,
              timeoutMs: effectiveTimeoutMs,
              ...(signal === undefined ? {} : { signal }),
              onData,
            });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return this.#handleExecutionFailure(
        api,
        entry,
        tracker,
        isFailClosedGuard,
        `Failed to start hook: ${msg}`,
        msg
      );
    }

    const rawStdout =
      stdoutChunks.length > 0
        ? Buffer.concat(stdoutChunks).toString("utf-8")
        : execResult.exitCode === 0
          ? '{"decision":"continue"}'
          : "";
    const rawStderr =
      stderrChunks.length > 0
        ? Buffer.concat(stderrChunks).toString("utf-8")
        : execResult.exitCode === 0
          ? ""
          : "Hook process failed";

    if (execResult.aborted) {
      return { entry, decision: "continue" };
    }

    if (execResult.timedOut) {
      return this.#handleExecutionFailure(
        api,
        entry,
        tracker,
        isFailClosedGuard,
        `Hook timed out after ${timeoutMs} ms.`,
        rawStderr
      );
    }

    if (execResult.exitCode !== 0) {
      return this.#handleExecutionFailure(
        api,
        entry,
        tracker,
        isFailClosedGuard,
        `Hook exited with code ${String(execResult.exitCode)}.`,
        rawStderr
      );
    }

    const parsed = parseHookStdout(rawStdout, entry.event);
    if (!parsed.ok) {
      return this.#handleExecutionFailure(
        api,
        entry,
        tracker,
        isFailClosedGuard,
        parsed.error,
        rawStderr
      );
    }

    tracker.consecutiveFailures = 0;
    tracker.lastError = undefined;

    const reason =
      parsed.value.reason === undefined
        ? undefined
        : this.#redactText(parsed.value.reason);
    const additionalContext =
      parsed.value.additionalContext === undefined
        ? undefined
        : this.#redactText(parsed.value.additionalContext);

    return {
      entry,
      decision: parsed.value.decision,
      ...(reason === undefined ? {} : { reason }),
      ...(additionalContext === undefined ? {} : { additionalContext }),
    };
  }

  #handleExecutionFailure(
    api: ExtensionAPI,
    entry: PluginHookRuntimeEntry,
    tracker: HookFailureTracker,
    isFailClosedGuard: boolean,
    errorSummary: string,
    rawStderr: string
  ): SingleHookRunResult {
    const redactedError = this.#redactText(errorSummary);
    const redactedStderr = truncateUtf8Bytes(
      this.#redactText(rawStderr.trim()),
      STDERR_EXCERPT_LIMIT_BYTES
    ).text;

    tracker.consecutiveFailures += 1;
    tracker.lastError = redactedError;

    if (isFailClosedGuard) {
      const reason = `Guard hook "${entry.hookId ?? entry.hookKey}" from plugin "${entry.pluginName}" failed (${redactedError}).`;
      const failure: PluginHookGuardFailure = {
        kind: "guard-hook-error",
        canonicalId: entry.canonicalId,
        pluginName: entry.pluginName,
        hookKey: entry.hookKey,
        ...(entry.hookId === undefined ? {} : { hookId: entry.hookId }),
        stderrExcerpt: redactedStderr,
        reason,
        actions: ESCAPE_ACTIONS,
      };
      api.stream.signal("plugin-hook-guard-failure", failure);
      return {
        entry,
        decision: "deny",
        reason,
        guardFailure: failure,
      };
    }

    if (tracker.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES_BEFORE_MUTE) {
      tracker.muted = true;
    }

    const warning: PluginHookWarning = {
      kind: tracker.muted ? "auto-muted" : "execution-failed",
      canonicalId: entry.canonicalId,
      pluginName: entry.pluginName,
      hookKey: entry.hookKey,
      ...(entry.hookId === undefined ? {} : { hookId: entry.hookId }),
      event: entry.event,
      consecutiveFailures: tracker.consecutiveFailures,
      muted: tracker.muted,
      message: tracker.muted
        ? `Plugin "${entry.pluginName}" hook "${entry.hookKey}" failed ${tracker.consecutiveFailures} times and was muted for this Assembly Generation (${redactedError}).`
        : `Plugin "${entry.pluginName}" hook "${entry.hookKey}" failed (${redactedError}).${redactedStderr ? ` ${redactedStderr}` : ""}`,
    };
    api.stream.signal("plugin-hook-warning", warning);

    return { entry, decision: "continue" };
  }
}
