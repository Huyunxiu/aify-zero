import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";

import { isPackageRelativePath } from "@workspace/shared/plugin";

/** Placeholder token replaced with the Plugin's resolved root directory. */
export const PLUGIN_ROOT_TOKEN = ["$", "{PLUGIN_ROOT}"].join("");

/** Placeholder token replaced with the Plugin's persistent data directory. */
export const PLUGIN_DATA_TOKEN = ["$", "{PLUGIN_DATA}"].join("");

const PLUGIN_ROOT_PREFIX = `${PLUGIN_ROOT_TOKEN}/`;
const PLUGIN_DATA_PREFIX = `${PLUGIN_DATA_TOKEN}/`;

/** Resolved physical root and persistent data directory for one Plugin load. */
export interface PluginPathContext {
  readonly rootReal: string;
  readonly dataDir: string;
}

/** Thrown when a Plugin path reference breaks `./` or `realpath` containment rules. */
export class PathContainmentError extends Error {
  readonly code = "PATH_CONTAINMENT_VIOLATION" as const;
  readonly targetPath: string;

  constructor(targetPath: string, reason: string) {
    super(`Path containment violation for "${targetPath}": ${reason}`);
    this.name = "PathContainmentError";
    this.targetPath = targetPath;
  }
}

/** Whether a filesystem entry (including a dangling symlink) exists at `targetPath`. */
export function lstatExists(targetPath: string): boolean {
  try {
    lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

/** Whether `target` sits inside `root` (or equals `root` when `allowEqual` is true). */
export function isWithinRoot(
  rootReal: string,
  targetReal: string,
  options: { allowEqual?: boolean } = {}
): boolean {
  const rel = path.relative(rootReal, targetReal);
  if (rel === "") {
    return options.allowEqual === true;
  }
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Assert that an existing filesystem path (possibly a symlink) resolves strictly
 * inside `pluginRootReal`.
 *
 * Rejects escaping symlinks, dangling symlinks pointing outside the root, and
 * directory junctions that leave `pluginRootReal`.
 */
export function assertExistingPathContained(
  pluginRootReal: string,
  candidatePath: string,
  options: { allowEqual?: boolean } = {}
): string {
  let stat;
  try {
    stat = lstatSync(candidatePath);
  } catch (error) {
    throw new PathContainmentError(
      candidatePath,
      error instanceof Error ? error.message : "Unable to inspect path."
    );
  }

  let resolved: string;
  try {
    resolved = realpathSync(candidatePath);
  } catch {
    if (stat.isSymbolicLink()) {
      const linkTarget = readlinkSync(candidatePath);
      const hypothetical = path.resolve(
        path.dirname(candidatePath),
        linkTarget
      );
      throw new PathContainmentError(
        candidatePath,
        `Dangling symlink targets "${hypothetical}" outside plugin root.`
      );
    }
    throw new PathContainmentError(
      candidatePath,
      "Unable to resolve realpath inside plugin root."
    );
  }

  if (!isWithinRoot(pluginRootReal, resolved, options)) {
    throw new PathContainmentError(
      candidatePath,
      `Resolved realpath "${resolved}" escapes plugin root "${pluginRootReal}".`
    );
  }

  return resolved;
}

/**
 * Resolve and validate a `./` package-relative reference against `pluginRootReal`.
 *
 * Checks the `./` prefix, prevents lexical `..` traversal, and resolves symlinks
 * via `realpath` whenever the target or an ancestor exists on disk.
 */
export function resolveContainedPackagePath(
  pluginRootReal: string,
  relativeRef: string,
  options: { allowMissing?: boolean; allowRoot?: boolean } = {}
): string {
  if (!isPackageRelativePath(relativeRef)) {
    throw new PathContainmentError(
      relativeRef,
      'Package-relative path must start with "./" and stay inside the package root.'
    );
  }

  const candidate = path.resolve(pluginRootReal, relativeRef);
  if (
    !isWithinRoot(pluginRootReal, candidate, {
      allowEqual: options.allowRoot === true,
    })
  ) {
    throw new PathContainmentError(
      relativeRef,
      `Path "${relativeRef}" traverses outside plugin root.`
    );
  }

  if (candidate === pluginRootReal) {
    return pluginRootReal;
  }

  // Walk upward from candidate to verify every existing ancestor stays contained
  // so a symlinked intermediate directory cannot redirect a missing leaf outside root.
  let probe = candidate;
  while (probe !== pluginRootReal) {
    if (lstatExists(probe)) {
      const resolvedProbe = assertExistingPathContained(pluginRootReal, probe, {
        allowEqual: options.allowRoot === true && probe === candidate,
      });
      if (probe === candidate) {
        return resolvedProbe;
      }
      if (!options.allowMissing) {
        throw new PathContainmentError(
          relativeRef,
          `Referenced path "${relativeRef}" does not exist.`
        );
      }
      const tail = path.relative(probe, candidate);
      return path.join(resolvedProbe, tail);
    }

    const parent = path.dirname(probe);
    if (parent === probe) {
      break;
    }
    probe = parent;
  }

  if (options.allowMissing) {
    return candidate;
  }

  throw new PathContainmentError(
    relativeRef,
    `Referenced path "${relativeRef}" does not exist.`
  );
}

/**
 * Resolve a `stdio` MCP Server or Plugin Hook `cwd` value.
 *
 * Allows `${PLUGIN_DATA}` (or a contained subpath under `${PLUGIN_DATA}/`),
 * `${PLUGIN_ROOT}` (or a contained subpath under `${PLUGIN_ROOT}/`), or a `./`
 * relative path contained inside `ctx.rootReal`.
 */
export function resolveStdioCwd(
  ctx: PluginPathContext,
  rawCwd: string | undefined
): string | undefined {
  if (rawCwd === undefined) {
    return undefined;
  }

  const trimmed = rawCwd.trim();
  if (trimmed === "") {
    return undefined;
  }

  if (trimmed === PLUGIN_DATA_TOKEN) {
    return ctx.dataDir;
  }

  if (trimmed.startsWith(PLUGIN_DATA_PREFIX)) {
    const suffix = trimmed.slice(PLUGIN_DATA_PREFIX.length);
    if (suffix.includes("\0") || suffix.includes("\\")) {
      throw new PathContainmentError(
        rawCwd,
        `Invalid characters in ${PLUGIN_DATA_TOKEN} cwd.`
      );
    }
    const resolved = path.resolve(ctx.dataDir, suffix);
    if (
      !isWithinRoot(path.resolve(ctx.dataDir), resolved, { allowEqual: true })
    ) {
      throw new PathContainmentError(
        rawCwd,
        `stdio cwd escapes "${PLUGIN_DATA_TOKEN}".`
      );
    }
    return resolved;
  }

  if (trimmed === PLUGIN_ROOT_TOKEN) {
    return ctx.rootReal;
  }

  if (trimmed.startsWith(PLUGIN_ROOT_PREFIX)) {
    const suffix = `./${trimmed.slice(PLUGIN_ROOT_PREFIX.length)}`;
    return resolveContainedPackagePath(ctx.rootReal, suffix, {
      allowMissing: false,
      allowRoot: true,
    });
  }

  return resolveContainedPackagePath(ctx.rootReal, trimmed, {
    allowMissing: false,
    allowRoot: true,
  });
}
