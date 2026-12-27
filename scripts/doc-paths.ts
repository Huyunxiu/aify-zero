/**
 * The path rule behind `check-doc-paths`, as code.
 *
 * A document is a map: an inline code span names a repository path. A changed line must
 * name a path that exists, and a path that this change removes must not stay named in
 * any document.
 */

/** One repository path a document line names. */
export type PathReference = {
  readonly line: number;
  readonly path: string;
};

/** A span that describes instead of naming: wildcards, placeholders, URLs, absolutes. */
const DESCRIPTIVE = /[*<>{}?]|\$|:\/\/|^\/|^~/u;

/** One inline code span per entry; a fenced block is code, not a path list. */
export const inlineSpans = (line: string): string[] =>
  [...line.matchAll(/`([^`\n]+)`/gu)].map((match) => match[1] ?? "");

/** A path token with its line suffix and trailing punctuation removed. */
export const normalizePathToken = (token: string): string =>
  token
    .replace(/:\d+(?:-\d+)?$/u, "")
    .replace(/[.,;:)]+$/u, "")
    .replace(/\/$/u, "");

/** A bare Playwright case filename names a file below the `e2e/` top level. */
const E2E_CASE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.e2e\.ts$/u;

/** Resolve a bare e2e case filename to its path below `e2e/`. */
const resolveRepositoryPath = (token: string): string =>
  E2E_CASE_FILENAME.test(token) ? `e2e/${token}` : token;

/** Whether a normalized token names a path below one of the repository's top levels. */
export const isRepositoryPath = (
  token: string,
  topLevels: ReadonlySet<string>
): boolean => {
  if (DESCRIPTIVE.test(token) || !token.includes("/")) {
    return false;
  }
  const first = token.split("/")[0] ?? "";
  return topLevels.has(first);
};

/**
 * The repository paths a document names on the given lines.
 *
 * The result keeps one entry for each path, at its first matching line. A path is
 * reported when it is below a top level, when it is a bare `*.e2e.ts` case name
 * (resolved below `e2e/`), or when `extraPaths` names it exactly.
 *
 * @param input.source - the whole document, because line numbers count from 1.
 * @param input.lines - the line numbers to read.
 * @param input.topLevels - the repository's top-level entries.
 * @param input.accept - reports paths to keep; a rejected path is not reported.
 * @param input.extraPaths - exact paths to report even when they have no slash.
 */
export function scanDocument(input: {
  readonly source: string;
  readonly lines: Iterable<number>;
  readonly topLevels: ReadonlySet<string>;
  readonly accept?: (path: string) => boolean;
  readonly extraPaths?: ReadonlySet<string>;
}): PathReference[] {
  const sourceLines = input.source.split("\n");
  const wanted = new Set(input.lines);
  const seen = new Set<string>();
  const references: PathReference[] = [];

  for (const lineNumber of [...wanted].toSorted((a, b) => a - b)) {
    const line = sourceLines[lineNumber - 1];
    if (line === undefined) {
      continue;
    }
    for (const span of inlineSpans(line)) {
      for (const raw of span.split(/[\s,;]+/u)) {
        const path = resolveRepositoryPath(normalizePathToken(raw));
        const candidate =
          isRepositoryPath(path, input.topLevels) ||
          input.extraPaths?.has(path) === true;
        if (!candidate || seen.has(path)) {
          continue;
        }
        if (input.accept !== undefined && !input.accept(path)) {
          continue;
        }
        seen.add(path);
        references.push({ line: lineNumber, path });
      }
    }
  }

  return references;
}

/**
 * The paths that a change deletes or renames away, from `git diff --name-status -z`.
 *
 * A delete reports its path. A rename reports its old path. Other statuses report
 * nothing.
 */
export function removedPathsFromNameStatus(output: string): string[] {
  const fields = output.split("\0");
  const paths: string[] = [];
  let index = 0;

  while (index < fields.length) {
    const status = fields[index];
    index += 1;
    if (status === undefined || status.length === 0) {
      continue;
    }

    if (status.startsWith("R") || status.startsWith("C")) {
      const from = fields[index];
      index += 2;
      if (status.startsWith("R") && from !== undefined && from.length > 0) {
        paths.push(from);
      }
      continue;
    }

    const path = fields[index];
    index += 1;
    if (status === "D" && path !== undefined && path.length > 0) {
      paths.push(path);
    }
  }

  return paths;
}
