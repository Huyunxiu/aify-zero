import { dirname } from "node:path";

import type {
  AllowRule,
  ApprovalRuleSuggestion,
  PersistentAllowRuleScope,
} from "@workspace/agent-client";
import {
  isShellToolName,
  LOCAL_COMPUTER_ID,
  normalizeCommandText,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import { isInsideRoots, resolveDeepestExistingPath } from "@workspace/sandbox";

import type { McpServerOrigin } from "../mcp/runtime.js";
import { resolveShellWorkdir } from "../tools/shell/workdir.js";

/** Reject any path whose segments include `.git` (hooks, config, or worktree pointer files). */
export function hasGitSegment(pathValue: string): boolean {
  return pathValue.split(/[\\/]+/u).some((segment) => segment === ".git");
}

/**
 * Reject a path when its input text, sandbox-resolved form, or real location
 * names a `.git` segment.
 *
 * The fast path, rule matching, and the suggestion all call this, so they share
 * one answer to the question.
 */
function touchesGit(...paths: readonly string[]): boolean {
  return paths.some((pathValue) => hasGitSegment(pathValue));
}

async function resolveInputTarget(
  inputPath: string,
  sandbox: Sandbox
): Promise<{ raw: string; resolved: string }> {
  const raw = sandbox.resolvePath(inputPath);
  const resolved = await resolveDeepestExistingPath(raw);
  return { raw, resolved };
}

/**
 * Return `true` only when `inputPath` resolves inside `projectDirs` (including
 * `Bot Workspace`) and never touches `.git` or external linked worktrees.
 */
export async function isWorkspaceSafeEditPath(
  inputPath: string,
  projectDirs: readonly string[],
  sandbox: Sandbox
): Promise<boolean> {
  if (!inputPath || projectDirs.length === 0) {
    return false;
  }

  const { raw, resolved } = await resolveInputTarget(inputPath, sandbox);
  if (touchesGit(inputPath, raw, resolved)) {
    return false;
  }

  const resolvedRoots = await Promise.all(
    projectDirs.map((dir) =>
      resolveDeepestExistingPath(sandbox.resolvePath(dir))
    )
  );

  return isInsideRoots(resolved, resolvedRoots);
}

function readStringField(input: unknown, key: string): string | undefined {
  if (!input || typeof input !== "object") {
    return undefined;
  }
  const val = (input as Record<string, unknown>)[key];
  return typeof val === "string" ? val : undefined;
}

function parseUrlHost(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).hostname.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/** The absolute directory a shell call runs in; `undefined` when it cannot resolve. */
function resolveCommandCwd(
  input: unknown,
  sandbox: Sandbox
): string | undefined {
  const workdir = readStringField(input, "workdir");
  try {
    return resolveShellWorkdir(workdir, sandbox);
  } catch {
    return undefined;
  }
}

export type AllowRuleMatchTarget = {
  toolName: string;
  input: unknown;
  /** Target Computer id of the running session; defaults to Local Computer when omitted. */
  computerId?: string;
  /** The owning MCP server name, when the caller resolved one. */
  mcpServerName?: string;
  /** Stable identity of the owning MCP server (`host:<id>`, `install:<installId>:<serverKey>`, `repo:<canonicalId>:<serverKey>`). */
  mcpServerIdentity?: string;
  /** Capability Origin of the owning MCP server (`host`, `registry`, or `plugin`). */
  mcpServerOrigin?: McpServerOrigin;
  /** Deterministic digest of `(transport.type, url | command)` for the owning MCP server. */
  mcpTransportDigest?: string;
};

/** Return `true` when one MCP Allow Rule matches the resolved server identity and transport digest. */
export function matchesMcpAllowRule(
  rule: Extract<AllowRule, { kind: "mcp" }>,
  target: AllowRuleMatchTarget
): boolean {
  if (
    target.toolName !== rule.toolName ||
    target.mcpServerName !== rule.serverName
  ) {
    return false;
  }

  // Legacy rules without `serverIdentity` (NULL in SQLite) match `host` origin only.
  if (rule.serverIdentity === undefined || rule.serverIdentity === null) {
    if (target.mcpServerOrigin !== "host") {
      return false;
    }
  } else if (target.mcpServerIdentity !== rule.serverIdentity) {
    return false;
  }

  // When a rule records its transport digest, reject offline transport swaps.
  if (
    rule.transportDigest !== undefined &&
    rule.transportDigest !== null &&
    target.mcpTransportDigest !== rule.transportDigest
  ) {
    return false;
  }

  return true;
}

/** Evaluate whether a single Allow Rule matches the resolved tool call. */
export async function matchesAllowRule(
  rule: AllowRule,
  target: AllowRuleMatchTarget,
  sandbox: Sandbox
): Promise<boolean> {
  if (target.toolName === "questionnaire") {
    return false;
  }

  switch (rule.kind) {
    case "command": {
      if (target.toolName !== rule.tool) {
        return false;
      }
      if (
        rule.computerId !== undefined &&
        (target.computerId ?? LOCAL_COMPUTER_ID) !== rule.computerId
      ) {
        return false;
      }
      const command = readStringField(target.input, "command");
      if (
        command === undefined ||
        normalizeCommandText(command) !== rule.command
      ) {
        return false;
      }
      return resolveCommandCwd(target.input, sandbox) === rule.cwd;
    }

    case "mcp": {
      return matchesMcpAllowRule(rule, target);
    }

    case "path": {
      if (target.toolName !== rule.tool) {
        return false;
      }
      if (
        rule.computerId !== undefined &&
        (target.computerId ?? LOCAL_COMPUTER_ID) !== rule.computerId
      ) {
        return false;
      }
      const pathValue = readStringField(target.input, "path");
      if (!pathValue) {
        return false;
      }
      const { raw, resolved } = await resolveInputTarget(pathValue, sandbox);
      if (touchesGit(pathValue, raw, resolved)) {
        return false;
      }
      const resolvedRuleDir = await resolveDeepestExistingPath(
        sandbox.resolvePath(rule.dir)
      );
      return isInsideRoots(resolved, [resolvedRuleDir]);
    }

    case "host": {
      if (target.toolName !== "web-fetch") {
        return false;
      }
      const url = readStringField(target.input, "url");
      if (!url) {
        return false;
      }
      const host = parseUrlHost(url);
      return host === rule.host.toLowerCase();
    }

    case "tool": {
      // A shell tool rule is an explicit trust of all shell in this scope; the
      // exact command rule is the normal path. Matching is by tool name only.
      return target.toolName === rule.toolName;
    }
    default: {
      return false;
    }
  }
}

/** Return `true` if any Allow Rule in the list matches the tool call. */
export async function matchesAnyAllowRule(
  rules: readonly AllowRule[],
  target: AllowRuleMatchTarget,
  sandbox: Sandbox
): Promise<boolean> {
  for (const rule of rules) {
    if (await matchesAllowRule(rule, target, sandbox)) {
      return true;
    }
  }
  return false;
}

export type SuggestAllowRuleOptions = {
  persistentScope: PersistentAllowRuleScope;
  sandbox: Sandbox;
  /** Computer id stamped onto Bot-scoped command/path Allow Rule suggestions. */
  computerId?: string;
  mcpServerName?: string;
  mcpServerIdentity?: string;
  mcpTransportDigest?: string;
};

/**
 * Compute the suggested Allow Rule for an approval request.
 *
 * Returns `undefined` for `questionnaire`, `.git` paths, a shell call whose
 * working directory cannot resolve, and calls without the field the rule needs.
 */
export async function suggestAllowRule(
  target: AllowRuleMatchTarget,
  options: SuggestAllowRuleOptions
): Promise<ApprovalRuleSuggestion | undefined> {
  const { toolName, input } = target;
  const {
    persistentScope,
    sandbox,
    computerId,
    mcpServerName,
    mcpServerIdentity,
    mcpTransportDigest,
  } = options;
  const botComputerScope =
    persistentScope === "bot" && computerId !== undefined ? { computerId } : {};

  if (toolName === "questionnaire") {
    return undefined;
  }

  let rule: AllowRule | undefined;

  if (isShellToolName(toolName)) {
    const rawCommand = readStringField(input, "command");
    if (rawCommand === undefined) {
      return undefined;
    }
    const command = normalizeCommandText(rawCommand);
    if (command.length === 0) {
      return undefined;
    }
    const cwd = resolveCommandCwd(input, sandbox);
    if (!cwd) {
      return undefined;
    }
    rule = {
      kind: "command",
      tool: toolName,
      command,
      cwd,
      ...botComputerScope,
    };
  } else if (
    toolName === "write-file" ||
    toolName === "edit-file" ||
    toolName === "delete-file"
  ) {
    const pathValue = readStringField(input, "path");
    if (!pathValue) {
      return undefined;
    }
    const { raw, resolved } = await resolveInputTarget(pathValue, sandbox);
    if (touchesGit(pathValue, raw, resolved)) {
      return undefined;
    }
    const dir = dirname(resolved);
    if (!dir || hasGitSegment(dir)) {
      return undefined;
    }
    rule = { kind: "path", tool: toolName, dir, ...botComputerScope };
  } else if (toolName === "web-fetch") {
    const url = readStringField(input, "url");
    const host = url ? parseUrlHost(url) : undefined;
    if (!host) {
      return undefined;
    }
    rule = { kind: "host", tool: "web-fetch", host };
  } else if (mcpServerName !== undefined) {
    rule = {
      kind: "mcp",
      toolName,
      serverName: mcpServerName,
      ...(mcpServerIdentity === undefined
        ? {}
        : { serverIdentity: mcpServerIdentity }),
      ...(mcpTransportDigest === undefined
        ? {}
        : { transportDigest: mcpTransportDigest }),
    };
  } else {
    rule = { kind: "tool", toolName };
  }

  return {
    rule,
    persistentScope,
  };
}
