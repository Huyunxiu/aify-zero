import { stat } from "node:fs/promises";
import { posix, win32 } from "node:path";

import type { ValidateDirResult } from "../types";

const WINDOWS_DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/u;
const WINDOWS_UNC_ABSOLUTE = /^\\\\[^\\/]+[\\/][^\\/]+/u;

/** Return true when `value` uses Windows drive-letter or UNC absolute syntax. */
export function isWindowsAbsolutePath(value: string): boolean {
  return WINDOWS_DRIVE_ABSOLUTE.test(value) || WINDOWS_UNC_ABSOLUTE.test(value);
}

/** Choose the `node:path` flavor matching `targetPath` syntax (Windows vs POSIX). */
export function pathApiFor(targetPath: string): typeof posix {
  return isWindowsAbsolutePath(targetPath) ? win32 : posix;
}

function isPosixAbsolute(value: string): boolean {
  return posix.isAbsolute(value) && !isWindowsAbsolutePath(value);
}

/** Normalize an absolute directory string using the target OS path semantics. */
export function normalizeOsAbsoluteDir(
  value: string,
  targetOs: "darwin" | "linux" | "win32"
): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (targetOs === "win32") {
    if (!isWindowsAbsolutePath(trimmed)) {
      return null;
    }
    const normalized = win32.normalize(trimmed.replaceAll("/", "\\"));
    if (/^[A-Za-z]:\\$/u.test(normalized)) {
      return normalized;
    }
    return normalized.replace(/\\+$/u, "");
  }

  if (!isPosixAbsolute(trimmed)) {
    return null;
  }
  const normalized = posix.normalize(trimmed);
  return normalized === "/" ? "/" : normalized.replace(/\/+$/u, "");
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

/**
 * Validate a candidate Project directory against the Local Computer's OS syntax
 * and filesystem state.
 *
 * Rejects non-absolute or cross-OS paths (such as Windows paths on POSIX) and
 * rejects existing non-directory files, while allowing not-yet-created absolute
 * directories so project registration remains compatible with planned workspaces.
 */
export async function validateLocalDir(
  inputPath: string,
  options: { readonly platform?: NodeJS.Platform } = {}
): Promise<ValidateDirResult> {
  const platform = options.platform ?? process.platform;
  const targetOs: "darwin" | "linux" | "win32" =
    platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : "linux";

  const normalizedPath = normalizeOsAbsoluteDir(inputPath, targetOs);
  if (normalizedPath === null) {
    return {
      valid: false,
      reason:
        targetOs === "win32"
          ? "Path must be a valid Windows absolute path."
          : "Path must be a valid POSIX absolute path.",
    };
  }

  // Skip host filesystem probing when tests simulate a different OS platform.
  if (platform !== process.platform) {
    return {
      valid: true,
      normalizedPath,
      exists: false,
      isDirectory: false,
    };
  }

  try {
    const info = await stat(normalizedPath);
    if (!info.isDirectory()) {
      return {
        valid: false,
        normalizedPath,
        exists: true,
        isDirectory: false,
        reason: "Path exists and is not a directory.",
      };
    }
    return {
      valid: true,
      normalizedPath,
      exists: true,
      isDirectory: true,
    };
  } catch (error: unknown) {
    if (isErrorCode(error, "ENOENT")) {
      return {
        valid: true,
        normalizedPath,
        exists: false,
        isDirectory: false,
      };
    }
    if (isErrorCode(error, "ENOTDIR")) {
      return {
        valid: false,
        normalizedPath,
        exists: true,
        isDirectory: false,
        reason: "A parent segment of this path is not a directory.",
      };
    }
    return {
      valid: false,
      normalizedPath,
      reason:
        error instanceof Error ? error.message : "Unable to inspect directory.",
    };
  }
}
