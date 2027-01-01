import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { extractFile, listPackage } from "@electron/asar";

import {
  BUNDLED_BUILTIN_PLUGINS,
  FORBIDDEN_STDIO_BUNDLE_SYMBOLS,
} from "./builtin-plugin-catalog";

const ROOT = path.resolve(import.meta.dirname, "..");

/** Result of reading bundle contents from `app.asar`. */
export type AsarBundleSnapshot = {
  readonly entries: readonly string[];
  readonly mainBundle: string;
  readonly serverBundle: string;
};

/** Options for verifying a packaged desktop application directory. */
export type VerifyDesktopPackageOptions = {
  readonly packageDir: string;
  readonly expectedPlatform?: NodeJS.Platform;
  readonly expectedArch?: string;
  readonly readAsarBundle?: (asarPath: string) => AsarBundleSnapshot;
  readonly inspectFileArch?: (filePath: string) => string;
};

const listFilesRecursive = async (directory: string): Promise<string[]> => {
  if (!existsSync(directory)) {
    return [];
  }

  const results: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursive(fullPath)));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
};

const defaultReadAsarBundle = (asarPath: string): AsarBundleSnapshot => {
  const entries = listPackage(asarPath, { isPack: false }).map((entry) =>
    entry.replace(/^[/\\]+/, "").replaceAll("\\", "/")
  );
  const readEntry = (entry: string): string =>
    entries.includes(entry)
      ? extractFile(asarPath, entry).toString("utf-8")
      : "";
  return {
    entries,
    mainBundle: readEntry(".vite/build/main.cjs"),
    serverBundle: readEntry(".vite/build/server-entry.cjs"),
  };
};

const defaultInspectFileArch = (filePath: string): string =>
  execFileSync("file", ["-b", filePath], { encoding: "utf-8" }).trim();

const expectedMachOToken = (arch: string): string => {
  if (arch === "x64") {
    return "x86_64";
  }
  return arch;
};

const resolveResourcesDir = (
  packageDir: string,
  platform: NodeJS.Platform
): string => {
  if (platform === "darwin") {
    const directApp = packageDir.endsWith(".app")
      ? packageDir
      : path.join(packageDir, "Aify Zero.app");
    return path.join(directApp, "Contents", "Resources");
  }
  return path.join(packageDir, "resources");
};

const isExecutable = async (filePath: string): Promise<boolean> => {
  const info = await stat(filePath);
  return (info.mode & 0o111) !== 0;
};

