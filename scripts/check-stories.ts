/**
 * Reject a new dialog that ships without a Storybook story.
 *
 * A dialog is the one surface where the eye catches what the suites cannot: a trigger
 * that renders a wire value, a field with no label, a state that is reachable and wrong.
 * `vp check`, the unit tests, and a browser case all passed while six select triggers in
 * one dialog showed `default`, `inherit`, and `fake/fake-fast`; a story would have shown
 * it in one screenshot.
 *
 * The rule is narrow on purpose: an **added** file under `packages/ui/src/blocks/**` whose
 * name carries `dialog` needs a sibling `<name>.stories.tsx`. It reads the change, not the
 * history, so a dialog that predates the rule is not this change's work.
 *
 * Usage: `tsx scripts/check-stories.ts --base <ref>`.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

const baseIndex = process.argv.indexOf("--base");
const base = baseIndex === -1 ? "origin/main" : process.argv[baseIndex + 1];
const baseRef = base === undefined ? "origin/main" : base;

/** A new dialog under the interface blocks, which is the surface the rule is about. */
const DIALOG = /^packages\/ui\/src\/blocks\/.*dialog.*\.tsx$/u;

const addedByDiff = execFileSync(
  "git",
  [
    "diff",
    baseRef,
    "--name-only",
    "--diff-filter=A",
    "--",
    "packages/ui/src/blocks",
  ],
  { cwd: ROOT, encoding: "utf-8" }
);
// A dialog written but not committed is still this change's dialog.
const untracked = execFileSync(
  "git",
  [
    "ls-files",
    "--others",
    "--exclude-standard",
    "--",
    "packages/ui/src/blocks",
  ],
  { cwd: ROOT, encoding: "utf-8" }
);

const added = `${addedByDiff}\n${untracked}`
  .split("\n")
  .filter(
    (file) =>
      file.length > 0 && DIALOG.test(file) && !file.endsWith(".stories.tsx")
  );

const problems: string[] = [];

for (const dialog of added) {
  const story = dialog.replace(/\.tsx$/u, ".stories.tsx");

  if (!existsSync(path.join(ROOT, story))) {
    problems.push(`${dialog} ships without ${story}`);
  }
}

if (problems.length === 0) {
  console.log("[ui] every dialog a change adds has a story");
} else {
  for (const problem of problems) {
    console.error(`[ui] ${problem}`);
  }
  console.error(
    "[ui] a dialog needs a story: it is the only surface that shows what the suites cannot"
  );
  process.exitCode = 1;
}
