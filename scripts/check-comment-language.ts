/**
 * Reject a Chinese comment on a line a change adds.
 *
 * Usage: `tsx scripts/check-comment-language.ts [--base <ref>] [file ...]`.
 * Without `--base`, `vp staged` passes the staged paths; with no arguments the
 * script asks Git for every staged file. With `--base`, the script reads the
 * working tree against that ref, including untracked files. The rule and the
 * reading live in `comment-language.ts`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { addedLines, commentViolations } from "./comment-language.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const SOURCE_FILE = /\.(?:ts|tsx)$/u;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/** `--base <ref>` sets the ref a change is read against; without it the index is read. */
function baseRef(): string | undefined {
  const index = process.argv.indexOf("--base");
  return index === -1 ? undefined : process.argv[index + 1];
}

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf-8",
    maxBuffer: GIT_MAX_BUFFER,
  });
}

function lines(output: string): string[] {
  return output.split("\n").filter((entry) => entry.length > 0);
}

function untrackedPaths(): Set<string> {
  return new Set(lines(git(["ls-files", "--others", "--exclude-standard"])));
}

function changedPaths(base: string | undefined): string[] {
  if (base === undefined) {
    return lines(git(["diff", "--cached", "--name-only", "--diff-filter=ACM"]));
  }
  const tracked = lines(
    git(["diff", base, "--name-only", "--diff-filter=ACM"])
  );
  return [...new Set([...tracked, ...untrackedPaths()])];
}

/** The content a change adds: the index entry in staged mode, or the file on disk. */
function contentFor(file: string, base: string | undefined): string {
  if (base === undefined) {
    try {
      return git(["show", `:${file}`]);
    } catch {
      return readFileSync(path.join(ROOT, file), "utf-8");
    }
  }
  return readFileSync(path.join(ROOT, file), "utf-8");
}

const base = baseRef();
const named = process.argv.slice(2).filter((argument, index, all) => {
  const before = all[index - 1];
  return argument !== "--base" && before !== "--base";
});

const candidates = (named.length > 0 ? named : changedPaths(base)).filter(
  (file) => SOURCE_FILE.test(file)
);

if (candidates.length > 0) {
  const diff = git([
    "diff",
    ...(base === undefined ? ["--cached"] : [base]),
    "-U0",
    "--no-color",
    "--",
    ...candidates,
  ]);
  const touched = addedLines(diff);

  if (base !== undefined) {
    const untracked = untrackedPaths();
    for (const file of candidates) {
      if (!untracked.has(file)) {
        continue;
      }
      const source = readFileSync(path.join(ROOT, file), "utf-8");
      const added = touched.get(file) ?? new Set<number>();
      for (let line = 1; line <= source.split("\n").length; line += 1) {
        added.add(line);
      }
      touched.set(file, added);
    }
  }

  let failures = 0;
  for (const [file, added] of touched) {
    for (const violation of commentViolations(contentFor(file, base), added)) {
      console.error(
        `${file}:${violation.line} ${violation.text}\n` +
          "A new or changed comment must be English. See docs/agents/language.md."
      );
      failures += 1;
    }
  }

  if (failures > 0) {
    process.exitCode = 1;
  }
}
