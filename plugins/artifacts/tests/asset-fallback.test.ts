import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  BUILTIN_PLUGINS_DIR_ENV,
  resolveArtifactsAssetPath,
  resolveArtifactsPaths,
} from "../src/format-registry";
import type { ArtifactRuntimeManifest } from "../src/format-registry";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeManifest(uiSdkWebVersion: string): ArtifactRuntimeManifest {
  const uiSdkWebDir = `ui-sdk-web@${uiSdkWebVersion}`;
  return {
    reactRuntimeVersion: "react-v1",
    uiSdkWebVersion,
    uiSdkWebDir,
    tailwindBrowserScript: "react-v1/tailwindcss-browser.js",
    sucraseModule: "react-v1/sucrase.mjs",
    versions: { uiSdkWeb: uiSdkWebVersion },
    libraries: ["react"],
    uiSdkReactSubpaths: [],
    importMap: { react: "react-v1/react.mjs" },
  };
}

describe("@aify/artifacts path and asset fallback resolution", () => {
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolves exact files, stable ui-sdk-web alias, and same-major fallback while blocking traversal and major mismatches", () => {
    const assetsRoot = makeTempDir("aify-art-assets-");
    const manifest = makeManifest("0.1.0-beta.25");
    mkdirSync(path.join(assetsRoot, manifest.uiSdkWebDir), { recursive: true });
    writeFileSync(
      path.join(assetsRoot, manifest.uiSdkWebDir, "web.js"),
      "export {};\n"
    );

    expect({
      exact: resolveArtifactsAssetPath("ui-sdk-web@0.1.0-beta.25/web.js", {
        assetsRoot,
        manifest,
      }),
      alias: resolveArtifactsAssetPath("ui-sdk-web/web.js", {
        assetsRoot,
        manifest,
      }),
      fallback: resolveArtifactsAssetPath("ui-sdk-web@0.0.9/web.js", {
        assetsRoot,
        manifest,
      }),
      incompatibleMajor: resolveArtifactsAssetPath("ui-sdk-web@2.0.0/web.js", {
        assetsRoot,
        manifest,
      }),
      traversalRoot: resolveArtifactsAssetPath("../secrets.json", {
        assetsRoot,
        manifest,
      }),
      traversalNested: resolveArtifactsAssetPath("ui-sdk-web/../secret.js", {
        assetsRoot,
        manifest,
      }),
    }).toStrictEqual({
      exact: {
        relativePath: "ui-sdk-web@0.1.0-beta.25/web.js",
        immutable: true,
      },
      alias: {
        relativePath: "ui-sdk-web@0.1.0-beta.25/web.js",
        immutable: false,
      },
      fallback: {
        relativePath: "ui-sdk-web@0.1.0-beta.25/web.js",
        immutable: false,
      },
      incompatibleMajor: undefined,
      traversalRoot: undefined,
      traversalNested: undefined,
    });
  });

  test("prefers AIFY_BUILTIN_PLUGINS_DIR staged runtime layout when present", () => {
    const stagedRoot = makeTempDir("aify-staged-plugins-");
    const artifactsDir = path.join(stagedRoot, "artifacts");
    mkdirSync(path.join(artifactsDir, "runtime"), { recursive: true });
    writeFileSync(
      path.join(artifactsDir, "aify-plugin.json"),
      '{"manifestVersion":1,"name":"artifacts","version":"1.0.0"}\n'
    );
    writeFileSync(
      path.join(artifactsDir, "runtime", "manifest.json"),
      JSON.stringify(makeManifest("0.1.0-beta.25"))
    );

    const resolved = resolveArtifactsPaths({
      [BUILTIN_PLUGINS_DIR_ENV]: stagedRoot,
    });

    expect(resolved).toStrictEqual({
      pluginRoot: artifactsDir,
      assetsRoot: path.join(artifactsDir, "runtime"),
    });
  });
});
