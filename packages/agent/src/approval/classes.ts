import type { McpToolAnnotations } from "@ai-sdk/mcp";

/** The Approval Class of one Tool call. The policy reads the class, not the Tool name. */
export type ApprovalClass = "read" | "mutate" | "exec" | "interact" | "unknown";

/** How the Fast Path treats one built-in Tool. */
export type BuiltinToolRule = {
  readonly class: ApprovalClass;
  /**
   * The Fast Path rule for this Tool under `edit` and `auto`.
   *
   * - `true`: the call passes for any input.
   * - `"workspace-edit"`: the call passes only when its `path` resolves inside
   *   the workspace and outside `.git`.
   * - Absent: the call passes only when its class is `read`.
   *
   * Read classes pass the Fast Path everywhere, including host-owned Tools.
   */
  readonly fastPath?: true | "workspace-edit";
};

/**
 * The one rule table for built-in Tools: Approval Class and Fast Path.
 *
 * A Tool that writes to disk, runs a command, or manages Bots and Automations
 * needs a row here. A missing row is `unknown`, and Read-Only does not stop
 * `unknown`. Tools left unknown on purpose (`web-fetch`, jobs, timers, session
 * coordination, Memory Tools) are listed with that class, so this table stays
 * the one place that names every built-in Tool.
 */
const BUILTIN_TOOLS = {
  // File tools.
  "read-file": { class: "read" },
  "write-file": { class: "mutate", fastPath: "workspace-edit" },
  "edit-file": { class: "mutate", fastPath: "workspace-edit" },
  "delete-file": { class: "mutate" },
  glob: { class: "read" },
  grep: { class: "read" },
  // Shell tools.
  bash: { class: "exec" },
  powershell: { class: "exec" },
  // Web and tool catalog.
  "web-fetch": { class: "unknown" },
  "search-tools": { class: "read" },
  "call-tool": { class: "unknown" },
  // Trace self-analysis tools are strictly read-only.
  "trace-overview": { class: "read" },
  "trace-query": { class: "read" },
  "trace-inspect": { class: "read" },
  // Skills, deliverables, and the questionnaire.
  "load-skill": { class: "read" },
  "present-deliverable": { class: "read" },
  questionnaire: { class: "interact" },
  // Bot management.
  "list-bots": { class: "read" },
  "get-bot": { class: "read" },
  "create-bot": { class: "mutate" },
  "update-bot": { class: "mutate" },
  // Automation management.
  "automation-list": { class: "read" },
  "automation-create": { class: "mutate" },
  "automation-update": { class: "mutate" },
  "automation-delete": { class: "mutate" },
  // Memory Tools stay outside `mutate`, so Read-Only can still use them.
  "memory-list": { class: "unknown", fastPath: true },
  "memory-read": { class: "unknown", fastPath: true },
  "memory-write": { class: "unknown", fastPath: true },
  "memory-edit": { class: "unknown", fastPath: true },
  "memory-delete": { class: "unknown", fastPath: true },
  "search-transcripts": { class: "unknown", fastPath: true },
  "read-transcript": { class: "unknown", fastPath: true },
  // Session coordination tools change no workspace content.
  "list-agents": { class: "unknown", fastPath: true },
  "create-subagent": { class: "unknown", fastPath: true },
  "send-message": { class: "unknown", fastPath: true },
  "stop-agent": { class: "unknown", fastPath: true },
  "job-list": { class: "unknown", fastPath: true },
  "job-output": { class: "unknown", fastPath: true },
  "job-kill": { class: "unknown", fastPath: true },
  "timer-list": { class: "unknown", fastPath: true },
  "timer-set": { class: "unknown", fastPath: true },
  "timer-cancel": { class: "unknown", fastPath: true },
} as const satisfies Readonly<Record<string, BuiltinToolRule>>;

/** Read the rule for one built-in Tool, or `undefined` for any other Tool name. */
export function builtinToolRule(toolName: string): BuiltinToolRule | undefined {
  return Object.hasOwn(BUILTIN_TOOLS, toolName)
    ? BUILTIN_TOOLS[toolName as keyof typeof BUILTIN_TOOLS]
    : undefined;
}

/** Read the built-in table. An unknown Tool becomes unknown, which is safer than read. */
export function classifyTool(toolName: string): ApprovalClass {
  return builtinToolRule(toolName)?.class ?? "unknown";
}

/**
 * MCP annotations to classes.
 *
 * An annotation is a third-party claim, so treat it as untrusted: only a clear
 * read-only claim is read, only a destructive claim is mutate, the rest is unknown.
 */
export function classifyAnnotations(
  annotations?: McpToolAnnotations
): ApprovalClass {
  if (annotations?.destructiveHint === true) {
    return "mutate";
  }

  if (annotations?.readOnlyHint === true) {
    return "read";
  }

  return "unknown";
}
