import matter from "gray-matter";

/** One single-line entry of the front matter: `key: value`. */
const FRONT_MATTER_ENTRY = /^([\w-]+):[ \t]+(.*)$/u;

/** A value the parser already delimits, so it needs no quotes. */
const SELF_DELIMITING = /^["'[{|>]/u;

/** The front matter of one file, and whether the reader had to repair it. */
export type ParsedSkillSource = {
  parsed: matter.GrayMatterFile<string>;
  recovered: boolean;
};

/** The trimmed value of a front matter field, when it holds a string. */
export function getStringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

/**
 * Quotes front matter values that hold a colon.
 *
 * YAML reads `description: use this when: it rains` as a mapping inside a
 * scalar and rejects the file. One pair of quotes makes the value one scalar
 * again, which is what the author wrote. Only single-line values change: a
 * value that continues on the next line is a mapping or a block, and its
 * indented lines do not match the entry pattern.
 */
function quoteColonValues(source: string): string {
  const lines = source.split("\n");
  const open = lines.findIndex((line) => line.trim() === "---");
  if (open === -1) {
    return source;
  }
  const close = lines.findIndex(
    (line, index) => index > open && line.trim() === "---"
  );
  if (close === -1) {
    return source;
  }

  const quoted = lines.map((line, index) => {
    if (index <= open || index >= close) {
      return line;
    }
    const entry = FRONT_MATTER_ENTRY.exec(line);
    const key = entry?.[1];
    const value = entry?.[2]?.trim() ?? "";
    if (!key || !value.includes(":") || SELF_DELIMITING.test(value)) {
      return line;
    }
    return `${key}: '${value.replaceAll("'", "''")}'`;
  });

  return quoted.join("\n");
}

/**
 * Reads the front matter of one file.
 *
 * The options object is load-bearing. gray-matter caches the file it read
 * before it parses that file, so a failed parse stays in the cache, and every
 * later parse of the same text returns no front matter instead of the error.
 * An options object turns that cache off, which keeps a failure a failure.
 */
function readFrontMatter(source: string): matter.GrayMatterFile<string> {
  return matter(source, {});
}

/**
 * The parsed source, or nothing when the front matter does not parse.
 *
 * A skill written for another client can carry a value its parser accepts and
 * YAML does not. The second attempt quotes such values; the flag reports that
 * it had to.
 */
export function parseSkillSource(
  source: string
): ParsedSkillSource | undefined {
  try {
    return { parsed: readFrontMatter(source), recovered: false };
  } catch {
    // Try the repaired source below.
  }

  try {
    return {
      parsed: readFrontMatter(quoteColonValues(source)),
      recovered: true,
    };
  } catch {
    return undefined;
  }
}
