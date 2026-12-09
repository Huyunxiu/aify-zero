/**
 * The directories of this repository, from a worktree or from the main checkout.
 *
 * A worktree holds its own ignored files, and `.e2e/` is one of them. The browser and the
 * unpacked system libraries therefore usually live in the main checkout, so a command must
 * look in both places.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/** The root of the checkout that runs the command. */
export const repoRoot = path.resolve(import.meta.dirname, "..");

/** The checkout that holds the shared `.git` directory. */
function mainCheckout(): string | undefined {
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: repoRoot,
      encoding: "utf-8",
    }).trim();
    return path.dirname(path.resolve(repoRoot, common));
  } catch {
    return undefined;
  }
}

/** The first existing directory of a relative path: this checkout, then the main one. */
export function findInRepository(relative: string): string | undefined {
  for (const root of [repoRoot, mainCheckout()]) {
    if (root === undefined) {
      continue;
    }
    const candidate = path.join(root, relative);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}
