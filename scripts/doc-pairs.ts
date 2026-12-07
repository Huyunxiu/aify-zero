import path from "node:path";

/** Every defect that the rule can report. */
export type Reason =
  | "copy without a document"
  | "has a copy; delete the manifest entry"
  | "manifest entry has no document"
  | "manifest entry is a copy"
  | "missing copy"
  | "copy missing canonical source banner"
  | "copy has no Chinese text"
  | "English document contains Chinese text"
  | "duplicate ADR number";

/** A defect in one document or in one copy. */
export type Problem = {
  /** The path to look at, relative to the repository root. */
  file: string;
  /** What is wrong, in one clause. */
  reason: Reason;
};

/** Documents end with this suffix. */
const DOCUMENT_SUFFIX = ".md";

/** A copy adds this suffix: `plan.md` has `plan.zh.md`. */
const COPY_SUFFIX = ".zh.md";

/** Paths that hold texts from another repository, or a copy of this one. */
const EXCLUDED_PREFIXES = [
  ".agents/skills/",
  ".agents/worktrees/",
  ".claude/worktrees/",
];

/** A symbolic link to `AGENTS.md`. A link is not a source. */
const EXCLUDED_FILES = new Set(["CLAUDE.md"]);

const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF]/u;

/** Legacy duplicate ADR numeric prefixes frozen so existing links remain stable. */
const LEGACY_DUPLICATE_ADR_NUMBERS = new Set(["0036", "0052", "0053", "0056"]);

const isExcluded = (file: string) =>
  EXCLUDED_FILES.has(file) ||
  EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix));

const isCopy = (file: string) => file.endsWith(COPY_SUFFIX);

/** The document that `docs/plan.zh.md` copies. */
const sourceOf = (copy: string) =>
  `${copy.slice(0, -COPY_SUFFIX.length)}${DOCUMENT_SUFFIX}`;

/** The copy that `docs/plan.md` needs. */
const copyOf = (document: string) =>
  `${document.slice(0, -DOCUMENT_SUFFIX.length)}${COPY_SUFFIX}`;

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** The documents that are still Chinese. */
export const readManifest = (text: string): string[] => {
  const parsed: unknown = JSON.parse(text);
  const documents =
    typeof parsed === "object" && parsed !== null && "documents" in parsed
      ? parsed.documents
      : undefined;

  if (!isStringList(documents)) {
    throw new Error("the manifest needs a documents list of paths");
  }

  return documents;
};

function stripCodeSpans(text: string): string {
  return text.replaceAll(/```[\s\S]*?```/gu, "").replaceAll(/`[^`\n]*`/gu, "");
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function hasCanonicalBanner(copyPath: string, content: string): boolean {
  const sourceBase = escapeRegExp(path.posix.basename(sourceOf(copyPath)));
  const head = content.split("\n").slice(0, 12).join("\n");
  const pattern = new RegExp(
    `(?:>\\s*)?中文副本。以\\s*(?:\`${sourceBase}\`|\\[\`?${sourceBase}\`?\\]\\([^)]+\\))\\s*为准。`,
    "u"
  );
  return pattern.test(head);
}

function hasEnglishDocChineseLeak(file: string, content: string): boolean {
  const withoutCode = stripCodeSpans(content);
  const lines = withoutCode.split("\n");
  const isGlossary = path.posix.basename(file) === "GLOSSARY.md";

  for (const line of lines) {
    if (!HAN.test(line)) {
      continue;
    }
    // Glossaries intentionally show bilingual parentheticals and avoided Chinese synonyms.
    if (
      isGlossary &&
      (/^\s*(?:-\s+)?\*\*/u.test(line) || line.includes("_Avoid_:"))
    ) {
      continue;
    }
    // `language.md` quotes the Chinese mirror banner template as an example.
    if (file === "docs/agents/language.md" && line.includes("中文副本")) {
      continue;
    }
    // `docs/plans/providers.md` lists Chinese provider names in a table.
    if (file === "docs/plans/providers.md") {
      continue;
    }
    return true;
  }

  return false;
}

/**
 * Reports every document that breaks the rule in `docs/agents/language.md`.
 *
 * A document that is not in the manifest needs a copy. A document in the manifest may
 * stay Chinese until someone translates it. A copy needs its document.
 */
export const findProblems = (input: {
  /** Every Markdown file in the repository. */
  files: string[];
  /** The documents that are still Chinese. */
  manifest: string[];
}): Problem[] => {
  const files = new Set(input.files.filter((file) => !isExcluded(file)));
  const manifest = new Set(input.manifest);
  const problems: Problem[] = [];

  for (const file of [...files].toSorted()) {
    if (isCopy(file)) {
      if (!files.has(sourceOf(file))) {
        problems.push({ file, reason: "copy without a document" });
      }
      continue;
    }

    if (manifest.has(file) || files.has(copyOf(file))) {
      continue;
    }

    problems.push({ file, reason: "missing copy" });
  }

  for (const file of input.manifest) {
    if (!files.has(file)) {
      problems.push({ file, reason: "manifest entry has no document" });
      continue;
    }

    if (isCopy(file)) {
      problems.push({ file, reason: "manifest entry is a copy" });
      continue;
    }

    if (files.has(copyOf(file))) {
      problems.push({ file, reason: "has a copy; delete the manifest entry" });
    }
  }

  return problems;
};

/**
 * Reports content and numbering defects across tracked Markdown files:
 * - every `.zh.md` copy must open with its canonical source banner and hold Chinese prose
 * - every English document not in the manifest must avoid Chinese prose outside code
 * - new ADRs must not reuse an existing numeric prefix
 */
export const findContentProblems = (input: {
  files: ReadonlyMap<string, string>;
  manifest: string[];
}): Problem[] => {
  const manifest = new Set(input.manifest);
  const problems: Problem[] = [];
  const adrNumbers = new Map<string, string[]>();

  for (const [file, content] of [...input.files.entries()].toSorted((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    if (isExcluded(file)) {
      continue;
    }

    if (isCopy(file)) {
      if (!hasCanonicalBanner(file, content)) {
        problems.push({ file, reason: "copy missing canonical source banner" });
      }
      if (!HAN.test(stripCodeSpans(content))) {
        problems.push({ file, reason: "copy has no Chinese text" });
      }
      continue;
    }

    if (!manifest.has(file) && hasEnglishDocChineseLeak(file, content)) {
      problems.push({ file, reason: "English document contains Chinese text" });
    }

    if (file.startsWith("docs/adr/")) {
      const match = /^(\d{4})-/u.exec(path.posix.basename(file));
      if (match?.[1]) {
        const list = adrNumbers.get(match[1]) ?? [];
        list.push(file);
        adrNumbers.set(match[1], list);
      }
    }
  }

  for (const [num, files] of adrNumbers.entries()) {
    if (files.length > 1 && !LEGACY_DUPLICATE_ADR_NUMBERS.has(num)) {
      for (const file of files) {
        problems.push({ file, reason: "duplicate ADR number" });
      }
    }
  }

  return problems;
};
