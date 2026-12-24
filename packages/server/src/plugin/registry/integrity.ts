import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import {
  isFloatingVersionPin,
  isValidGitCommitSha,
  isValidSemver,
} from "@workspace/shared/plugin";
import type { ResolvedPin } from "@workspace/shared/plugin";

import { ApiError } from "../../errors";
import { assertExistingPathContained } from "../path-containment";

const SKIPPED_HASH_ENTRIES = new Set([
  ".git",
  "metadata.json",
  "__pycache__",
  "__pypackages__",
]);

interface HashedFileEntry {
  readonly relPath: string;
  readonly rawBytes: Buffer;
}

function normalizeTextBytes(buf: Buffer): Buffer {
  // Match skills-lock.json v2: text files (no NUL byte) normalize CRLF to LF; binary files stay raw.
  if (buf.includes(0)) {
    return buf;
  }
  const text = buf.toString("utf-8");
  if (!text.includes("\r\n")) {
    return buf;
  }
  return Buffer.from(text.replaceAll("\r\n", "\n"), "utf-8");
}

function collectFilesRecursively(
  rootReal: string,
  currentDir: string,
  prefix: string,
  visitedDirs: Set<string>,
  out: HashedFileEntry[]
): void {
  const currentReal = realpathSync(currentDir);
  if (visitedDirs.has(currentReal)) {
    throw new ApiError("PLUGIN_PATH_CONTAINMENT_VIOLATION", {
      data: {
        path: prefix || ".",
        reason: `Symlink directory cycle detected at "${prefix || "."}".`,
      },
    });
  }
  visitedDirs.add(currentReal);
  try {
    const entries = readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIPPED_HASH_ENTRIES.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        // Strictly reject symlinks that escape the package root.
        const targetReal = assertExistingPathContained(rootReal, fullPath);
        const targetStat = lstatSync(targetReal);
        if (targetStat.isDirectory()) {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          collectFilesRecursively(rootReal, targetReal, rel, visitedDirs, out);
        } else if (targetStat.isFile()) {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          out.push({
            relPath: rel,
            rawBytes: normalizeTextBytes(readFileSync(targetReal)),
          });
        }
        continue;
      }

      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (stat.isDirectory()) {
        collectFilesRecursively(rootReal, fullPath, rel, visitedDirs, out);
      } else if (stat.isFile()) {
        out.push({
          relPath: rel,
          rawBytes: normalizeTextBytes(readFileSync(fullPath)),
        });
      }
    }
  } finally {
    visitedDirs.delete(currentReal);
  }
}

/**
 * Compute deterministic `dir-sha256:<hex>` integrity digest over a package or
 * standalone Skill directory.
 *
 * Hashing rules match the published `skills-lock.json` v2 specification:
 * raw UTF-8 path ordering, CRLF -> LF normalization for text files, and
 * `path\0<decimalByteLength>\0<content>` fed into one SHA-256 stream.
 */
export function computeDirectoryIntegrity(dirPath: string): string {
  const rootReal = realpathSync(dirPath);
  const files: HashedFileEntry[] = [];
  collectFilesRecursively(rootReal, rootReal, "", new Set(), files);

  files.sort((a, b) =>
    Buffer.compare(Buffer.from(a.relPath), Buffer.from(b.relPath))
  );

  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(Buffer.from(file.relPath, "utf-8"));
    hash.update(Buffer.from([0]));
    hash.update(Buffer.from(String(file.rawBytes.byteLength), "ascii"));
    hash.update(Buffer.from([0]));
    hash.update(file.rawBytes);
  }
  return `dir-sha256:${hash.digest("hex")}`;
}

/** Compute an integrity digest (`sha256:<hex>` or `sha512:<hex>`) over raw bytes. */
export function computeBufferIntegrity(
  bytes: Buffer | Uint8Array,
  algorithm: "sha256" | "sha512" = "sha256"
): string {
  const hex = createHash(algorithm).update(bytes).digest("hex");
  return `${algorithm}:${hex}`;
}

/**
 * Verify raw bytes against an expected `sha256:<hex>`, `sha512:<hex>`,
 * `sha256-<base64>`, or `sha512-<base64>` digest.
 */
