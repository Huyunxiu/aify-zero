import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  buildMacUpdateManifest,
  writeMacUpdateManifest,
} from "./generate-mac-update-manifest";

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aify-manifest-"));
  tempDirs.push(dir);
  return dir;
};

describe("generate-mac-update-manifest", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  it("builds and writes a validated manifest with real SHA-256 and byte size", async () => {
    const dir = await makeTempDir();
    const zipPath = path.join(dir, "Aify-Zero-0.0.1-beta.1-darwin-arm64.zip");
    const outPath = path.join(dir, "update-darwin-arm64.json");
    const content = "fake-darwin-zip-payload";
    await writeFile(zipPath, content, "utf-8");

    const manifest = await buildMacUpdateManifest({
      version: "v0.0.1-beta.1",
      arch: "arm64",
      zipPath,
      downloadUrl:
        "https://github.com/Huyunxiu/aify-zero/releases/download/v0.0.1-beta.1/Aify-Zero-0.0.1-beta.1-darwin-arm64.zip",
      releaseNotes: "First beta",
      pubDate: "2026-12-21T00:00:00.000Z",
    });

    expect(manifest).toStrictEqual({
      name: "Aify Zero 0.0.1-beta.1",
      version: "0.0.1-beta.1",
      url: "https://github.com/Huyunxiu/aify-zero/releases/download/v0.0.1-beta.1/Aify-Zero-0.0.1-beta.1-darwin-arm64.zip",
      sha256: createHash("sha256").update(content).digest("hex"),
      size: Buffer.byteLength(content, "utf-8"),
      pub_date: "2026-12-21T00:00:00.000Z",
      notes: "First beta",
    });

    await writeMacUpdateManifest({
      version: "0.0.1-beta.1",
      arch: "arm64",
      zipPath,
      downloadUrl: manifest.url,
      outPath,
      releaseNotes: "First beta",
      pubDate: "2026-12-21T00:00:00.000Z",
    });

    const parsed = JSON.parse(await readFile(outPath, "utf-8")) as unknown;
    expect(parsed).toStrictEqual(manifest);
  });
});
