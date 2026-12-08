/**
 * Render one Storybook story to a PNG.
 *
 * Usage:
 *   vp run storybook                                                    # one terminal
 *   vp exec tsx scripts/shot-story.ts --story blocks-composer--empty \
 *     --out /tmp/empty.png
 *
 * Options:
 *   --story <id>       Story id, from the Storybook URL or `index.json`. Required.
 *   --out <path>       Output PNG path. Required.
 *   --globals <pairs>  Toolbar values, for example "language:zh-CN;mode:light".
 *   --viewport <WxH>   Viewport size. Default 1280x720.
 *   --base <url>       Storybook origin. Default http://127.0.0.1:6006.
 *   --scale <n>        Device scale factor. Default 2.
 *   --wait <ms>        Time to settle before the shot. Default 700.
 *
 * The browser and its libraries come from the repository when they are there, so a
 * machine without root needs no variable at the call site. See
 * `docs/development/storybook.md`.
 */
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

import { findInRepository } from "./repo-paths.js";

/** The repository copy of the browser, when one is installed. */
function repositoryBrowser(): string | undefined {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH !== undefined) {
    return undefined;
  }
  const directory = findInRepository(path.join(".e2e", "browsers"));
  if (directory === undefined) {
    return undefined;
  }
  const found = readdirSync(directory).some((entry) =>
    entry.startsWith("chromium-")
  );
  return found ? directory : undefined;
}

/** The unpacked system libraries, when a machine without root needs them. */
function unpackedLibraries(): string | undefined {
  return findInRepository(
    path.join(".e2e", "sysroot", "usr", "lib", "x86_64-linux-gnu")
  );
}

/** The value of one `--name value` pair, or undefined. */
function option(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const story = option(args, "story");
  const out = option(args, "out");

  if (story === undefined || out === undefined) {
    console.error(
      "usage: vp exec tsx scripts/shot-story.ts --story <id> --out <path> " +
        "[--globals language:zh-CN;mode:light] [--viewport 1280x720] [--scale 2]"
    );
    process.exitCode = 1;
    return;
  }

  const base = (option(args, "base") ?? "http://127.0.0.1:6006").replace(
    /\/$/u,
    ""
  );
  const globals = option(args, "globals");
  const [width = 1280, height = 720] = (option(args, "viewport") ?? "1280x720")
    .split("x")
    .map(Number);
  const scale = Number(option(args, "scale") ?? 2);
  const settle = Number(option(args, "wait") ?? 700);

  const browser = repositoryBrowser();
  if (browser !== undefined) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = browser;
  }

  const libraries = unpackedLibraries();
  if (libraries !== undefined) {
    process.env.LD_LIBRARY_PATH = [libraries, process.env.LD_LIBRARY_PATH]
      .filter((part): part is string => part !== undefined && part.length > 0)
      .join(path.delimiter);
  }

  // The variables must be set before the browser starts, so load it here.
  const { chromium } = await import("@playwright/test");

  const server = await fetch(`${base}/index.json`).catch(() => null);
  if (server === null || !server.ok) {
    console.error(
      `${base} does not answer. Start the workbench: vp run storybook`
    );
    process.exitCode = 1;
    return;
  }

  mkdirSync(path.dirname(out), { recursive: true });

  const launched = await chromium.launch();
  const page = await launched.newPage({
    deviceScaleFactor: scale,
    viewport: { height, width },
  });

  page.on("pageerror", (error: Error) => {
    console.error(`pageerror ${error.message}`);
  });

  const storyUrl = `${base}/iframe.html?id=${story}&viewMode=story${
    globals === undefined ? "" : `&globals=${globals}`
  }`;

  await page.goto(storyUrl, { waitUntil: "networkidle" });
  await page.waitForTimeout(settle);
  await page.screenshot({ path: out });
  await launched.close();

  console.log(`wrote ${out} (${width}x${height} at ${scale}x)`);
}

void main();
