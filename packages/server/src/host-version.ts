import { readFileSync } from "node:fs";

import { HOST_VERSION_ENV } from "@workspace/shared/plugin";

/** Read the non-empty `version` field from a package.json file, or undefined. */
export function readPackageVersion(
  packageJsonPath: string
): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      version?: unknown;
    };
    return typeof parsed.version === "string" && parsed.version.trim() !== ""
      ? parsed.version.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve the standalone API server's host version.
 *
 * An explicit `AIFY_HOST_VERSION` wins in runtime resolution, so return
 * undefined while it is set. Otherwise prefer the build-injected version and
 * then the desktop package version beside a source checkout.
 */
export function resolveStandaloneHostVersion(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly bundledVersion?: string;
  readonly desktopPackagePath?: string;
}): string | undefined {
  const configured = input.env[HOST_VERSION_ENV]?.trim();
  if (configured !== undefined && configured !== "") {
    return undefined;
  }
  const bundled = input.bundledVersion?.trim();
  if (bundled !== undefined && bundled !== "") {
    return bundled;
  }
  return input.desktopPackagePath === undefined
    ? undefined
    : readPackageVersion(input.desktopPackagePath);
}
