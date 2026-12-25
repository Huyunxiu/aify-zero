import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { isValidGitCommitSha } from "@workspace/shared/plugin";
import { installSkills, resolveSource, searchSkills } from "skills";

import { ApiError } from "../../errors";
import {
  assertNoUrlCredentials,
  redactRegistrySecrets,
  resolveRegistryAuthHeaders,
} from "./registry-auth";
import type {
  GitRunnerPort,
  RegistryFetchFn,
  RuntimeProbePort,
  SkillsClientPort,
} from "./types";

const execFileAsync = promisify(execFile);

const GIT_SAFE_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "submodule.recurse=false",
] as const;

const MAX_REDIRECT_HOPS = 5;

export interface AuthenticatedHttpRequestOptions {
  readonly url: string;
  readonly namespace: string;
  readonly fetch: RegistryFetchFn;
  readonly authHeaders: Readonly<Record<string, string>>;
  /**
   * When set, `authHeaders` are only attached if `url` matches this origin
   * and are stripped on any cross-origin 3xx redirect.
   */
  readonly allowedAuthOrigin?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly secretLookup?: (key: string) => string | undefined;
  readonly accept?: string;
}

/** Return the URL origin (`scheme://host[:port]`) or `null` when `rawUrl` is not a URL. */
export function tryOriginOf(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

function originOf(rawUrl: string): string | null {
  return tryOriginOf(rawUrl);
}

/**
 * Perform one authenticated HTTP GET using validated placeholder headers,
 * scoping auth headers strictly to `allowedAuthOrigin`, stripping auth headers
 * on cross-origin redirects, and redacting resolved secrets from errors.
 */
export async function fetchRegistryBuffer(
  options: AuthenticatedHttpRequestOptions
): Promise<{
  readonly status: number;
  readonly bytes: Buffer;
  readonly contentType: string;
}> {
  assertNoUrlCredentials(options.url);

  let currentUrl = options.url;
  const targetOrigin = originOf(currentUrl);
  const authOrigin = options.allowedAuthOrigin ?? targetOrigin;
  const canSendAuthInitial =
    authOrigin !== null && targetOrigin !== null && targetOrigin === authOrigin;

  const { headers: resolvedAuth, secretValues } = canSendAuthInitial
    ? resolveRegistryAuthHeaders({
        headers: options.authHeaders,
        targetUrl: currentUrl,
        env: options.env,
        secretLookup: options.secretLookup,
      })
    : { headers: {}, secretValues: [] };

  let response: Response | undefined;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    assertNoUrlCredentials(currentUrl);
    const hopOrigin = originOf(currentUrl);
    const sendAuthOnHop =
      authOrigin !== null && hopOrigin !== null && hopOrigin === authOrigin;

    const requestHeaders: Record<string, string> = {
      ...(options.accept === undefined ? {} : { Accept: options.accept }),
      ...(sendAuthOnHop ? resolvedAuth : {}),
    };

    try {
      response = await options.fetch(currentUrl, {
        method: "GET",
        headers: requestHeaders,
        redirect: "manual",
      });
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : String(error);
      throw new ApiError("REGISTRY_UNAVAILABLE", {
        data: {
          namespace: options.namespace,
          reason: redactRegistrySecrets(rawMessage, secretValues),
        },
        cause: error,
      });
    }

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get("location")
    ) {
      if (hop === MAX_REDIRECT_HOPS) {
        throw new ApiError("REGISTRY_UNAVAILABLE", {
          data: {
            namespace: options.namespace,
            reason: `Registry redirect limit exceeded for ${options.url}.`,
          },
        });
      }
      currentUrl = new URL(
        response.headers.get("location")!,
        currentUrl
      ).toString();
      continue;
    }

    break;
  }

  if (!response) {
    throw new ApiError("REGISTRY_UNAVAILABLE", {
      data: {
        namespace: options.namespace,
        reason: `No HTTP response received from ${options.url}.`,
      },
    });
  }

  const arrayBuffer = await response.arrayBuffer();
  return {
    status: response.status,
    bytes: Buffer.from(arrayBuffer),
    contentType: response.headers.get("content-type") ?? "",
  };
}

