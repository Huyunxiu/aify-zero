import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  readPackageVersion,
  resolveStandaloneHostVersion,
} from "../src/host-version";

const tempDirs: string[] = [];

function writeDesktopPackage(version: string | undefined): string {
  const dir = mkdtempSync(path.join(tmpdir(), "aify-host-version-"));
  tempDirs.push(dir);
  const file = path.join(dir, "package.json");
  writeFileSync(file, JSON.stringify(version === undefined ? {} : { version }));
  return file;
}

describe(resolveStandaloneHostVersion, () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("prefers the configured environment, then bundled define, then desktop package", () => {
    const desktopPackagePath = writeDesktopPackage("0.9.0");
    expect({
      env: resolveStandaloneHostVersion({
        env: { AIFY_HOST_VERSION: "1.0.0" },
        bundledVersion: "2.0.0",
        desktopPackagePath,
      }),
      bundled: resolveStandaloneHostVersion({
        env: {},
        bundledVersion: "2.0.0",
        desktopPackagePath,
      }),
      bundledWhitespace: resolveStandaloneHostVersion({
        env: {},
        bundledVersion: "   ",
        desktopPackagePath,
      }),
      desktop: resolveStandaloneHostVersion({
        env: { AIFY_HOST_VERSION: " " },
        desktopPackagePath,
      }),
      missing: resolveStandaloneHostVersion({
        env: {},
        desktopPackagePath: writeDesktopPackage(undefined),
      }),
    }).toStrictEqual({
      env: undefined,
      bundled: "2.0.0",
      bundledWhitespace: "0.9.0",
      desktop: "0.9.0",
      missing: undefined,
    });
  });

  test("reads only non-empty package versions", () => {
    expect({
      valid: readPackageVersion(writeDesktopPackage("1.2.3")),
      empty: readPackageVersion(writeDesktopPackage("")),
      whitespace: readPackageVersion(writeDesktopPackage("   ")),
      missing: readPackageVersion(
        path.join(tmpdir(), "does-not-exist-aify-307.json")
      ),
    }).toStrictEqual({
      valid: "1.2.3",
      empty: undefined,
      whitespace: undefined,
      missing: undefined,
    });
  });
});
