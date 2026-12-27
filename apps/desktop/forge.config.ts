import { existsSync } from "node:fs";
import { chmod, cp, mkdir } from "node:fs/promises";
import path from "node:path";

import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerDMG } from "@electron-forge/maker-dmg";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { VitePlugin } from "@electron-forge/plugin-vite";
import type { ForgeConfig } from "@electron-forge/shared-types";
import { FuseV1Options, FuseVersion } from "@electron/fuses";

import { ensureElectronAppName } from "../../scripts/ensure-electron-app-name";
import { ensureElectronSignature } from "../../scripts/ensure-electron-signature";
import { stageBuiltInPlugins } from "../../scripts/stage-builtin-plugins";
import { stageRipgrep } from "../../scripts/stage-ripgrep";

// Stages the ripgrep binary into resources/, which packagerConfig.extraResource
// carries into the app. The binary can neither be inlined into the JS bundle
// nor be executed from inside app.asar, so it has to be a real file next to the
// app. Running this before start and before package keeps dev and packaged
// builds looking for it in the same place.
const copyRipgrep = async (): Promise<void> => {
  await stageRipgrep(path.resolve(import.meta.dirname, "resources", "bin"));
};

// Stages Built-in Plugin manifests, views, skills, and generated offline runtime
// assets into resources/builtin-plugins/ so packaged builds carry them outside asar.
const copyBuiltInPlugins = async (): Promise<void> => {
  await stageBuiltInPlugins(
    path.resolve(import.meta.dirname, "resources", "builtin-plugins")
  );
};

// Native dependencies (`@libsql`, `@lydell/node-pty`, `@img/sharp`, and `@vscode/ripgrep`)
// only install optional binaries for the host architecture. Fail fast on mismatch.
const assertHostArchMatches = (platform: string, arch: string): void => {
  if (
    platform === process.platform &&
    arch !== "all" &&
    arch !== process.arch
  ) {
    throw new Error(
      `Cannot package ${platform}-${arch} on a ${process.platform}-${process.arch} host: native dependencies only match the host architecture.`
    );
  }
};

const macSigningIdentity =
  process.env.APPLE_IDENTITY?.trim() || process.env.CSC_IDENTITY?.trim();

const shouldSignMac =
  process.platform === "darwin" &&
  (process.env.APPLE_SIGN === "1" || Boolean(macSigningIdentity));

const resolveNotarizeConfig = () => {
  if (!shouldSignMac) {
    return;
  }

  const appleApiKey = process.env.APPLE_API_KEY_PATH?.trim();
  const appleApiKeyId = process.env.APPLE_API_KEY_ID?.trim();
  const appleApiIssuer = process.env.APPLE_API_ISSUER?.trim();

  if (appleApiKey && appleApiKeyId) {
    return {
      appleApiKey,
      appleApiKeyId,
      ...(appleApiIssuer ? { appleApiIssuer } : {}),
    };
  }

  const appleId = process.env.APPLE_ID?.trim();
  const appleIdPassword = process.env.APPLE_PASSWORD?.trim();
  const teamId = process.env.APPLE_TEAM_ID?.trim();

  if (appleId && appleIdPassword && teamId) {
    return {
      appleId,
      appleIdPassword,
      teamId,
    };
  }
};

const osxNotarize = resolveNotarizeConfig();

