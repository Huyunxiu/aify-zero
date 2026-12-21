import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { UpdateManifestSchema } from "@workspace/shared/desktop-update";
import type { UpdateManifest } from "@workspace/shared/desktop-update";

/** Options for computing a macOS Update Manifest from a release `.zip` archive. */
export type BuildMacUpdateManifestOptions = {
  readonly version: string;
  readonly arch: string;
  readonly zipPath: string;
  readonly downloadUrl: string;
  readonly releaseNotes?: string;
  readonly pubDate?: string;
};

/** Options for writing a validated Update Manifest JSON file to disk. */
export type WriteMacUpdateManifestOptions = BuildMacUpdateManifestOptions & {
  readonly outPath: string;
};

const computeFileSha256 = async (filePath: string): Promise<string> => {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
};

const normalizeVersion = (raw: string): string => {
  const trimmed = raw.trim();
  return trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
};

/** Compute and validate a static macOS Update Manifest for a built `.zip`. */
export async function buildMacUpdateManifest(
  options: BuildMacUpdateManifestOptions
): Promise<UpdateManifest> {
  const version = normalizeVersion(options.version);
  const [archiveStat, sha256] = await Promise.all([
    stat(options.zipPath),
    computeFileSha256(options.zipPath),
  ]);

  return UpdateManifestSchema.parse({
    name: `Aify Zero ${version}`,
    version,
    url: options.downloadUrl,
    sha256,
    size: archiveStat.size,
    pub_date: options.pubDate ?? new Date().toISOString(),
    ...(options.releaseNotes !== undefined && options.releaseNotes !== ""
      ? { notes: options.releaseNotes }
      : {}),
  });
}

/** Build and write an Update Manifest JSON file to `outPath`. */
export async function writeMacUpdateManifest(
  options: WriteMacUpdateManifestOptions
): Promise<UpdateManifest> {
  const manifest = await buildMacUpdateManifest(options);
  await mkdir(path.dirname(options.outPath), { recursive: true });
  await writeFile(options.outPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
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
  const version = readFlag(args, "--version");
  const arch = readFlag(args, "--arch");
  const zipPath = readFlag(args, "--zip");
  const downloadUrl = readFlag(args, "--url");
  const outPath = readFlag(args, "--out");
  const releaseNotes = readFlag(args, "--notes");

  if (!version || !arch || !zipPath || !downloadUrl || !outPath) {
    throw new Error(
      "Usage: tsx scripts/generate-mac-update-manifest.ts --version <ver> --arch <arm64|x64> --zip <path> --url <url> --out <path> [--notes <text>]"
    );
  }

  const manifest = await writeMacUpdateManifest({
    version,
    arch,
    zipPath: path.resolve(zipPath),
    downloadUrl,
    outPath: path.resolve(outPath),
    ...(releaseNotes !== undefined ? { releaseNotes } : {}),
  });

  console.log(
    `[manifest] wrote ${outPath} (${manifest.version}, ${manifest.size} bytes, sha256=${manifest.sha256.slice(0, 12)}...)`
  );
};

if (process.argv[1] === import.meta.filename) {
  await runCli();
}
