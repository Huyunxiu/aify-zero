import type { CallToolResult } from "@ai-sdk/mcp";
import {
  createMcpApprovalAdapter,
  evaluateToolApproval,
  matchesMcpAllowRule,
  policyRefusal,
} from "@workspace/agent";
import type {
  McpManager,
  McpServerScope,
  RuntimeMcpServer,
} from "@workspace/agent";
import type { AllowRule, ApprovalPolicy } from "@workspace/agent-client";

export interface CanvasToolHookRunner {
  runPreToolUse(input: {
    readonly sessionId: string;
    readonly approvalPolicy: ApprovalPolicy;
    readonly toolName: string;
    readonly toolInput: Record<string, unknown>;
  }): Promise<{
    readonly decision: "allow" | "ask" | "deny";
    readonly reason?: string;
  } | null>;
  runPostToolUse(input: {
    readonly sessionId: string;
    readonly approvalPolicy: ApprovalPolicy;
    readonly toolName: string;
    readonly toolInput: Record<string, unknown>;
    readonly output: unknown;
    readonly isError: boolean;
  }): Promise<void>;
}

export interface CanvasToolAuthorizationDeps {
  readonly mcpManager: Pick<
    McpManager,
    | "findServerByPlugin"
    | "findServerByName"
    | "hasServer"
    | "resolveTool"
    | "acquire"
  >;
  readonly getSession: (sessionId: string) => Promise<{
    readonly id: string;
    readonly botId: string;
    readonly projectId: string | null;
    readonly approvalPolicy: ApprovalPolicy;
  } | null>;
  readonly loadAllowRules: (input: {
    readonly sessionId?: string;
    readonly botId: string;
    readonly projectId?: string;
  }) => Promise<readonly AllowRule[]>;
  readonly hooks?: CanvasToolHookRunner;
  readonly getRedactor?: (
    sessionId: string
  ) => Promise<((text: string) => string) | undefined>;
  /** Optional check for Built-in Plugin tools explicitly marked auto-approvable. */
  readonly isBuiltInToolAutoApproved?: (
    canonicalId: string,
    serverKey: string | undefined,
    toolName: string
  ) => boolean;
}

/** Resolve the active MCP Server belonging to a Plugin View's `(canonicalId, serverKey)`. */
export function resolvePluginViewMcpServer(
  manager: Pick<McpManager, "findServerByPlugin" | "findServerByName">,
  canonicalId: string,
  serverKey?: string,
  scope?: McpServerScope
): RuntimeMcpServer | undefined {
  const byPlugin = manager.findServerByPlugin(canonicalId, serverKey, scope);
  if (byPlugin) {
    return byPlugin;
  }
  if (canonicalId.startsWith("mcp:")) {
    return manager.findServerByName(canonicalId.slice("mcp:".length), scope);
  }
  return undefined;
}

function redactResultStrings<T>(
  value: T,
  sanitize: (text: string) => string
): T {
  if (typeof value === "string") {
    return sanitize(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) =>
      redactResultStrings(item, sanitize)
    ) as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactResultStrings(v, sanitize);
    }
    return out as T;
  }
  return value;
}

/**
 * Authorize and execute one `tools/call` originating from a sandboxed Plugin View.
 *
 * Enforces:
 * - Owning MCP Server lookup by `(canonicalId, serverKey)` (no name guesswork).
 * - SEP-1865 `_meta.ui.visibility` (`"app"` required when declared).
 * - Fail-closed approval policy: standalone calls without `sessionId` run under `"readonly"`.
 * - Allow Rules matching via `matchesMcpAllowRule`.
 * - `PreToolUse` / `PostToolUse` Plugin Hooks when wired for a session.
 * - Managed Secret redaction on the returned `CallToolResult`.
 */
