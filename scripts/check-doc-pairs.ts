import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { findProblems, readManifest } from "./doc-pairs.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const MANIFEST = path.join(ROOT, "scripts/doc-pairs.manifest.json");
const baseIndex = process.argv.indexOf("--base");
const base = baseIndex === -1 ? undefined : process.argv[baseIndex + 1];

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf-8" });
}

/**
 * Markdown documents the working tree changed against the base ref. Untracked
 * documents count: a file written but not committed is still this change's file.
 */
function changedDocuments(): string[] {
  if (base === undefined) {
    return [];
  }
  const tracked = git(["diff", base, "--name-only", "--diff-filter=ACMR"])
    .split("\n")
    .filter((file) => file.endsWith(".md"));
  const untracked = git([
    "ls-files",
    "--others",
    "--exclude-standard",
    "--",
    "*.md",
  ])
    .split("\n")
    .filter((file) => file.length > 0);
  return [...new Set([...tracked, ...untracked])];
}

/**
 * Every Markdown file that git tracks, plus the new ones that git does not ignore.
 *
 * A file that git tracks but the disk does not have is dropped: the check reads the
 * files, not the index.
 */
const listMarkdown = (): string[] =>
  execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.md"],
    { cwd: ROOT, encoding: "utf-8" }
  )
    .split("\n")
    .filter((file) => file.length > 0 && existsSync(path.join(ROOT, file)));

const problems = findProblems({
  files: listMarkdown(),
  manifest: readManifest(readFileSync(MANIFEST, "utf-8")),
  changed: changedDocuments(),
});

if (problems.length === 0) {
  console.log("[docs] every document has its copy");
} else {
  for (const problem of problems) {
    console.error(`[docs] ${problem.file}: ${problem.reason}`);
  }
  process.exitCode = 1;
}