/** Fetch and parse JSON from one Registry URL with secret redaction on errors. */
export async function fetchRegistryJson(
  options: AuthenticatedHttpRequestOptions
): Promise<{ readonly status: number; readonly data: unknown }> {
  const result = await fetchRegistryBuffer({
    ...options,
    accept: options.accept ?? "application/json",
  });
  if (result.status < 200 || result.status >= 300) {
    return { status: result.status, data: null };
  }
  try {
    return {
      status: result.status,
      data: JSON.parse(result.bytes.toString("utf-8")) as unknown,
    };
  } catch (error) {
    throw new ApiError("REGISTRY_UNAVAILABLE", {
      data: {
        namespace: options.namespace,
        reason: `Registry returned invalid JSON from ${options.url}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      },
      cause: error,
    });
  }
}

/**
 * Default Git runner reusing host Git credentials while strictly disabling
 * Git hooks (`core.hooksPath=/dev/null`) and recursive submodules.
 */
export function createDefaultGitRunner(): GitRunnerPort {
  const gitEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
  };

  return {
    async resolveRef(repoUrl: string, ref?: string): Promise<string> {
      const trimmedRef = ref?.trim();
      if (trimmedRef && isValidGitCommitSha(trimmedRef)) {
        return trimmedRef;
      }

      const queryRef = trimmedRef && trimmedRef !== "" ? trimmedRef : "HEAD";
      const { stdout } = await execFileAsync(
        "git",
        [...GIT_SAFE_ARGS, "ls-remote", repoUrl, queryRef],
        { env: gitEnv, timeout: 30_000 }
      );
      const firstLine = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      if (!firstLine) {
        throw new Error(
          `Could not resolve Git ref "${queryRef}" in ${repoUrl}.`
        );
      }
      const [sha] = firstLine.split(/\s+/);
      if (!sha || !isValidGitCommitSha(sha.toLowerCase())) {
        throw new Error(`Invalid Git commit SHA resolved for "${queryRef}".`);
      }
      return sha.toLowerCase();
    },

    async cloneAtCommit(
      repoUrl: string,
      commitSha: string,
      targetDir: string
    ): Promise<void> {
      if (!isValidGitCommitSha(commitSha)) {
        throw new Error(`Expected 40-char commitSha, received "${commitSha}".`);
      }
      await execFileAsync(
        "git",
        [...GIT_SAFE_ARGS, "clone", "--no-checkout", repoUrl, targetDir],
        { env: gitEnv, timeout: 60_000 }
      );
      await execFileAsync(
        "git",
        [...GIT_SAFE_ARGS, "-C", targetDir, "checkout", "--detach", commitSha],
        { env: gitEnv, timeout: 30_000 }
      );
      rmSync(path.join(targetDir, ".git"), { recursive: true, force: true });
    },
  };
}

/** Default host command availability probe using `which`/`where`. */
export function createDefaultRuntimeProbe(): RuntimeProbePort {
  const cache = new Map<string, boolean>();
  const lookupCmd = process.platform === "win32" ? "where" : "which";

  return {
    async hasCommand(command: string): Promise<boolean> {
      const cached = cache.get(command);
      if (cached !== undefined) {
        return cached;
      }
      try {
        await execFileAsync(lookupCmd, [command], { timeout: 5000 });
        cache.set(command, true);
        return true;
      } catch {
        cache.set(command, false);
        return false;
      }
    },
  };
}

/** Default wrapper around the official `skills` ESM programmatic API. */
export function createDefaultSkillsClient(): SkillsClientPort {
  return {
    searchSkills,
    resolveSource,
    installSkills,
  };
}