export async function authorizeAndCallCanvasTool(
  deps: CanvasToolAuthorizationDeps,
  input: {
    readonly sessionId?: string;
    readonly canonicalId: string;
    readonly serverKey?: string;
    readonly bindingId?: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly scope?: McpServerScope;
  }
): Promise<CallToolResult> {
  const server = resolvePluginViewMcpServer(
    deps.mcpManager,
    input.canonicalId,
    input.serverKey,
    input.scope
  );
  if (!server) {
    throw new Error(
      `MCP server "${input.serverKey}" for "${input.canonicalId}" is not currently available.`
    );
  }
  const fullName = `${server.name}__${input.toolName}`;
  const match = deps.mcpManager.resolveTool(fullName, input.scope);
  if (!match) {
    throw new Error(
      `MCP tool "${input.serverKey}/${input.toolName}" is not currently available.`
    );
  }

  // Enforce SEP-1865 `_meta.ui.visibility`: model-only tools cannot be called from UI views.
  const visibility = (
    match.definition.meta?.ui as { visibility?: unknown } | undefined
  )?.visibility;
  if (Array.isArray(visibility) && !visibility.includes("app")) {
    throw new Error(`Tool "${input.toolName}" is not visible to Plugin Views.`);
  }

  const adapter = createMcpApprovalAdapter(deps.mcpManager as McpManager, [
    match.server,
  ]);
  const toolClass = adapter.classifyTool?.(fullName) ?? "mutate";
  const hostDecision = await evaluateToolApproval(adapter.decide, {
    sessionId: input.sessionId ?? "standalone-page",
    toolName: fullName,
    input: input.args,
    toolCallId: `canvas:${input.canonicalId}:${input.toolName}`,
    stepId: "canvas",
    turnId: "canvas",
    messages: [],
    abortSignal: new AbortController().signal,
  });
  if (hostDecision?.decision === "deny") {
    throw new Error(
      hostDecision.reason ??
        `Tool "${input.toolName}" was denied by host policy.`
    );
  }

  let effectivePolicy: ApprovalPolicy = "readonly";
  if (input.sessionId === undefined) {
    if (policyRefusal("readonly", toolClass)?.decision === "deny") {
      throw new Error(
        `Tool "${input.toolName}" is denied on standalone Plugin Pages (readonly policy).`
      );
    }
    if (hostDecision?.decision !== "allow") {
      throw new Error(
        `Tool "${input.toolName}" requires a session or read-only annotation on standalone Plugin Pages.`
      );
    }
  } else {
    const session = await deps.getSession(input.sessionId);
    if (!session) {
      throw new Error(`Session "${input.sessionId}" not found.`);
    }
    effectivePolicy = session.approvalPolicy;
    if (
      session.approvalPolicy === "readonly" &&
      policyRefusal("readonly", toolClass)?.decision === "deny"
    ) {
      throw new Error(
        `Tool "${input.toolName}" is denied under policy "readonly".`
      );
    }
    const rules = await deps.loadAllowRules({
      sessionId: input.sessionId,
      botId: session.botId,
      ...(session.projectId === null ? {} : { projectId: session.projectId }),
    });
    const serverInfo = adapter.serverInfo?.(fullName);
    const builtinAutoApproved =
      match.server.runtime?.origin === "builtin" &&
      (deps.isBuiltInToolAutoApproved?.(
        input.canonicalId,
        input.serverKey,
        input.toolName
      ) ??
        false);
    const allowMatch =
      session.approvalPolicy === "unrestricted" ||
      hostDecision?.decision === "allow" ||
      builtinAutoApproved ||
      rules.some(
        (rule) =>
          rule.kind === "mcp" &&
          matchesMcpAllowRule(rule, {
            toolName: fullName,
            input: input.args,
            ...(serverInfo === undefined
              ? {}
              : { mcpServerName: serverInfo.name }),
            ...(serverInfo?.identity === undefined
              ? {}
              : { mcpServerIdentity: serverInfo.identity }),
            ...(serverInfo?.origin === undefined
              ? {}
              : { mcpServerOrigin: serverInfo.origin }),
            ...(serverInfo?.transportDigest === undefined
              ? {}
              : { mcpTransportDigest: serverInfo.transportDigest }),
          })
      );
    if (!allowMatch) {
      throw new Error(
        `Tool "${input.toolName}" requires Operator approval under policy "${session.approvalPolicy}".`
      );
    }
  }

  if (deps.hooks && input.sessionId !== undefined) {
    const pre = await deps.hooks.runPreToolUse({
      sessionId: input.sessionId,
      approvalPolicy: effectivePolicy,
      toolName: fullName,
      toolInput: input.args,
    });
    if (pre?.decision === "deny") {
      throw new Error(
        pre.reason ??
          `Tool "${input.toolName}" was blocked by a PreToolUse Plugin Hook.`
      );
    }
    if (pre?.decision === "ask") {
      throw new Error(
        pre.reason ??
          `Tool "${input.toolName}" requires Operator approval (PreToolUse Plugin Hook).`
      );
    }
  }

  const lease = await deps.mcpManager.acquire(match.server);
  let rawResult: CallToolResult;
  try {
    if (lease.status !== "ready") {
      throw new Error(
        lease.error ?? `MCP server "${match.server.name}" is not ready.`
      );
    }
    rawResult = await lease.callTool(input.toolName, input.args);
  } finally {
    lease.release();
  }

  const sanitize =
    input.sessionId === undefined || deps.getRedactor === undefined
      ? undefined
      : await deps.getRedactor(input.sessionId);
  const result = sanitize
    ? redactResultStrings(rawResult, sanitize)
    : rawResult;

  if (deps.hooks && input.sessionId !== undefined) {
    await deps.hooks.runPostToolUse({
      sessionId: input.sessionId,
      approvalPolicy: effectivePolicy,
      toolName: fullName,
      toolInput: input.args,
      output: result,
      isError: result.isError === true,
    });
  }

  return result;
}
