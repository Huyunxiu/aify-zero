// Commit message checks: Conventional Commits 1.0.0 plus repo rules.
// .vite-hooks/commit-msg runs commitlint with this config.
import { readdirSync } from "node:fs";

const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF]/u;
const TICKET_KEY = /\bAIFY0-\d+\b/iu;

const directories = (name: "apps" | "packages"): string[] =>
  readdirSync(new URL(`${name}/`, import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

/**
 * `apps/server` hosts the HTTP API and `packages/server` holds server domain logic,
 * so the application scope uses `api` to avoid colliding with `server`.
 */
const APP_SCOPES: Record<string, string> = { server: "api" };

const OTHER_SCOPES = ["deps", "docs", "e2e", "repo"];

const scopes = [
  ...new Set([
    ...directories("packages"),
    ...directories("apps").map((name) => APP_SCOPES[name] ?? name),
    ...OTHER_SCOPES,
  ]),
].toSorted((left, right) => left.localeCompare(right));

type ParsedCommit = {
  header?: string | null;
  subject?: string | null;
  raw?: string | null;
};

/** Reject Linear ticket keys in the commit subject; they belong in `Refs:`. */
export function checkNoTicketInSubject(
  parsed: ParsedCommit
): [boolean, string] {
  const text = parsed.subject ?? parsed.header ?? "";
  if (TICKET_KEY.test(text)) {
    return [
      false,
      "Do not put the Linear key in the subject; put `Refs: AIFY0-<n>` in the footer.",
    ];
  }
  return [true, ""];
}

/** Reject Chinese characters outside backticked UI quotes in commit messages. */
export function checkEnglishCommitMessage(
  parsed: ParsedCommit
): [boolean, string] {
  const raw = parsed.raw ?? parsed.header ?? "";
  const withoutQuotes = raw.replaceAll(/`[^`]*`/gu, "");
  if (HAN.test(withoutQuotes)) {
    return [
      false,
      "Commit messages must be English; wrap quoted non-English UI labels in backticks.",
    ];
  }
  return [true, ""];
}

export default {
  extends: ["@commitlint/config-conventional"],
  plugins: [
    {
      rules: {
        "no-ticket-in-subject": checkNoTicketInSubject,
        "english-commit-message": checkEnglishCommitMessage,
      },
    },
  ],
  rules: {
    "scope-enum": [2, "always", scopes],
    "no-ticket-in-subject": [2, "always"],
    "english-commit-message": [2, "always"],
  },
};
