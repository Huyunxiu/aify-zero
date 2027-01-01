#!/usr/bin/env node
/**
 * Standalone stdio MCP server entry point for `@aify/deepseek-tools`.
 *
 * Allows the exact same plugin package to be distributed as an external
 * `@official` Registry plugin over stdio without rewriting any tool logic.
 */
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";

import { DEFAULT_DEEPSEEK_BASE_URL } from "./client";
import type { DeepSeekClientConfig } from "./client";
import { handleDeepSeekToolsRpc } from "./mcp-server";

export function createStdioClientConfig(
  env: NodeJS.ProcessEnv = process.env
): DeepSeekClientConfig {
  const apiKey = env.DEEPSEEK_API_KEY?.trim() ?? "";
  const baseURL = env.DEEPSEEK_BASE_URL?.trim() || DEFAULT_DEEPSEEK_BASE_URL;
  const localization = env.DEEPSEEK_LOCALIZATION?.trim() || undefined;
  return {
    apiKey,
    baseURL,
    ...(localization === undefined ? {} : { localization }),
  };
}

export function startDeepSeekToolsStdioServer(
  env: NodeJS.ProcessEnv = process.env
): void {
  const config = createStdioClientConfig(env);
  const rl = createInterface({
    input: process.stdin,
    crlfDelay: Number.POSITIVE_INFINITY,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    void handleDeepSeekToolsRpc(config, parsed)
      .then((response) => {
        if (response !== undefined) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      })
      .catch((error: unknown) => {
        if (typeof parsed.id === "string" || typeof parsed.id === "number") {
          process.stdout.write(
            `${JSON.stringify({
              jsonrpc: "2.0",
              id: parsed.id,
              error: {
                code: -32_603,
                message: error instanceof Error ? error.message : String(error),
              },
            })}\n`
          );
        }
      });
  });
}

function isMainEntry(): boolean {
  if (process.argv[1] === undefined) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(import.meta.filename);
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  startDeepSeekToolsStdioServer();
}
