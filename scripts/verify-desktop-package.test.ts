import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { verifyDesktopPackage } from "./verify-desktop-package";
import type { AsarBundleSnapshot } from "./verify-desktop-package";

const tempDirs: string[] = [];
const inspectMacBinary = () => "Mach-O 64-bit executable arm64";

type SeedOptions = {
  readonly arch: "arm64" | "x64";
  readonly platform: "darwin" | "linux";
  readonly ptyNode?: boolean;
  readonly spawnHelper?: boolean;
  readonly builtinArtifacts?: boolean;
};

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aify-verify-pkg-"));
  tempDirs.push(dir);
  return dir;
};

const seedPackage = async (
  root: string,
  options: SeedOptions
): Promise<{ readonly spawnHelper: string }> => {
  const { arch, platform } = options;
  const includeSpawnHelper = options.spawnHelper ?? platform === "darwin";
  const includePtyNode = options.ptyNode ?? true;
  const includeBuiltinArtifacts = options.builtinArtifacts ?? true;
  const resources =
    platform === "darwin"
      ? path.join(root, "Aify Zero.app", "Contents", "Resources")
      : path.join(root, "resources");
  const unpacked = path.join(resources, "app.asar.unpacked", "node_modules");
  const spawnHelper = path.join(
    unpacked,
    "@lydell",
    `node-pty-${platform}-${arch}`,
    "prebuilds",
    `${platform}-${arch}`,
    "spawn-helper"
  );
  const ptyNode = path.join(path.dirname(spawnHelper), "pty.node");
  const rg = path.join(resources, "resources", "bin", "rg");
  const libsqlPackage =
    platform === "linux" ? `linux-${arch}-gnu` : `${platform}-${arch}`;

  await mkdir(path.join(unpacked, "@libsql", libsqlPackage), {
    recursive: true,
  });
  await mkdir(path.join(unpacked, "@img", `sharp-${platform}-${arch}`, "lib"), {
    recursive: true,
  });
  await mkdir(
    path.join(unpacked, "@img", `sharp-libvips-${platform}-${arch}`, "lib"),
    { recursive: true }
  );
  await mkdir(path.dirname(rg), { recursive: true });
  await mkdir(path.join(resources, "migrations"), { recursive: true });

  await writeFile(
    path.join(unpacked, "@libsql", libsqlPackage, "index.node"),
    "stub"
  );
  await mkdir(path.dirname(ptyNode), { recursive: true });
  if (includePtyNode) {
    await writeFile(ptyNode, "stub");
  }
  if (includeSpawnHelper) {
    await writeFile(spawnHelper, "stub");
    await chmod(spawnHelper, 0o755);
  }
  await writeFile(
    path.join(
      unpacked,
      "@img",
      `sharp-${platform}-${arch}`,
      "lib",
      "sharp.node"
    ),
    "stub"
  );
  await writeFile(
    path.join(
      unpacked,
      "@img",
      `sharp-libvips-${platform}-${arch}`,
      "lib",
      platform === "darwin" ? "libvips-cpp.dylib" : "libvips-cpp.so.42"
    ),
    "stub"
  );
  await writeFile(rg, "stub");
  await chmod(rg, 0o755);
  await writeFile(
    path.join(resources, "migrations", "0001_init.sql"),
    "-- sql"
  );
  if (includeBuiltinArtifacts) {
    const artifactsDir = path.join(
      resources,
      "resources",
      "builtin-plugins",
      "artifacts"
    );
    await mkdir(path.join(artifactsDir, "runtime"), { recursive: true });
    await writeFile(
      path.join(artifactsDir, "aify-plugin.json"),
      '{"manifestVersion":1,"name":"artifacts","version":"1.0.0"}\n'
    );
    await writeFile(
      path.join(artifactsDir, "runtime", "manifest.json"),
      '{"reactRuntimeVersion":"react-v1"}\n'
    );
    const deepseekDir = path.join(
      resources,
      "resources",
      "builtin-plugins",
      "deepseek-tools"
    );
    await mkdir(deepseekDir, { recursive: true });
    await writeFile(
      path.join(deepseekDir, "aify-plugin.json"),
      '{"manifestVersion":1,"name":"deepseek-tools","version":"1.0.0"}\n'
    );
    for (const [pluginDir, skillName] of [
      [artifactsDir, "artifacts"],
      [deepseekDir, "deepseek-tools"],
    ] as const) {
      const skillDir = path.join(pluginDir, "skills", skillName);
      await mkdir(skillDir, { recursive: true });
      await writeFile(path.join(skillDir, "SKILL.md"), "---\n");
      await writeFile(path.join(skillDir, "SKILL.zh.md"), "---\n");
    }
  }
  await writeFile(path.join(resources, "app.asar"), "stub-asar");

  if (platform === "darwin") {
    await writeFile(
      path.join(root, "Aify Zero.app", "Contents", "Info.plist"),
      [
        "<plist><dict>",
        "<key>CFBundleIdentifier</key><string>com.aifyzero.desktop</string>",
        "<key>NSAllowsLocalNetworking</key><true/>",
        "</dict></plist>",
      ].join("")
    );
  }

  return { spawnHelper };
};