export function verifyBufferIntegrity(
  canonicalId: string,
  bytes: Buffer | Uint8Array,
  expected: string
): void {
  const trimmed = expected.trim();
  const hexMatch = /^(sha256|sha512):([0-9a-f]{64,128})$/i.exec(trimmed);
  if (hexMatch) {
    const algo = hexMatch[1]!.toLowerCase() as "sha256" | "sha512";
    const expectedHex = hexMatch[2]!.toLowerCase();
    const actualHex = createHash(algo).update(bytes).digest("hex");
    if (actualHex !== expectedHex) {
      throw new ApiError("PLUGIN_INTEGRITY_MISMATCH", {
        data: {
          canonicalId,
          expected: `${algo}:${expectedHex}`,
          actual: `${algo}:${actualHex}`,
        },
      });
    }
    return;
  }

  const sriMatch = /^(sha256|sha512)-([A-Za-z0-9+/=]+)$/.exec(trimmed);
  if (sriMatch) {
    const algo = sriMatch[1]!.toLowerCase() as "sha256" | "sha512";
    const expectedB64 = sriMatch[2]!;
    const actualB64 = createHash(algo).update(bytes).digest("base64");
    if (actualB64 !== expectedB64) {
      throw new ApiError("PLUGIN_INTEGRITY_MISMATCH", {
        data: {
          canonicalId,
          expected: `${algo}-${expectedB64}`,
          actual: `${algo}-${actualB64}`,
        },
      });
    }
    return;
  }

  throw new ApiError("PLUGIN_INTEGRITY_MISMATCH", {
    data: {
      canonicalId,
      expected: trimmed,
      actual: "unsupported-digest-format",
    },
  });
}

/** Verify a directory against an expected `dir-sha256:<hex>` (or raw 64-hex) digest. */
export function verifyDirectoryIntegrity(
  canonicalId: string,
  dirPath: string,
  expected: string
): void {
  const trimmed = expected.trim().toLowerCase();
  const normalizedExpected = trimmed.startsWith("dir-sha256:")
    ? trimmed
    : /^[0-9a-f]{64}$/.test(trimmed)
      ? `dir-sha256:${trimmed}`
      : null;

  const actual = computeDirectoryIntegrity(dirPath);
  if (normalizedExpected === null || actual !== normalizedExpected) {
    throw new ApiError("PLUGIN_INTEGRITY_MISMATCH", {
      data: {
        canonicalId,
        expected: trimmed,
        actual,
      },
    });
  }
}

/**
 * Assert that a resolved lock pin satisfies ADR-0089 immutability rules:
 * - Rejects floating tags (`@latest`, `latest`, `*`, `main`, etc.).
 * - Requires an exact SemVer `version` or 40-char lowercase Git `commitSha`.
 * - Requires a non-empty `integrity` digest.
 */
export function assertImmutableLockPin(
  canonicalId: string,
  pin: ResolvedPin
): void {
  if (pin.version !== undefined && isFloatingVersionPin(pin.version)) {
    throw new ApiError("PLUGIN_PIN_INVALID", {
      data: {
        canonicalId,
        reason: `Floating version tag "${pin.version}" is rejected at lock time.`,
      },
    });
  }
  if (pin.commitSha !== undefined && !isValidGitCommitSha(pin.commitSha)) {
    throw new ApiError("PLUGIN_PIN_INVALID", {
      data: {
        canonicalId,
        reason: `Git commitSha "${pin.commitSha}" must be a 40-character lowercase hexadecimal SHA.`,
      },
    });
  }
  const hasExactSemver =
    pin.version !== undefined && isValidSemver(pin.version);
  const hasCommitSha =
    pin.commitSha !== undefined && isValidGitCommitSha(pin.commitSha);
  if (!hasExactSemver && !hasCommitSha) {
    throw new ApiError("PLUGIN_PIN_INVALID", {
      data: {
        canonicalId,
        reason:
          "Remote install must pin an exact SemVer version or a 40-character Git commitSha.",
      },
    });
  }
  if (!pin.integrity || pin.integrity.trim() === "") {
    throw new ApiError("PLUGIN_PIN_INVALID", {
      data: {
        canonicalId,
        reason: "Remote install must include an integrity digest.",
      },
    });
  }
}
