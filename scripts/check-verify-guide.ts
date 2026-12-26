/**
 * Check the local verification-guide claims, or report failure when read from a diff.
 *
 * Usage: `tsx scripts/check-verify-guide.ts --base <ref>`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { addedLines } from "./comment-language.js";
import { findStaleGuideClaims } from "./verify-guide-claims.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const baseIndex = argv.indexOf("--base");
const baseRef = argv[baseIndex + 1] ?? "origin/main";

const git = (args: readonly string[]): string =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf-8" });

const changedPaths = git(["diff", baseRef, "--name-only", "--diff-filter=ACMR"])
  .split("\n")
  .filter((file) => file.length > 0);
const diff = git(["diff", baseRef, "-U0", "--no-color", "--", "*.md"]);
const touched = addedLines(diff);

const documents = changedPaths
  .filter(
    (file) => file.startsWith("docs/verify-aify-zero/") && file.endsWith(".md")
  )
  .map((file) => ({
    file,
    addedLines: touched,
    source: readFileSync(path.join(ROOT, file), "utf-8"),
  }));

const problems = findStaleGuideClaims({
  changedPaths,
  documents,
});
if (problems.length === 0) {
  process.exit(0);
}

for (const problem of problems) {
  console.error(
    `${problem.file}:${problem.line}: stale claim "${problem.claim}" while this change ships the Capabilities UI. Update the verification guide.`
  );
}
process.exit(1);
