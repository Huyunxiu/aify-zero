import { realpath } from "node:fs/promises";
import { dirname, parse, sep } from "node:path";

import { formatAllowRule } from "@workspace/agent-client";
import type {
  AllowRule,
  ApprovalRuleSuggestion,
  PersistentAllowRuleScope,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import { isInsideRoots, resolveTargetPath } from "@workspace/sandbox";

import {
  matchesCommandAllowRule,
  suggestShellAllowRule,
} from "./shell-parser.js";

/** Resolve the closest existing ancestor via realpath so nested non-existent targets cannot hide an external symlink. */
async function resolveDeepestPath(absolute: string): Promise<string> {
  const { root } = parse(absolute);
  const trail: string[] = [];
  let cursor = absolute;

  while (cursor !== root) {
    try {
      const real = await realpath(cursor);
      let joined = real;
      for (let i = trail.length - 1; i >= 0; i -= 1) {
        joined = joined.endsWith(sep)
          ? `${joined}${trail[i]!}`
          : `${joined}${sep}${trail[i]!}`;
      }
      return joined;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) {
        break;
      }
      const tail = cursor.slice(
        parent.endsWith(sep) ? parent.length : parent.length + 1
      );
      trail.push(tail);
      cursor = parent;
    }
  }

  return await resolveTargetPath(absolute, true);
}

/** Reject any path whose segments include `.git` (hooks, config, or worktree pointer files). */
export function hasGitSegment(pathValue: string): boolean {
  return pathValue.split(/[\\/]+/u).some((segment) => segment === ".git");
}

async function resolveInputTarget(
  inputPath: string,
  sandbox: Sandbox
): Promise<{ raw: string; resolved: string }> {
  const raw = sandbox.resolvePath(inputPath);
  const resolved = await resolveDeepestPath(raw);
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
  if (
    hasGitSegment(inputPath) ||
    hasGitSegment(raw) ||
    hasGitSegment(resolved)
  ) {
    return false;
  }

  const resolvedRoots = await Promise.all(
    projectDirs.map((dir) => resolveDeepestPath(sandbox.resolvePath(dir)))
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

export type AllowRuleMatchTarget = {
  toolName: string;
  input: unknown;
};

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
      const command = readStringField(target.input, "command");
      if (!command) {
        return false;
      }
      return matchesCommandAllowRule(
        rule.tokens,
        command,
        rule.tool === "powershell" ? "powershell" : "bash"
      );
    }

    case "mcp": {
      return target.toolName === rule.toolName;
    }

    case "path": {
      if (target.toolName !== rule.tool) {
        return false;
      }
      const pathValue = readStringField(target.input, "path");
      if (!pathValue) {
        return false;
      }
      const { raw, resolved } = await resolveInputTarget(pathValue, sandbox);
      if (
        hasGitSegment(pathValue) ||
        hasGitSegment(raw) ||
        hasGitSegment(resolved)
      ) {
        return false;
      }
      const resolvedRuleDir = await resolveDeepestPath(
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
  mcpServerName?: string;
  isMcp?: boolean;
};

/**
 * Compute the suggested Allow Rule (`'xx'`) for an approval request.
 *
 * Returns `undefined` for `questionnaire`, `.git` paths, and compound,
 * unparseable, or dangerous shell commands.
 */
export async function suggestAllowRule(
  target: AllowRuleMatchTarget,
  options: SuggestAllowRuleOptions
): Promise<ApprovalRuleSuggestion | undefined> {
  const { toolName, input } = target;
  const { persistentScope, sandbox, mcpServerName, isMcp } = options;

  if (toolName === "questionnaire") {
    return undefined;
  }

  let rule: AllowRule | undefined;

  if (toolName === "bash" || toolName === "powershell") {
    const command = readStringField(input, "command");
    if (!command) {
      return undefined;
    }
    const tokens = suggestShellAllowRule(
      command,
      toolName === "powershell" ? "powershell" : "bash"
    );
    if (!tokens) {
      return undefined;
    }
    rule = { kind: "command", tool: toolName, tokens };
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
    if (
      hasGitSegment(pathValue) ||
      hasGitSegment(raw) ||
      hasGitSegment(resolved)
    ) {
      return undefined;
    }
    const dir = dirname(resolved);
    if (!dir || hasGitSegment(dir)) {
      return undefined;
    }
    rule = { kind: "path", tool: toolName, dir };
  } else if (toolName === "web-fetch") {
    const url = readStringField(input, "url");
    const host = url ? parseUrlHost(url) : undefined;
    if (!host) {
      return undefined;
    }
    rule = { kind: "host", tool: "web-fetch", host };
  } else if (isMcp || mcpServerName || toolName.includes("__")) {
    rule = {
      kind: "mcp",
      toolName,
      ...(mcpServerName ? { serverName: mcpServerName } : {}),
    };
  } else {
    rule = { kind: "tool", toolName };
  }

  return {
    rule,
    label: formatAllowRule(rule),
    persistentScope,
  };
}
