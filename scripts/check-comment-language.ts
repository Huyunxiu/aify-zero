/**
 * Reject a Chinese comment on a line a change adds.
 *
 * Usage: `tsx scripts/check-comment-language.ts [--base <ref>] [file ...]`. `vp staged`
 * passes the staged paths; with no arguments the script asks Git for every staged file.
 * `--base` compares against a ref instead, which is the form a CI job uses, where nothing
 * is staged. The rule and the reading live in `comment-language.ts`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { addedLines, commentViolations } from "./comment-language.js";

const SOURCE_FILE = /\.(?:ts|tsx)$/u;

/** `maxBuffer` defaults to 1 MiB, which the diff of a large merge exceeds. */
const MAX_BUFFER = 64 * 1024 * 1024;

/** `--base <ref>` sets the ref a change is read against; without it the index is read. */
function baseRef(): string | undefined {
  const index = process.argv.indexOf("--base");
  return index === -1 ? undefined : process.argv[index + 1];
}

function diffArguments(base: string | undefined, rest: string[]): string[] {
  return base === undefined
    ? ["diff", "--cached", ...rest]
    : ["diff", `${base}...HEAD`, ...rest];
}

function changedPaths(base: string | undefined): string[] {
  const output = execFileSync(
    "git",
    diffArguments(base, ["--name-only", "--diff-filter=ACM"]),
    { encoding: "utf-8" }
  );
  return output.split("\n").filter((path) => path.length > 0);
}

/** The file content a change added: the index entry, or the file on disk without Git. */
function contentFor(path: string, base: string | undefined): string {
  try {
    return execFileSync(
      "git",
      ["show", base === undefined ? `:${path}` : `HEAD:${path}`],
      {
        encoding: "utf-8",
        maxBuffer: MAX_BUFFER,
        stdio: ["ignore", "pipe", "ignore"],
      }
    );
  } catch {
    return readFileSync(path, "utf-8");
  }
}

const base = baseRef();
const named = process.argv.slice(2).filter((argument, index, all) => {
  const before = all[index - 1];
  return argument !== "--base" && before !== "--base";
});

const candidates = (named.length > 0 ? named : changedPaths(base)).filter(
  (path) => SOURCE_FILE.test(path)
);

if (candidates.length > 0) {
  const diff = execFileSync(
    "git",
    diffArguments(base, ["-U0", "--no-color", "--", ...candidates]),
    { encoding: "utf-8", maxBuffer: MAX_BUFFER }
  );

  let failures = 0;
  for (const [path, lines] of addedLines(diff)) {
    for (const violation of commentViolations(contentFor(path, base), lines)) {
      console.error(
        `${path}:${violation.line} ${violation.text}\n` +
          "A new or changed comment must be English. See docs/agents/language.md."
      );
      failures += 1;
    }
  }

  if (failures > 0) {
    process.exitCode = 1;
  }
}
