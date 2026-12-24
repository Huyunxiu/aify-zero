import { ApiError } from "../../errors";

const PLACEHOLDER_PATTERN = /\$\{([^}]+)\}/g;
const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
const SECRET_KEY_PATTERN = /^secret\.([a-zA-Z0-9._-]+)$/;

const FORBIDDEN_ENV_PREFIXES = ["AIFY_PROVIDER_KEY_"];
const FORBIDDEN_ENV_EXACT = new Set([
  "AIFY_SECRET_MASTER_KEY",
  "AIFY_ACCESS_TOKEN",
  "AIFY_AUTH_SECRET",
  "BETTER_AUTH_SECRET",
]);

/** Whether an environment variable name belongs to host internals and is blocked from Registry auth headers. */
export function isForbiddenRegistryEnvVar(name: string): boolean {
  if (FORBIDDEN_ENV_EXACT.has(name)) {
    return true;
  }
  return FORBIDDEN_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Whether `url` uses HTTPS or a loopback host (`localhost`, `127.0.0.1`, `[::1]`). */
export function isSafeAuthenticatedUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") {
    return true;
  }
  if (parsed.protocol !== "http:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]"
  );
}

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
      if (isForbiddenRegistryEnvVar(expr)) {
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
    !isSafeAuthenticatedUrl(targetUrl)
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

/** Redact active secret values (length >= 4) and their URL-encoded forms from error text. */
export function redactRegistrySecrets(
  text: string,
  secretValues: readonly string[]
): string {
  let output = text;
  for (const secret of secretValues) {
    if (secret.length < 4) {
      continue;
    }
    output = output.replaceAll(secret, "[REDACTED]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      output = output.replaceAll(encoded, "[REDACTED]");
    }
  }
  return output;
}
