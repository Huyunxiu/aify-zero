/**
 * Reject a document line that names a path the repository does not have, and reject a
 * document that still names a path this change removes.
 *
 * A document is a map: `docs/testing/e2e.md` sends a reader to a case, and
 * `features/README.md` sends an acceptance pass to a page. A path that moved leaves the
 * map pointing at a room that is gone, and nothing reads it until a person walks there.
 *
 * For missing paths, the check reads the Markdown a change touches, not the whole
 * history: an old plan may name code that has since moved, and rewriting every one of
 * them is not this change's work. A line names a path when it carries an inline code
 * span whose first segment is a top-level entry of this repository; a span with a
 * wildcard, a placeholder, a URL, or a line number after the path is still a path, so
 * `file.ts:12-20` is read as the file.
 *
 * For a path that the change deletes or renames away, the check reads every Markdown
 * file, because a document that names that path is stale now.
 *
 * Usage: `tsx scripts/check-doc-paths.ts --base <ref>`. It reads the working tree, so a
 * document that is not committed yet is checked too; in CI the working tree is the commit.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { addedLines } from "./comment-language.js";
import { removedPathsFromNameStatus, scanDocument } from "./doc-paths.js";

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

/** The symlink to `AGENTS.md` is a link, not a source. */
const EXCLUDED_DOCUMENTS = new Set(["CLAUDE.md"]);

const baseIndex = process.argv.indexOf("--base");
const base = baseIndex === -1 ? "origin/main" : process.argv[baseIndex + 1];
const baseRef = base === undefined ? "origin/main" : base;

/** A path git ignores is a runtime file or an output: absent from the tree by design. */
function isIgnored(token: string): boolean {
  try {
    execFileSync("git", ["check-ignore", "--quiet", token], { cwd: ROOT });
    return true;
  } catch {
    return false;
  }
}

/** Read a working-tree document, or the committed one when the change deleted it. */
function readDocument(file: string): string {
  const absolute = path.join(ROOT, file);
  return existsSync(absolute)
    ? readFileSync(absolute, "utf-8")
    : execFileSync("git", ["show", `HEAD:${file}`], {
        cwd: ROOT,
        encoding: "utf-8",
      });
}

const allLines = (source: string): number[] =>
  source.split("\n").map((_line, index) => index + 1);

const diff = execFileSync(
  "git",
  ["diff", baseRef, "-U0", "--no-color", "--", "*.md"],
  { cwd: ROOT, encoding: "utf-8" }
);

const touched = addedLines(diff);
const problems = new Set<string>();

const removed = new Set(
  removedPathsFromNameStatus(
    execFileSync(
      "git",
      ["diff", "--name-status", "-z", "--diff-filter=DR", baseRef],
      { cwd: ROOT, encoding: "utf-8" }
    )
  )
);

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
  const source = readDocument(file);
  const references = scanDocument({
    source,
    lines: touched.get(file) ?? allLines(source),
    topLevels: TOPS,
    accept: (token) => !isIgnored(token),
  });

  for (const reference of references) {
    if (removed.has(reference.path)) {
      continue;
    }
    if (!existsSync(path.join(ROOT, reference.path))) {
      problems.add(`${file}:${reference.line} names ${reference.path}`);
    }
  }
}

if (removed.size > 0) {
  const markdown = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "*.md"],
    { cwd: ROOT, encoding: "utf-8" }
  )
    .split("\n")
    .filter(
      (file) =>
        file.length > 0 &&
        !EXCLUDED_DOCUMENTS.has(file) &&
        existsSync(path.join(ROOT, file))
    );

  for (const file of markdown) {
    const source = readFileSync(path.join(ROOT, file), "utf-8");
    const references = scanDocument({
      source,
      lines: allLines(source),
      topLevels: TOPS,
      extraPaths: removed,
    });

    for (const reference of references) {
      if (removed.has(reference.path)) {
        problems.add(
          `${file}:${reference.line} names removed path ${reference.path}`
        );
      }
    }
  }
}

if (problems.size === 0) {
  console.log("[docs] every named path exists");
} else {
  for (const problem of problems) {
    console.error(`[docs] ${problem}`);
  }
  console.error(
    "[docs] a document names a path that does not exist or that this change removed; update the reference with the file"
  );
  process.exitCode = 1;
}
