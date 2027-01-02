/**
 * Check the local verification-guide claims, or report failure when read from a diff.
 *
 * Usage: `tsx scripts/check-verify-guide.ts --base <ref>`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { addedLines } from "./comment-language.js";
import {
  findUncoveredPanelViews,
  findUnmappedE2eCases,
  parsePickableViews,
} from "./e2e-guide-coverage.js";
import { findStaleGuideClaims } from "./verify-guide-claims.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const baseIndex = argv.indexOf("--base");
const baseRef = argv[baseIndex + 1] ?? "origin/main";

const git = (args: readonly string[]): string =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf-8" });

const changedPaths = git(["diff", baseRef, "--name-only", "--diff-filter=ACMR"])
  .split("\n")
  .filter((file) => file.length > 0);
const untrackedPaths = git([
  "ls-files",
  "--others",
  "--exclude-standard",
  "--",
  "e2e",
])
  .split("\n")
  .filter((file) => file.length > 0);
const changedE2ePaths = [...new Set([...changedPaths, ...untrackedPaths])];
const diff = git(["diff", baseRef, "-U0", "--no-color", "--", "*.md"]);
const touched = addedLines(diff);

const documents = changedPaths
  .filter(
    (file) => file.startsWith("docs/verify-aify-zero/") && file.endsWith(".md")
  )
  .map((file) => ({
    file,
    addedLines: touched,
    source: readFileSync(path.join(ROOT, file), "utf-8"),
  }));

const problems = findStaleGuideClaims({
  changedPaths,
  documents,
});
const e2eGuide = readFileSync(
  path.join(ROOT, "docs", "testing", "e2e.md"),
  "utf-8"
);
const featureMap = readFileSync(
  path.join(ROOT, "docs", "verify-aify-zero", "features", "README.md"),
  "utf-8"
);
const unmappedE2e = findUnmappedE2eCases({
  changedPaths: changedE2ePaths,
  e2eGuide,
  featureMap,
});
const pickableViews = parsePickableViews(
  readFileSync(
    path.join(
      ROOT,
      "packages",
      "ui",
      "src",
      "blocks",
      "session-panel",
      "views.tsx"
    ),
    "utf-8"
  )
);
const uncoveredPanelViews =
  pickableViews.length === 0
    ? []
    : findUncoveredPanelViews({ pickableViews, e2eGuide, featureMap });
if (
  problems.length === 0 &&
  unmappedE2e.length === 0 &&
  uncoveredPanelViews.length === 0 &&
  pickableViews.length > 0
) {
  process.exit(0);
}

for (const problem of problems) {
  console.error(
    `${problem.file}:${problem.line}: stale claim "${problem.claim}" while this change ships the Capabilities UI. Update the verification guide.`
  );
}
for (const problem of unmappedE2e) {
  console.error(
    `${problem.file}: add this case to docs/testing/e2e.md Cases by surface and docs/verify-aify-zero/features/README.md.`
  );
}
if (pickableViews.length === 0) {
  console.error(
    "packages/ui/src/blocks/session-panel/views.tsx: cannot read PICKABLE_VIEWS. Update scripts/e2e-guide-coverage.ts."
  );
}
for (const problem of uncoveredPanelViews) {
  if (problem.kind === "unmapped-view") {
    console.error(
      `${problem.view}: add a browser e2e case to VIEW_E2E_CASES in scripts/e2e-guide-coverage.ts and map it in docs/testing/e2e.md Cases by surface and docs/verify-aify-zero/features/README.md, or add the reason to VIEW_E2E_EXCEPTIONS.`
    );
  } else {
    const target =
      problem.kind === "missing-surface"
        ? "docs/testing/e2e.md Cases by surface"
        : "docs/verify-aify-zero/features/README.md";
    console.error(
      `${problem.file}: add this case to ${target} for the ${problem.view} panel view.`
    );
  }
}
process.exit(1);
