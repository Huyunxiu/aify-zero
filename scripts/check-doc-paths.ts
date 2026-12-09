/**
 * Reject a document line that names a path the repository does not have.
 *
 * A document is a map: `docs/testing/e2e.md` sends a reader to a case, and
 * `features/README.md` sends an acceptance pass to a page. A path that moved leaves the
 * map pointing at a room that is gone, and nothing reads it until a person walks there.
 *
 * The check reads the Markdown a change touches, not the whole history: an old plan may
 * name code that has since moved, and rewriting every one of them is not this change's
 * work. A line names a path when it carries an inline code span whose first segment is a
 * top-level entry of this repository; a span with a wildcard, a placeholder, a URL, or a
 * line number after the path is still a path, so `file.ts:12-20` is read as the file.
 *
 * Usage: `tsx scripts/check-doc-paths.ts --base <ref>`. It reads the working tree, so a
 * document that is not committed yet is checked too; in CI the working tree is the commit.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { addedLines } from "./comment-language.js";

const ROOT = path.resolve(import.meta.dirname, "..");

/** Top-level entries of this repository, so a path can be told from a word with a slash. */
const TOPS = new Set(
  execFileSync("git", ["ls-tree", "--name-only", "HEAD"], {
    cwd: ROOT,
    encoding: "utf-8",
  })
    .split("\n")
    .filter((entry) => entry.length > 0)
);

/** A span that describes instead of naming: wildcards, placeholders, URLs, absolutes. */
const DESCRIPTIVE = /[*<>{}?]|\$|:\/\/|^\/|^~/u;

const baseIndex = process.argv.indexOf("--base");
const base = baseIndex === -1 ? "origin/main" : process.argv[baseIndex + 1];
const baseRef = base === undefined ? "origin/main" : base;

/** A path the change names, with a line suffix and a trailing slash removed. */
function normalize(token: string): string {
  return token
    .replace(/:\d+(?:-\d+)?$/u, "")
    .replace(/[.,;:)]+$/u, "")
    .replace(/\/$/u, "");
}

/** One inline code span per entry; a fenced block is code, not a path list. */
function inlineSpans(line: string): string[] {
  return [...line.matchAll(/`([^`\n]+)`/gu)].map((match) => match[1] ?? "");
}

function isRepositoryPath(token: string): boolean {
  if (DESCRIPTIVE.test(token) || !token.includes("/")) {
    return false;
  }
  const first = token.split("/")[0] ?? "";
  return TOPS.has(first);
}

/** A path git ignores is a runtime file or an output: absent from the tree by design. */
function isIgnored(token: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "--quiet", token], { cwd: ROOT });
    return true;
  } catch {
    return false;
  }
}

const diff = execFileSync(
  "git",
  ["diff", baseRef, "-U0", "--no-color", "--", "*.md"],
  { cwd: ROOT, encoding: "utf-8" }
);

const touched = addedLines(diff);
const problems: string[] = [];
// A document written but not committed is still this change's document: every one of its
// lines is new, so every line is read.
const untracked = execFileSync(
  "git",
  ["ls-files", "--others", "--exclude-standard", "--", "*.md"],
  { cwd: ROOT, encoding: "utf-8" }
)
  .split("\n")
  .filter((file) => file.length > 0);

for (const file of [...touched.keys(), ...untracked]) {
  const text = existsSync(path.join(ROOT, file))
    ? execFileSync("cat", [file], { cwd: ROOT, encoding: "utf-8" })
    : execFileSync("git", ["show", `HEAD:${file}`], {
        cwd: ROOT,
        encoding: "utf-8",
      });
  const lines = text.split("\n");
  const seen = new Set<string>();

  const lineNumbers =
    touched.get(file) ??
    new Set(text.split("\n").map((_line, index) => index + 1));

  for (const lineNumber of lineNumbers) {
    for (const span of inlineSpans(lines[lineNumber - 1] ?? "")) {
      for (const raw of span.split(/[\s,;]+/u)) {
        const token = normalize(raw);
        if (!isRepositoryPath(token) || seen.has(token) || isIgnored(token)) {
          continue;
        }
        seen.add(token);

        if (!existsSync(path.join(ROOT, token))) {
          problems.push(`${file}:${lineNumber} names ${token}`);
        }
      }
    }
  }
}

if (problems.length === 0) {
  console.log("[docs] every path a changed line names exists");
} else {
  for (const problem of problems) {
    console.error(`[docs] ${problem}`);
  }
  console.error(
    "[docs] a changed document names a path the repository does not have; move the reference with the file"
  );
  process.exitCode = 1;
}