const validAsarBundle = (overrides: Partial<AsarBundleSnapshot> = {}) => ({
  entries: [
    ".vite/build/main.cjs",
    ".vite/build/server-entry.cjs",
    ".vite/build/preload.cjs",
  ],
  mainBundle:
    '/* ws bundled */ const host = "AIFY_HOST_VERSION"; const plugins = "AIFY_BUILTIN_PLUGINS_DIR";',
  serverBundle: "/* bundled server */",
  ...overrides,
});

describe("verify-desktop-package", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  it("reports missing required files and unresolved ws references", async () => {
    const dir = await makeTempDir();
    await seedPackage(dir, { platform: "linux", arch: "x64" });

    const problems = await verifyDesktopPackage({
      packageDir: dir,
      expectedPlatform: "linux",
      expectedArch: "x64",
      readAsarBundle: () =>
        validAsarBundle({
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
    expect(problems).toContain(
      "main.cjs does not set AIFY_HOST_VERSION for the built-in server"
    );
    expect(problems).toContain(
      "main.cjs does not set AIFY_BUILTIN_PLUGINS_DIR for the built-in server"
    );
  });

  it("passes when all required native binaries, permissions, migrations, and bundles are present", async () => {
    const dir = await makeTempDir();
    await seedPackage(dir, { platform: "linux", arch: "x64" });

    const problems = await verifyDesktopPackage({
      packageDir: dir,
      expectedPlatform: "linux",
      expectedArch: "x64",
      readAsarBundle: () => validAsarBundle(),
    });

    expect(problems).toStrictEqual([]);
  });

  it("requires bundled Built-in Plugin manifests, runtime assets, and Skills", async () => {
    const dir = await makeTempDir();
    await seedPackage(dir, {
      platform: "linux",
      arch: "x64",
      builtinArtifacts: false,
    });

    const problems = await verifyDesktopPackage({
      packageDir: dir,
      expectedPlatform: "linux",
      expectedArch: "x64",
      readAsarBundle: () => validAsarBundle(),
    });

    expect(
      problems.map((problem) => problem.replace(/ at \/.+$/u, ""))
    ).toStrictEqual([
      "Missing bundled @aify/artifacts manifest",
      "Missing bundled @aify/artifacts runtime manifest",
      "Missing bundled @aify/artifacts skill artifacts/SKILL.md",
      "Missing bundled @aify/artifacts skill artifacts/SKILL.zh.md",
      "Missing bundled @aify/deepseek-tools manifest",
      "Missing bundled @aify/deepseek-tools skill deepseek-tools/SKILL.md",
      "Missing bundled @aify/deepseek-tools skill deepseek-tools/SKILL.zh.md",
    ]);
  });

  it("rejects standalone stdio CLI symbols in desktop bundles", async () => {
    const dir = await makeTempDir();
    await seedPackage(dir, { platform: "linux", arch: "x64" });

    const problems = await verifyDesktopPackage({
      packageDir: dir,
      expectedPlatform: "linux",
      expectedArch: "x64",
      readAsarBundle: () =>
        validAsarBundle({
          mainBundle:
            '/* ws bundled */ const host = "AIFY_HOST_VERSION"; const plugins = "AIFY_BUILTIN_PLUGINS_DIR"; createStdioClientConfig();',
          serverBundle: "startDeepSeekToolsStdioServer();",
        }),
    });

    expect(problems).toStrictEqual([
      'Stdio CLI symbol "createStdioClientConfig" found in .vite/build/main.cjs',
      'Stdio CLI symbol "startDeepSeekToolsStdioServer" found in .vite/build/server-entry.cjs',
    ]);
  });

  it("requires the node-pty spawn-helper only on macOS", async () => {
    const withHelperDir = await makeTempDir();
    const withoutHelperDir = await makeTempDir();
    await seedPackage(withHelperDir, {
      platform: "darwin",
      arch: "arm64",
    });
    await seedPackage(withoutHelperDir, {
      platform: "darwin",
      arch: "arm64",
      spawnHelper: false,
    });

    const withHelper = await verifyDesktopPackage({
      packageDir: withHelperDir,
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      inspectFileArch: inspectMacBinary,
      readAsarBundle: () => validAsarBundle(),
    });
    const withoutHelper = await verifyDesktopPackage({
      packageDir: withoutHelperDir,
      expectedPlatform: "darwin",
      expectedArch: "arm64",
      inspectFileArch: inspectMacBinary,
      readAsarBundle: () => validAsarBundle(),
    });

    expect(withHelper).toStrictEqual([]);
    expect(withoutHelper).toHaveLength(1);
    expect(withoutHelper[0]).toContain(
      "Missing unpacked node-pty spawn-helper"
    );
  });

  it("requires the node-pty native binary on every platform", async () => {
    const dir = await makeTempDir();
    await seedPackage(dir, {
      platform: "linux",
      arch: "x64",
      ptyNode: false,
    });

    const problems = await verifyDesktopPackage({
      packageDir: dir,
      expectedPlatform: "linux",
      expectedArch: "x64",
      readAsarBundle: () => validAsarBundle(),
    });

    expect(problems).toStrictEqual([
      "Missing unpacked @lydell node-pty .node binary for linux-x64",
    ]);
  });
});