const config: ForgeConfig = {
  makers: [
    new MakerSquirrel({}),
    new MakerZIP({}, ["darwin"]),
    new MakerDMG({ format: "ULFO" }, ["darwin"]),
    new MakerRpm({}),
    new MakerDeb({}),
  ],
  packagerConfig: {
    appBundleId: "com.aifyzero.desktop",
    appCategoryType: "public.app-category.developer-tools",
    // Unpack full `@lydell` (macOS `spawn-helper`) and `@img` (for `libvips` `.dylib` files).
    asar: { unpack: "{**/node_modules/@lydell/**,**/node_modules/@img/**}" },
    // `../../packages/db/src/migrations` is copied to Resources/migrations
    // and applied by the packaged main process on startup.
    extraResource: ["./resources", "../../packages/db/src/migrations"],
    // Allow Squirrel.Mac to read the ephemeral 127.0.0.1 loopback update feed.
    extendInfo: {
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
      },
    },
    // electron-packager adds the extension to this base name: icon.icns on macOS,
    // icon.ico on Windows, and icon.png on Linux.
    icon: "resources/icons/icon",
    ...(shouldSignMac
      ? {
          osxSign: {
            continueOnError: false,
            ...(macSigningIdentity ? { identity: macSigningIdentity } : {}),
            ...(process.env.APPLE_KEYCHAIN?.trim()
              ? { keychain: process.env.APPLE_KEYCHAIN.trim() }
              : {}),
            optionsForFile: () => ({
              entitlements: path.resolve(
                import.meta.dirname,
                "entitlements.mac.plist"
              ),
              hardenedRuntime: true,
            }),
          },
        }
      : {}),
    ...(osxNotarize !== undefined ? { osxNotarize } : {}),
  },
  plugins: [
    // libsql（`@libsql/<platform>/index.node`）是原生模块，不能从 asar 里
    // dlopen；这个插件把 *.node 解包到 app.asar.unpacked。内置 API server
    // 在打包后加载数据库依赖它。
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          config: "vite.main.config.mts",
          entry: "src/main.ts",
          target: "main",
        },
        {
          // 内置 API server：主进程用 utilityProcess.fork 启动这个产物。
          // Forge 允许第二个 `main` 目标，两者都写到 .vite/build/。
          config: "vite.server.config.mts",
          entry: "src/server-entry.ts",
          target: "main",
        },
        {
          config: "vite.preload.config.mts",
          entry: "src/preload.ts",
          target: "preload",
        },
      ],
      renderer: [
        {
          config: "vite.renderer.config.mts",
          name: "main_window",
        },
      ],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
  rebuildConfig: {},
  hooks: {
    async prePackage(_forgeConfig, platform, arch) {
      assertHostArchMatches(platform, arch);
      await copyRipgrep();
      await copyBuiltInPlugins();
    },
    async preStart() {
      await copyRipgrep();
      await copyBuiltInPlugins();
      // The Dock reads the name of the running bundle, so the development bundle takes the
      // product name. The edit breaks the signature, so the repair below runs after it.
      ensureElectronAppName();
      // 开发期用的 Electron.app 可能没有有效签名；macOS 会因此丢掉系统
      // 通知。每次 start 之前修一次，重装依赖之后也能自愈。
      ensureElectronSignature();
    },
    async packageAfterCopy(
      _forgeConfig,
      buildPath,
      _electronVersion,
      platform,
      arch
    ) {
      assertHostArchMatches(platform, arch);

      const requiredNativePackages = ["@libsql", "@lydell", "@img"];
      const sourceNodeModulesPath = path.resolve(
        import.meta.dirname,
        "..",
        "..",
        "node_modules"
      );
      const destNodeModulesPath = path.resolve(buildPath, "node_modules");

      await Promise.all(
        requiredNativePackages.map(async (packageName) => {
          const sourcePath = path.join(sourceNodeModulesPath, packageName);
          if (!existsSync(sourcePath)) {
            throw new Error(
              `Missing required native package "${packageName}" at ${sourcePath}; run \`vp install\` first.`
            );
          }

          const destPath = path.join(destNodeModulesPath, packageName);
          await mkdir(path.dirname(destPath), { recursive: true });
          await cp(sourcePath, destPath, {
            recursive: true,
            preserveTimestamps: true,
          });
        })
      );

      // Preserve execute permission on macOS node-pty's spawn-helper after copying.
      if (platform === "darwin") {
        const spawnHelper = path.join(
          destNodeModulesPath,
          "@lydell",
          `node-pty-${platform}-${arch}`,
          "prebuilds",
          `${platform}-${arch}`,
          "spawn-helper"
        );
        if (!existsSync(spawnHelper)) {
          throw new Error(
            `Missing node-pty spawn-helper at ${spawnHelper} for ${platform}-${arch}.`
          );
        }
        await chmod(spawnHelper, 0o755);
      }
    },
  },
};

export default config;
