import {
  isForbiddenHostEnvVar,
  isSafeSecretTransportUrl,
  MANAGED_SECRET_ENV_NAME_PATTERN,
} from "@workspace/shared/plugin";

import { ApiError } from "../../errors";
import { redactSecrets } from "../secrets/redactor";

const PLACEHOLDER_PATTERN = /\$\{([^}]+)\}/g;
const ENV_NAME_PATTERN = MANAGED_SECRET_ENV_NAME_PATTERN;
const SECRET_KEY_PATTERN = /^secret\.([a-zA-Z0-9._-]+)$/;

/** Reject URLs carrying embedded plaintext username/password credentials. */
export function assertNoUrlCredentials(rawUrl: string): void {
  const trimmed = rawUrl.trim();
  if (trimmed === "") {
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Non-URL locators (e.g. local path or GitHub owner/repo) are checked elsewhere.
    return;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new ApiError("REGISTRY_AUTH_INVALID", {
      data: {
        reason:
          "Plaintext credentials embedded in Registry or Git URLs are prohibited.",
      },
    });
  }
}

/**
 * Validate configured HTTP Registry auth headers.
 *
 * Enforces ADR-0089 rules:
 * - Prohibits `headersHelper` shell command auth.
 * - Requires `${ENV_VAR}` or `${secret.<key>}` placeholders on every auth header (no plaintext credentials).
 * - Blocks host-internal env vars (`AIFY_PROVIDER_KEY_*`, `AIFY_SECRET_MASTER_KEY`, etc.).
 * - Rejects non-loopback `http://` URLs and URL-embedded credentials when auth headers are present.
 */
export function validateRegistryAuthHeaders(
  headers: Readonly<Record<string, string>>,
  targetUrl?: string
): void {
  if (targetUrl !== undefined) {
    assertNoUrlCredentials(targetUrl);
  }
  const entries = Object.entries(headers);
  if (entries.length === 0) {
    return;
  }

  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    const lower = name.toLowerCase();
    if (
      name === "" ||
      lower === "headershelper" ||
      lower === "headers-helper"
    ) {
      throw new ApiError("REGISTRY_AUTH_INVALID", {
        data: {
          reason:
            'Shell-based "headersHelper" authentication is prohibited in Phase 1.',
        },
      });
    }
    if (rawValue.includes("\r") || rawValue.includes("\n")) {
      throw new ApiError("REGISTRY_AUTH_INVALID", {
        data: { reason: `Header "${name}" contains illegal line breaks.` },
      });
    }

    const matches = [...rawValue.matchAll(PLACEHOLDER_PATTERN)];
    if (matches.length === 0) {
      throw new ApiError("REGISTRY_AUTH_INVALID", {
        data: {
          reason: `Auth header "${name}" must reference a host environment variable (\${ENV_VAR}) or secret (\${secret.<key>}) instead of plaintext credentials.`,
        },
      });
    }

    for (const match of matches) {
      const expr = match[1]?.trim() ?? "";
      const secretMatch = SECRET_KEY_PATTERN.exec(expr);
      if (secretMatch) {
        continue;
      }
      if (!ENV_NAME_PATTERN.test(expr)) {
        throw new ApiError("REGISTRY_AUTH_INVALID", {
          data: {
            reason: `Header "${name}" contains an invalid placeholder "\${${expr}}". Use \${ENV_VAR} or \${secret.<key>}.`,
          },
        });
      }
      if (isForbiddenHostEnvVar(expr)) {
        throw new ApiError("REGISTRY_AUTH_INVALID", {
          data: {
            reason: `Environment variable "${expr}" is reserved for host internals and cannot be referenced by a Registry header.`,
          },
        });
      }
    }
  }

  if (
    targetUrl !== undefined &&
    targetUrl.trim() !== "" &&
    !isSafeSecretTransportUrl(targetUrl)
  ) {
    throw new ApiError("REGISTRY_AUTH_INVALID", {
      data: {
        reason:
          "Authenticated Registry requests require https:// or a loopback localhost URL.",
      },
    });
  }
}

export interface ResolveRegistryAuthHeadersOptions {
  readonly headers: Readonly<Record<string, string>>;
  readonly targetUrl: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly secretLookup?: (key: string) => string | undefined;
}

export interface ResolvedRegistryAuthHeaders {
  readonly headers: Record<string, string>;
  readonly secretValues: readonly string[];
}

/**
 * Resolve validated Registry auth header templates at request time and return
 * both the materialized headers and the resolved secret values for redaction.
 */
export function resolveRegistryAuthHeaders(
  options: ResolveRegistryAuthHeadersOptions
): ResolvedRegistryAuthHeaders {
  const entries = Object.entries(options.headers);
  if (entries.length === 0) {
    return { headers: {}, secretValues: [] };
  }

  validateRegistryAuthHeaders(options.headers, options.targetUrl);
  const env = options.env ?? process.env;
  const resolved: Record<string, string> = {};
  const secretValues: string[] = [];

  for (const [name, template] of entries) {
    const value = template.replaceAll(
      PLACEHOLDER_PATTERN,
      (_full, exprRaw: string) => {
        const expr = exprRaw.trim();
        const secretMatch = SECRET_KEY_PATTERN.exec(expr);
        let replacement: string | undefined;
        if (secretMatch) {
          const [, key] = secretMatch;
          replacement =
            key === undefined ? undefined : options.secretLookup?.(key);
          if (replacement === undefined || replacement === "") {
            throw new ApiError("REGISTRY_AUTH_INVALID", {
              data: {
                reason: `Registry secret "${expr}" is not configured.`,
              },
            });
          }
        } else {
          replacement = env[expr];
          if (replacement === undefined || replacement === "") {
            throw new ApiError("REGISTRY_AUTH_INVALID", {
              data: {
                reason: `Registry environment variable "${expr}" is not set.`,
              },
            });
          }
        }
        secretValues.push(replacement);
        return replacement;
      }
    );
    resolved[name] = value;
  }

  return { headers: resolved, secretValues };
}

/**
 * Redact active Registry auth header values and their URL-encoded forms.
 *
 * Uses `minLength: 4` for short header tokens while sharing the single
 * redactor engine with Managed Secret runtime redaction (`minLength: 8`).
 */
export function redactRegistrySecrets(
  text: string,
  secretValues: readonly string[]
): string {
  return redactSecrets(text, secretValues, { minLength: 4 });
}
