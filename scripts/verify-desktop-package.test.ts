import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { verifyDesktopPackage } from "./verify-desktop-package";

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aify-verify-pkg-"));
  tempDirs.push(dir);
  return dir;
};

const seedLinuxPackage = async (root: string): Promise<void> => {
  const resources = path.join(root, "resources");
  const unpacked = path.join(resources, "app.asar.unpacked", "node_modules");
  const spawnHelper = path.join(
    unpacked,
    "@lydell",
    "node-pty-linux-x64",
    "prebuilds",
    "linux-x64",
    "spawn-helper"
  );
  const rg = path.join(resources, "resources", "bin", "rg");

  await mkdir(path.join(unpacked, "@libsql", "linux-x64-gnu"), {
    recursive: true,
  });
  await mkdir(path.dirname(spawnHelper), { recursive: true });
  await mkdir(path.join(unpacked, "@img", "sharp-linux-x64", "lib"), {
    recursive: true,
  });
  await mkdir(path.join(unpacked, "@img", "sharp-libvips-linux-x64", "lib"), {
    recursive: true,
  });
  await mkdir(path.dirname(rg), { recursive: true });
  await mkdir(path.join(resources, "migrations"), { recursive: true });

  await writeFile(
    path.join(unpacked, "@libsql", "linux-x64-gnu", "index.node"),
    "stub"
  );
  await writeFile(spawnHelper, "stub");
  await chmod(spawnHelper, 0o755);
  await writeFile(
    path.join(unpacked, "@img", "sharp-linux-x64", "lib", "sharp.node"),
    "stub"
  );
  await writeFile(
    path.join(
      unpacked,
      "@img",
      "sharp-libvips-linux-x64",
      "lib",
      "libvips-cpp.so.42"
    ),
    "stub"
  );
  await writeFile(rg, "stub");
  await chmod(rg, 0o755);
  await writeFile(
    path.join(resources, "migrations", "0001_init.sql"),
    "-- sql"
  );
  await writeFile(path.join(resources, "app.asar"), "stub-asar");
};

describe("verify-desktop-package", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  it("reports missing required files and unresolved ws references", async () => {
    const dir = await makeTempDir();
    await seedLinuxPackage(dir);

    const problems = await verifyDesktopPackage({
      packageDir: dir,
      expectedPlatform: "linux",
      expectedArch: "x64",
      readAsarBundle: () => ({
        entries: [".vite/build/main.cjs", ".vite/build/server-entry.cjs"],
        mainBundle: 'const ws = require("ws");',
      }),
    });

    expect(problems).toContain(
      "Missing .vite/build/preload.cjs inside app.asar"
    );
    expect(problems).toContain(
      'Unresolved external require("ws") found in .vite/build/main.cjs'
    );
  });

  it("passes when all required native binaries, permissions, migrations, and bundles are present", async () => {
    const dir = await makeTempDir();
    await seedLinuxPackage(dir);

    const problems = await verifyDesktopPackage({
      packageDir: dir,
      expectedPlatform: "linux",
      expectedArch: "x64",
      readAsarBundle: () => ({
        entries: [
          ".vite/build/main.cjs",
          ".vite/build/server-entry.cjs",
          ".vite/build/preload.cjs",
        ],
        mainBundle: "/* ws bundled */",
      }),
    });

    expect(problems).toStrictEqual([]);
  });
});