const UNRESOLVED_REQUIRE_PATTERNS: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  { label: 'require("ws")', pattern: /require\(["']ws["']\)/ },
  {
    label: 'require("partysocket")',
    pattern: /require\(["']partysocket["']\)/,
  },
];

/** Verify that a packaged desktop application contains all required bundles and native binaries. */
export async function verifyDesktopPackage(
  options: VerifyDesktopPackageOptions
): Promise<string[]> {
  const platform = options.expectedPlatform ?? process.platform;
  const arch = options.expectedArch ?? process.arch;
  const readAsar = options.readAsarBundle ?? defaultReadAsarBundle;
  const inspectArch = options.inspectFileArch ?? defaultInspectFileArch;

  const problems: string[] = [];
  const resourcesDir = resolveResourcesDir(options.packageDir, platform);
  const asarPath = path.join(resourcesDir, "app.asar");
  const unpackedModules = path.join(
    resourcesDir,
    "app.asar.unpacked",
    "node_modules"
  );

  if (!existsSync(asarPath)) {
    problems.push(`Missing app.asar at ${asarPath}`);
    return problems;
  }

  // Verify bundled JS entrypoints and ensure runtime deps are not left external.
  try {
    const bundle = readAsar(asarPath);
    const entrySet = new Set(bundle.entries);
    for (const requiredEntry of [
      ".vite/build/main.cjs",
      ".vite/build/server-entry.cjs",
      ".vite/build/preload.cjs",
    ]) {
      if (!entrySet.has(requiredEntry)) {
        problems.push(`Missing ${requiredEntry} inside app.asar`);
      }
    }

    for (const check of UNRESOLVED_REQUIRE_PATTERNS) {
      if (check.pattern.test(bundle.mainBundle)) {
        problems.push(
          `Unresolved external ${check.label} found in .vite/build/main.cjs`
        );
      }
    }
    if (!bundle.mainBundle.includes("AIFY_HOST_VERSION")) {
      problems.push(
        "main.cjs does not set AIFY_HOST_VERSION for the built-in server"
      );
    }
    if (!bundle.mainBundle.includes("AIFY_BUILTIN_PLUGINS_DIR")) {
      problems.push(
        "main.cjs does not set AIFY_BUILTIN_PLUGINS_DIR for the built-in server"
      );
    }
    for (const check of [
      { label: ".vite/build/main.cjs", content: bundle.mainBundle },
      { label: ".vite/build/server-entry.cjs", content: bundle.serverBundle },
    ]) {
      for (const symbol of FORBIDDEN_STDIO_BUNDLE_SYMBOLS) {
        if (check.content.includes(symbol)) {
          problems.push(`Stdio CLI symbol "${symbol}" found in ${check.label}`);
        }
      }
    }
  } catch (error) {
    problems.push(
      `Failed to read app.asar: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const archChecks: string[] = [];

  // Verify @libsql native addon.
  const libsqlFiles = await listFilesRecursive(
    path.join(unpackedModules, "@libsql")
  );
  const libsqlNodes = libsqlFiles.filter(
    (file) => file.endsWith(".node") && file.includes(`${platform}-${arch}`)
  );
  if (libsqlNodes.length === 0) {
    problems.push(
      `Missing unpacked @libsql .node binary for ${platform}-${arch}`
    );
  } else {
    archChecks.push(...libsqlNodes);
  }

  const ptyFiles = await listFilesRecursive(
    path.join(unpackedModules, "@lydell")
  );
  const ptyNodes = ptyFiles.filter(
    (file) => file.endsWith(".node") && file.includes(`${platform}-${arch}`)
  );
  if (ptyNodes.length === 0) {
    problems.push(
      `Missing unpacked @lydell node-pty .node binary for ${platform}-${arch}`
    );
  } else {
    archChecks.push(...ptyNodes);
  }

  // node-pty produces its spawn-helper only on macOS.
  if (platform === "darwin") {
    const spawnHelper = path.join(
      unpackedModules,
      "@lydell",
      `node-pty-${platform}-${arch}`,
      "prebuilds",
      `${platform}-${arch}`,
      "spawn-helper"
    );
    if (!existsSync(spawnHelper)) {
      problems.push(`Missing unpacked node-pty spawn-helper at ${spawnHelper}`);
    } else if (!(await isExecutable(spawnHelper))) {
      problems.push(`spawn-helper is not executable at ${spawnHelper}`);
    } else {
      archChecks.push(spawnHelper);
    }
  }

  // Verify @img (sharp) native addon and shared libvips library.
  const imgFiles = await listFilesRecursive(path.join(unpackedModules, "@img"));
  const imgNodes = imgFiles.filter(
    (file) => file.endsWith(".node") && file.includes(`${platform}-${arch}`)
  );
  const sharedLibPattern =
    platform === "darwin" ? /\.dylib$/ : /\.so(?:\.\d+)*$/;
  const imgSharedLibs = imgFiles.filter((file) => sharedLibPattern.test(file));

  if (imgNodes.length === 0) {
    problems.push(
      `Missing unpacked @img sharp .node binary for ${platform}-${arch}`
    );
  } else {
    archChecks.push(...imgNodes);
  }
  if (imgSharedLibs.length === 0) {
    problems.push(
      `Missing unpacked @img libvips shared library for ${platform}-${arch}`
    );
  } else {
    archChecks.push(...imgSharedLibs);
  }

  // Verify bundled ripgrep executable.
  const rgPath = path.join(
    resourcesDir,
    "resources",
    "bin",
    platform === "win32" ? "rg.exe" : "rg"
  );
  if (!existsSync(rgPath)) {
    problems.push(`Missing bundled ripgrep at ${rgPath}`);
  } else if (platform !== "win32" && !(await isExecutable(rgPath))) {
    problems.push(`Bundled ripgrep is not executable at ${rgPath}`);
  } else {
    archChecks.push(rgPath);
  }

  // Verify bundled SQL migrations.
  const migrationsDir = path.join(resourcesDir, "migrations");
  const migrationFiles = await listFilesRecursive(migrationsDir);
  if (!migrationFiles.some((file) => file.endsWith(".sql"))) {
    problems.push(`Missing bundled .sql migrations in ${migrationsDir}`);
  }

  // Verify bundled Built-in Plugin manifests, Skills, and offline runtime assets.
  const builtinPluginsDir = path.join(
    resourcesDir,
    "resources",
    "builtin-plugins"
  );
  for (const plugin of BUNDLED_BUILTIN_PLUGINS) {
    const pluginDir = path.join(builtinPluginsDir, plugin.dirName);
    const manifestPath = path.join(pluginDir, "aify-plugin.json");
    if (!existsSync(manifestPath)) {
      problems.push(
        `Missing bundled ${plugin.canonicalId} manifest at ${manifestPath}`
      );
    }
    if (plugin.hasRuntime) {
      const runtimeManifestPath = path.join(
        pluginDir,
        "runtime",
        "manifest.json"
      );
      if (!existsSync(runtimeManifestPath)) {
        problems.push(
          `Missing bundled ${plugin.canonicalId} runtime manifest at ${runtimeManifestPath}`
        );
      }
    }
    for (const skillName of plugin.skillNames) {
      for (const skillFile of ["SKILL.md", "SKILL.zh.md"]) {
        const skillPath = path.join(pluginDir, "skills", skillName, skillFile);
        if (!existsSync(skillPath)) {
          problems.push(
            `Missing bundled ${plugin.canonicalId} skill ${skillName}/${skillFile} at ${skillPath}`
          );
        }
      }
    }
  }

  // Verify macOS Info.plist identity, loopback ATS key, and Mach-O architectures.
  if (platform === "darwin") {
    const appDir = options.packageDir.endsWith(".app")
      ? options.packageDir
      : path.join(options.packageDir, "Aify Zero.app");
    const infoPlistPath = path.join(appDir, "Contents", "Info.plist");
    if (!existsSync(infoPlistPath)) {
      problems.push(`Missing macOS Info.plist at ${infoPlistPath}`);
    } else {
      const plistText = await readFile(infoPlistPath, "utf-8");
      if (
        !/<key>CFBundleIdentifier<\/key>\s*<string>com\.aifyzero\.desktop<\/string>/.test(
          plistText
        )
      ) {
        problems.push(
          "Info.plist is missing CFBundleIdentifier com.aifyzero.desktop"
        );
      }
      if (
        !/<key>NSAllowsLocalNetworking<\/key>\s*<true\s*\/>/.test(plistText)
      ) {
        problems.push(
          "Info.plist is missing NSAppTransportSecurity.NSAllowsLocalNetworking = true"
        );
      }
    }

    const expectedToken = expectedMachOToken(arch);
    for (const binaryPath of archChecks) {
      const description = inspectArch(binaryPath);
      if (!description.includes(expectedToken)) {
        problems.push(
          `Architecture mismatch for ${binaryPath}: expected ${expectedToken}, got "${description}"`
        );
      }
    }
  }

  return problems;
}

const readFlag = (
  args: readonly string[],
  flag: string
): string | undefined => {
  const index = args.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  return args[index + 1];
};

const runCli = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const platform = (readFlag(args, "--platform") ??
    process.platform) as NodeJS.Platform;
  const arch = readFlag(args, "--arch") ?? process.arch;
  const explicitDir = readFlag(args, "--dir");
  const packageDir =
    explicitDir !== undefined
      ? path.resolve(explicitDir)
      : path.join(
          ROOT,
          "apps",
          "desktop",
          "out",
          `Aify Zero-${platform}-${arch}`
        );

  const problems = await verifyDesktopPackage({
    packageDir,
    expectedPlatform: platform,
    expectedArch: arch,
  });

  if (problems.length === 0) {
    console.log(
      `[verify:desktop] ${packageDir} passed all structural checks (${platform}-${arch})`
    );
    return;
  }

  for (const problem of problems) {
    console.error(`[verify:desktop] ${problem}`);
  }
  process.exitCode = 1;
};

if (process.argv[1] === import.meta.filename) {
  await runCli();
}
