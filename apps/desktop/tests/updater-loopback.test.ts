import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { startLoopbackHandoff } from "../src/updater/loopback-handoff";

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aify-updater-loopback-"));
  tempDirs.push(dir);
  return dir;
};

describe("updater loopback handoff", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  it("serves the Squirrel.Mac manifest and zip over a tokenized 127.0.0.1 URL and closes cleanly", async () => {
    const dir = await makeTempDir();
    const archivePath = path.join(dir, "update.zip");
    await writeFile(archivePath, "zip-bytes", "utf-8");

    const handoff = await startLoopbackHandoff({
      archivePath,
      manifest: {
        name: "Aify Zero 0.0.1-beta.2",
        version: "0.0.1-beta.2",
        url: "https://example.com/update.zip",
        sha256: "a".repeat(64),
        size: 9,
        pub_date: "2026-12-21T00:00:00.000Z",
        notes: "Notes",
      },
    });

    let badStatus: number;
    let manifest: {
      url: string;
      name: string;
      notes: string;
      pub_date: string;
    };
    let zipBody: string;
    let zipContentType: string | null;

    try {
      const feedUrl = new URL(handoff.feedUrl);
      const badResponse = await fetch(
        `${feedUrl.origin}/wrong-token/manifest.json`
      );
      badStatus = badResponse.status;

      const manifestRes = await fetch(handoff.feedUrl);
      manifest = (await manifestRes.json()) as typeof manifest;

      const zipRes = await fetch(manifest.url);
      zipContentType = zipRes.headers.get("content-type");
      zipBody = await zipRes.text();
    } finally {
      await handoff.close();
      await handoff.close();
    }

    expect({
      hostname: new URL(handoff.feedUrl).hostname,
      badStatus,
      name: manifest.name,
      notes: manifest.notes,
      pubDate: manifest.pub_date,
      zipContentType,
      zipBody,
    }).toStrictEqual({
      hostname: "127.0.0.1",
      badStatus: 404,
      name: "Aify Zero 0.0.1-beta.2",
      notes: "Notes",
      pubDate: "2026-12-21T00:00:00.000Z",
      zipContentType: "application/zip",
      zipBody: "zip-bytes",
    });

    await expect(fetch(handoff.feedUrl)).rejects.toThrow(/fetch failed/i);
  });
});
