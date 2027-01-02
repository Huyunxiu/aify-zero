#!/usr/bin/env node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dirname;
const bundle = resolve(here, "../dist/worker.mjs");

if (!existsSync(bundle)) {
  process.stderr.write(
    "Worker bundle is not built yet. Run `vp run @workspace/worker#build` first.\n"
  );
  process.exit(1);
}

const mod = await import(pathToFileURL(bundle).href);
try {
  process.exitCode = await mod.runWorkerCli(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `[worker] ${error instanceof Error ? error.message : String(error)}\n`
  );
  process.exitCode = 1;
}
