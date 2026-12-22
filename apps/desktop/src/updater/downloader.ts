import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";

import type { UpdateProgress } from "@workspace/shared/desktop-update";

/** Options for streaming, hashing, and atomically saving an update archive. */
export type DownloadArchiveOptions = {
  readonly url: string;
  readonly expectedSha256: string;
  readonly expectedSize?: number;
  readonly destinationDir: string;
  readonly filename: string;
  readonly signal?: AbortSignal;
  readonly onProgress: (progress: UpdateProgress) => void;
  readonly onVerifying: () => void;
  readonly fetchImpl?: typeof fetch;
  readonly progressIntervalMs?: number;
};

const DEFAULT_PROGRESS_INTERVAL_MS = 150;

/** Download a release archive, report throttled progress and speed, verify SHA-256, and rename atomically. */
export async function downloadAndVerifyArchive(
  options: DownloadArchiveOptions
): Promise<string> {
  const fetchFn = options.fetchImpl ?? fetch;
  const intervalMs = options.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;
  await mkdir(options.destinationDir, { recursive: true });

  const finalPath = path.join(options.destinationDir, options.filename);
  const partPath = `${finalPath}.part`;

  await rm(partPath, { force: true });

  const response = await fetchFn(options.url, {
    headers: { "User-Agent": "Aify-Zero-Updater" },
    signal: options.signal,
  });
  if (!response.ok || response.body === null) {
    throw new Error(
      `Failed to download update: HTTP ${response.status} ${response.statusText}`.trim()
    );
  }

  const headerLength = Number(response.headers.get("content-length") ?? "0");
  const totalBytes =
    Number.isFinite(headerLength) && headerLength > 0
      ? headerLength
      : (options.expectedSize ?? 0);

  const hash = createHash("sha256");
  const writer = createWriteStream(partPath);
  const reader = response.body.getReader();

  let downloadedBytes = 0;
  let lastEmitAt = 0;
  let lastSampleAt = Date.now();
  let lastSampleBytes = 0;
  let currentSpeed = 0;

  const emitProgress = (now: number, force: boolean): void => {
    if (!force && now - lastEmitAt < intervalMs) {
      return;
    }

    const elapsedMs = now - lastSampleAt;
    if (elapsedMs >= 50 || force) {
      const deltaBytes = downloadedBytes - lastSampleBytes;
      const elapsedSeconds = Math.max(elapsedMs / 1000, 0.001);
      const sampleSpeed = Math.max(0, deltaBytes / elapsedSeconds);
      currentSpeed =
        currentSpeed === 0
          ? sampleSpeed
          : currentSpeed * 0.6 + sampleSpeed * 0.4;
      lastSampleAt = now;
      lastSampleBytes = downloadedBytes;
    }

    const percent =
      totalBytes > 0
        ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
        : 0;

    options.onProgress({
      downloadedBytes,
      totalBytes,
      percent,
      bytesPerSecond: Math.round(currentSpeed),
    });
    lastEmitAt = now;
  };

  const writeChunk = async (chunk: Uint8Array): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      writer.write(chunk, (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  };

  const closeWriter = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      writer.end((error?: Error | null) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  };

  try {
    while (true) {
      if (options.signal?.aborted) {
        throw new Error("Update download cancelled");
      }

      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      if (value.byteLength === 0) {
        continue;
      }

      hash.update(value);
      await writeChunk(value);
      downloadedBytes += value.byteLength;
      emitProgress(Date.now(), false);
    }

    await closeWriter();
    emitProgress(Date.now(), true);

    options.onVerifying();
    const actualSha256 = hash.digest("hex").toLowerCase();
    const expectedSha256 = options.expectedSha256.toLowerCase();
    if (actualSha256 !== expectedSha256) {
      throw new Error(
        `SHA-256 verification failed: expected ${expectedSha256}, got ${actualSha256}`
      );
    }

    if (options.signal?.aborted) {
      throw new Error("Update download cancelled");
    }

    await rename(partPath, finalPath);
    return finalPath;
  } catch (error) {
    await new Promise<void>((resolve) => {
      if (writer.closed || writer.destroyed) {
        resolve();
        return;
      }
      writer.once("close", () => {
        resolve();
      });
      writer.destroy();
    });
    await reader.cancel().catch(() => undefined);
    await rm(partPath, { force: true });
    throw error;
  }
}
