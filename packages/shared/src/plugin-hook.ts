import type { PluginHookEvent, PluginHookHandlerSpec } from "./plugin-manifest";

/** Canonical Extension ID under which `PluginHookExtension` writes `PluginHookGuardFailure` into `part.extensions`. */
export const PLUGIN_HOOK_EXTENSION_ID = "plugin-hook";

const PLUGIN_MCP_ID_PREFIX = "plugin:";

/** Build the runtime MCP server id for one managed Plugin or standalone Registry MCP Server. */
export function pluginMcpServerId(
  installId: string,
  serverKey: string
): string {
  return `${PLUGIN_MCP_ID_PREFIX}${installId}:${serverKey}`;
}

/** Return the prefix covering every runtime MCP server id owned by `installId`. */
export function pluginMcpServerIdPrefix(installId: string): string {
  return `${PLUGIN_MCP_ID_PREFIX}${installId}:`;
}

/** Extract a structured fail-closed `PluginHookGuardFailure` from a denied tool part's `extensions` bag. */
export function extractPluginHookGuardFailure(
  extensions: Readonly<Record<string, unknown>> | undefined
): PluginHookGuardFailure | null {
  if (!extensions || typeof extensions !== "object") {
    return null;
  }
  const raw = extensions[PLUGIN_HOOK_EXTENSION_ID];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (
    (record.kind !== "guard-hook-error" &&
      record.kind !== "needs-config-blocking") ||
    typeof record.canonicalId !== "string" ||
    typeof record.pluginName !== "string" ||
    typeof record.hookKey !== "string" ||
    typeof record.reason !== "string"
  ) {
    return null;
  }
  return {
    kind: record.kind,
    canonicalId: record.canonicalId,
    pluginName: record.pluginName,
    hookKey: record.hookKey,
    ...(typeof record.hookId === "string" ? { hookId: record.hookId } : {}),
    stderrExcerpt:
      typeof record.stderrExcerpt === "string" ? record.stderrExcerpt : "",
    reason: record.reason,
    actions: Array.isArray(record.actions)
      ? (record.actions.filter(
          (item): item is PluginHookEscapeAction =>
            item === "rollback" ||
            item === "disable-hook" ||
            item === "disable-all-hooks"
        ) as PluginHookGuardFailure["actions"])
      : ["rollback", "disable-hook", "disable-all-hooks"],
  };
}

/** Standard tool profile categories sent to Plugin Hooks and matched by native matchers. */
export type ToolProfile =
  | "file.read"
  | "file.modify"
  | "shell"
  | "mcp"
  | "web.fetch"
  | "web.search"
  | "other";

/** Monotonic decision vocabulary produced after normalizing a Plugin Hook response. */
export type PluginHookDecision = "continue" | "ask" | "deny";

/** Operator recovery actions offered when a fail-closed guard hook blocks execution. */
export type PluginHookEscapeAction =
  | "rollback"
  | "disable-hook"
  | "disable-all-hooks";

/** Structured escape-hatch payload persisted on `tool.output-denied` for guard failures. */
export type PluginHookGuardFailure = {
  readonly kind: "guard-hook-error" | "needs-config-blocking";
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly hookKey: string;
  readonly hookId?: string;
  readonly stderrExcerpt: string;
  readonly reason: string;
  readonly actions: readonly PluginHookEscapeAction[];
};

/** Non-blocking runtime warning emitted when a fail-open Plugin Hook fails or auto-mutes. */
export type PluginHookWarning = {
  readonly kind: "execution-failed" | "auto-muted";
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly hookKey: string;
  readonly hookId?: string;
  readonly event: PluginHookEvent;
  readonly consecutiveFailures: number;
  readonly muted: boolean;
  readonly message: string;
};

/** Runtime diagnostic status of one Plugin Hook within the current Assembly Generation. */
export interface PluginHookRuntimeStatus {
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly hookKey: string;
  readonly hookId?: string;
  readonly event: PluginHookEvent;
  readonly consecutiveFailures: number;
  readonly muted: boolean;
  readonly lastError?: string;
}

/** Returns true when a hook must block tool execution on startup/runtime/config errors. */
export function isFailClosedPluginHook(
  event: PluginHookEvent,
  handler: Pick<PluginHookHandlerSpec, "onError">
): boolean {
  return event === "PreToolUse" && handler.onError === "deny";
}

/** Base stdin JSON payload shared across all five Plugin Hook lifecycle events. */
export interface PluginHookBaseStdinPayload {
  readonly event: PluginHookEvent;
  readonly session_id: string;
  /** Mirrors `SessionKind` in `@workspace/agent`; duplicated here so `@workspace/shared` stays dependency-free. */
  readonly session_kind: "main" | "subagent" | "side" | "automation";
  /** Mirrors `ApprovalPolicy` in `@workspace/agent-client`; duplicated here so `@workspace/shared` stays dependency-free. */
  readonly approval_policy: "readonly" | "edit" | "auto" | "unrestricted";
  readonly project_dir: string;
  readonly truncated?: boolean;
}

export interface PluginHookSessionStartStdinPayload extends PluginHookBaseStdinPayload {
  readonly event: "SessionStart";
}

export interface PluginHookUserPromptSubmitStdinPayload extends PluginHookBaseStdinPayload {
  readonly event: "UserPromptSubmit";
  readonly user_prompt: string;
}

export interface PluginHookPreToolUseStdinPayload extends PluginHookBaseStdinPayload {
  readonly event: "PreToolUse";
  readonly tool_name: string;
  readonly tool_profile: ToolProfile;
  readonly tool_input: unknown;
}

export interface PluginHookPostToolUseStdinPayload extends PluginHookBaseStdinPayload {
  readonly event: "PostToolUse";
  readonly tool_name: string;
  readonly tool_profile: ToolProfile;
  readonly tool_input: unknown;
  readonly tool_outcome: "result" | "error" | "denied";
  readonly tool_output?: unknown;
  readonly error_text?: string;
}

export interface PluginHookStopStdinPayload extends PluginHookBaseStdinPayload {
  readonly event: "Stop";
  readonly user_prompt: string;
  readonly assistant_reply: string;
}

export type PluginHookStdinPayload =
  | PluginHookSessionStartStdinPayload
  | PluginHookUserPromptSubmitStdinPayload
  | PluginHookPreToolUseStdinPayload
  | PluginHookPostToolUseStdinPayload
  | PluginHookStopStdinPayload;
