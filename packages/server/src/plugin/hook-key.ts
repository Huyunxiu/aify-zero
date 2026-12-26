import { createHash } from "node:crypto";
import path from "node:path";

import type {
  PluginHookEvent,
  PluginHookHandlerSpec,
} from "@workspace/shared/plugin";

import { PLUGIN_ROOT_TOKEN } from "./path-containment";

const SCRIPT_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".sh",
  ".bash",
  ".zsh",
  ".py",
  ".rb",
  ".pl",
  ".php",
  ".ps1",
  ".bat",
  ".cmd",
]);

function toPosix(value: string): string {
  return value.replaceAll("\\", "/");
}

function normalizePathRelativeToPluginRoot(
  raw: string,
  pluginRoot?: string
): string {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, "");
  if (trimmed === "") {
    return "";
  }
  const posixRaw = toPosix(trimmed);
  if (posixRaw.startsWith(PLUGIN_ROOT_TOKEN)) {
    const rest = posixRaw.slice(PLUGIN_ROOT_TOKEN.length).replace(/^\/+/, "");
    return rest === "" ? PLUGIN_ROOT_TOKEN : `${PLUGIN_ROOT_TOKEN}/${rest}`;
  }
  if (pluginRoot !== undefined && pluginRoot !== "") {
    const posixRoot = toPosix(path.resolve(pluginRoot)).replace(/\/+$/, "");
    if (posixRaw === posixRoot) {
      return PLUGIN_ROOT_TOKEN;
    }
    if (posixRaw.startsWith(`${posixRoot}/`)) {
      const rest = posixRaw.slice(posixRoot.length + 1).replace(/^\/+/, "");
      return `${PLUGIN_ROOT_TOKEN}/${rest}`;
    }
  }
  if (posixRaw.startsWith("./")) {
    return `${PLUGIN_ROOT_TOKEN}/${posixRaw.slice(2).replace(/^\/+/, "")}`;
  }
  return posixRaw;
}

function splitCommandTokens(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (const ch of command) {
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function looksLikeScriptToken(token: string, pluginRoot?: string): boolean {
  const trimmed = token.trim();
  if (trimmed === "" || trimmed.startsWith("-")) {
    return false;
  }
  if (
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith(PLUGIN_ROOT_TOKEN)
  ) {
    return true;
  }
  if (pluginRoot !== undefined && pluginRoot !== "") {
    const posixRoot = toPosix(path.resolve(pluginRoot)).replace(/\/+$/, "");
    if (toPosix(trimmed).startsWith(`${posixRoot}/`)) {
      return true;
    }
  }
  const ext = path.posix.extname(toPosix(trimmed)).toLowerCase();
  return SCRIPT_EXTENSIONS.has(ext);
}

/**
 * Normalize a Plugin Hook command token so `${PLUGIN_ROOT}` and expanded paths
 * produce the same stable identity across upgrades and rollbacks.
 */
export function normalizeHookCommand(
  handler: Pick<PluginHookHandlerSpec, "command" | "args">,
  pluginRoot?: string
): string {
  const rawToken =
    handler.args !== undefined
      ? handler.command
      : (splitCommandTokens(handler.command)[0] ?? handler.command);
  return normalizePathRelativeToPluginRoot(rawToken, pluginRoot);
}

/**
 * Extract the normalized primary script path executed by one Plugin Hook,
 * ignoring minor CLI flag tweaks so `stableHookKey` stays stable across updates.
 */
export function extractHookScriptPath(
  handler: Pick<PluginHookHandlerSpec, "command" | "args">,
  pluginRoot?: string
): string {
  const candidates =
    handler.args !== undefined
      ? handler.args
      : splitCommandTokens(handler.command).slice(1);

  for (const token of candidates) {
    if (looksLikeScriptToken(token, pluginRoot)) {
      return normalizePathRelativeToPluginRoot(token, pluginRoot);
    }
  }
  return "";
}

/**
 * Single authoritative component key for one Plugin Hook (ADR 0089 §6.3):
 * - Explicit `handler.id`: `hook:<id>`
 * - Anonymous hook: `hook:<event>:<8-hex>` derived from `(event, command, scriptPath)`,
 *   ignoring minor CLI flag tweaks and list reordering.
 */
export function stableHookKey(
  event: PluginHookEvent,
  handler: Pick<PluginHookHandlerSpec, "id" | "command" | "args">,
  pluginRoot?: string
): string {
  if (handler.id && handler.id.trim() !== "") {
    return `hook:${handler.id.trim()}`;
  }
  const normalizedCommand = normalizeHookCommand(handler, pluginRoot);
  const normalizedScriptPath = extractHookScriptPath(handler, pluginRoot);
  const digest = createHash("sha256")
    .update(JSON.stringify([event, normalizedCommand, normalizedScriptPath]))
    .digest("hex")
    .slice(0, 8);
  return `hook:${event}:${digest}`;
}
