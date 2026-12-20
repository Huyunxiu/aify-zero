/**
 * Reject a new ThemeProvider setting that has no glossary term.
 *
 * The ThemeProvider is the public seam for the theme, the mode, and the Icon Style. A new
 * setting is a new concept, and CODING_STANDARDS.md says that a concept gets its word in
 * the package GLOSSARY.md first. The check reads the working tree, so it also reads a
 * setting that is not committed yet.
 *
 * Usage: `tsx scripts/check-provider-glossary.ts --base <ref>`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  glossaryTerms,
  missingGlossaryTerms,
  newProviderSettingKeys,
  suggestedTerm,
} from "./provider-glossary.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const PROVIDER_FILE = "packages/ui/src/blocks/theme-provider.tsx";
const GLOSSARY_FILE = "packages/ui/GLOSSARY.md";

function readBaseSource(baseRef: string): string | undefined {
  try {
    return execFileSync("git", ["show", `${baseRef}:${PROVIDER_FILE}`], {
      cwd: ROOT,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

function main(): void {
  const baseIndex = process.argv.indexOf("--base");
  const base = baseIndex === -1 ? "origin/main" : process.argv[baseIndex + 1];
  const baseRef = base === undefined ? "origin/main" : base;

  try {
    execFileSync("git", ["rev-parse", "--verify", baseRef], {
      cwd: ROOT,
      stdio: "ignore",
    });
  } catch {
    console.error(`[glossary] base ref ${baseRef} was not found`);
    process.exitCode = 1;
    return;
  }

  const currentSource = readFileSync(path.join(ROOT, PROVIDER_FILE), "utf-8");
  const settings = newProviderSettingKeys(
    readBaseSource(baseRef),
    currentSource
  );
  const glossary = readFileSync(path.join(ROOT, GLOSSARY_FILE), "utf-8");
  const missing = missingGlossaryTerms(settings, glossaryTerms(glossary));

  if (missing.length === 0) {
    console.log("[glossary] every new ThemeProvider setting has a term");
    return;
  }

  for (const setting of missing) {
    console.error(
      `[glossary] ${PROVIDER_FILE}: new ThemeProvider setting \`${setting}\` has no term in ${GLOSSARY_FILE}. Add a term such as "${suggestedTerm(setting)}" and use it in the code.`
    );
  }

  process.exitCode = 1;
}

main();
