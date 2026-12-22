import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { UpdateProgress } from "@workspace/shared/desktop-update";
import { afterEach, describe, expect, it, vi } from "vitest";

import { downloadAndVerifyArchive } from "../src/updater/downloader";

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aify-updater-dl-"));
  tempDirs.push(dir);
  return dir;
};

const streamFromChunks = (
  chunks: readonly string[]
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
};

describe("updater downloader", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  it("streams an archive, reports progress and speed, verifies SHA-256, and renames atomically", async () => {
    const dir = await makeTempDir();
    const content = "hello-update-archive-payload";
    const expectedSha256 = createHash("sha256").update(content).digest("hex");
    const progressEvents: UpdateProgress[] = [];
    const onVerifying = vi.fn<() => void>();

    const filePath = await downloadAndVerifyArchive({
      url: "https://mock.local/update.zip",
      expectedSha256,
      expectedSize: content.length,
      destinationDir: dir,
      filename: "update.zip",
      onProgress: (progress) => {
        progressEvents.push(progress);
      },
      onVerifying,
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            streamFromChunks(["hello-", "update-", "archive-payload"]),
            {
              status: 200,
              headers: { "content-length": String(content.length) },
            }
          )
        ),
    });

    await expect(readFile(filePath, "utf-8")).resolves.toBe(content);
    expect(onVerifying).toHaveBeenCalledOnce();
    expect(progressEvents.at(-1)).toMatchObject({
      downloadedBytes: content.length,
      totalBytes: content.length,
      percent: 100,
    });
    expect(progressEvents.at(-1)?.bytesPerSecond).toBeGreaterThanOrEqual(0);
    await expect(readdir(dir)).resolves.toStrictEqual(["update.zip"]);
  });

  it("rejects SHA-256 mismatch and removes temporary files", async () => {
    const dir = await makeTempDir();

    await expect(
      downloadAndVerifyArchive({
        url: "https://mock.local/corrupt.zip",
        expectedSha256: "0".repeat(64),
        destinationDir: dir,
        filename: "update.zip",
        onProgress: () => {},
        onVerifying: () => {},
        fetchImpl: () =>
          Promise.resolve(
            new Response(streamFromChunks(["corrupt"]), { status: 200 })
          ),
      })
    ).rejects.toThrow("SHA-256");

    await expect(readdir(dir)).resolves.toStrictEqual([]);
  });

  it("aborts cleanly and removes partial files on cancel", async () => {
    const dir = await makeTempDir();
    const controller = new AbortController();

    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new TextEncoder().encode("partial"));
        controller.abort();
      },
    });

    await expect(
      downloadAndVerifyArchive({
        url: "https://mock.local/slow.zip",
        expectedSha256: "0".repeat(64),
        destinationDir: dir,
        filename: "update.zip",
        signal: controller.signal,
        onProgress: () => {},
        onVerifying: () => {},
        fetchImpl: () => Promise.resolve(new Response(stream, { status: 200 })),
      })
    ).rejects.toThrow(/cancel/i);

    await expect(readdir(dir)).resolves.toStrictEqual([]);
  });
});
