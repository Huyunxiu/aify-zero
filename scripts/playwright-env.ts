import { readdirSync } from "node:fs";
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

/**
 * Point Playwright at the repository's browser and unpacked libraries.
 *
 * Call this before importing `@playwright/test` or starting a browser. The
 * variables it sets are only defaults: an explicit environment value wins.
 */
export function configurePlaywrightEnv(): void {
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
}
