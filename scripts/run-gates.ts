/**
 * Run the repository verification gates from one command list.
 *
 * Usage:
 *   tsx scripts/run-gates.ts changed [--base <ref>]
 *   tsx scripts/run-gates.ts ready [--base <ref>]
 *
 * `--base` overrides the Git ref that the changed-file checks read against.
 * Without it, the script reads `AIFY_BASE_REF`, then uses `main`.
 */
import { spawnSync } from "node:child_process";

const [mode] = process.argv.slice(2);
if (mode !== "changed" && mode !== "ready") {
  process.stderr.write(
    "Usage: tsx scripts/run-gates.ts <changed|ready> [--base <ref>]\n"
  );
  process.exit(1);
}

const baseIndex = process.argv.indexOf("--base");
const base =
  (baseIndex === -1 ? undefined : process.argv[baseIndex + 1]) ??
  process.env.AIFY_BASE_REF ??
  "main";

const commands: readonly (readonly string[])[] = [
  ["run", "db#db:check"],
  ["run", "check:docs", "--base", base],
  ["run", "check:comments", "--base", base],
  ["run", "check:docs:paths", "--base", base],
  ["run", "check:verify-guide", "--base", base],
  ["run", "check:stories", "--base", base],
  ["run", "check:glossary", "--base", base],
  ["check"],
  ["run", "-r", "typecheck"],
  ["run", "@workspace/worker#build"],
  mode === "ready" ? ["test"] : ["test", "--changed", "main"],
  ...(mode === "ready" ? [["run", "-r", "build"]] : []),
];

const vpCommand = process.platform === "win32" ? "vp.cmd" : "vp";

for (const args of commands) {
  process.stdout.write(`$ ${[vpCommand, ...args].join(" ")}\n`);
  const result = spawnSync(vpCommand, args, {
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) {
    process.stderr.write(`${result.error.message}\n`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
