/**
 * Lightweight self-updating watchdog for standalone `aify worker` processes.
 *
 * Supervises one child Worker process over Node IPC:
 * 1. Polls Brain `/api/worker/bundle.sha256` (and responds to manual `worker.update`
 *    triggers forwarded over IPC or child `version_mismatch` exits).
 * 2. Downloads `/api/worker/bundle` to a sibling temp file and strictly verifies
 *    SHA-256 BEFORE touching the running Worker.
 * 3. Signals the child to drain all in-flight execs (`drain_for_update`), waits
 *    until every active command settles cleanly, atomically swaps the bundle via
 *    `rename()`, and respawns onto the verified bundle.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { normalizeBrainUrl } from "./connector";

/** Public Brain HTTP route serving the compiled single-file Worker bundle. */
export const WORKER_BUNDLE_PATH = "/api/worker/bundle";

/** Public Brain HTTP route serving the Worker bundle SHA-256 metadata. */
export const WORKER_BUNDLE_SHA256_PATH = "/api/worker/bundle.sha256";

/** Environment flag marking a child process spawned by the watchdog. */
export const WORKER_CHILD_ENV = "AIFY_WORKER_CHILD";

/** Environment flag telling the child Worker it is watchdog-managed (`self-update`). */
export const WORKER_WATCHDOG_ENV = "AIFY_WORKER_WATCHDOG";

/** Environment variable carrying the active bundle SHA-256 into the child Worker. */
export const WORKER_BUNDLE_SHA256_ENV = "AIFY_WORKER_BUNDLE_SHA256";

/** Environment variable overriding the watchdog update poll interval (ms). */
export const WORKER_UPDATE_INTERVAL_ENV = "AIFY_WORKER_UPDATE_INTERVAL_MS";

/** Exit code returned by a child Worker after its token is revoked. */
export const EXIT_CODE_REVOKED = 2;

/** Exit code returned by a child Worker on incompatible protocol major version. */
export const EXIT_CODE_VERSION_MISMATCH = 3;

/** Exit code returned by a child Worker after draining active execs for an update. */
export const EXIT_CODE_UPDATE_READY = 75;

/** Default poll interval for checking Brain bundle updates (5 minutes). */
export const DEFAULT_WATCHDOG_POLL_INTERVAL_MS = 5 * 60 * 1000;

/** Default safety cap while waiting for in-flight execs to drain (5 minutes). */
export const DEFAULT_WATCHDOG_DRAIN_TIMEOUT_MS = 5 * 60 * 1000;

export type WatchdogToChildMessage = {
  readonly type: "drain_for_update";
  readonly targetSha256: string;
};

export type ChildToWatchdogMessage = {
  readonly type: "update_requested";
  readonly targetSha256?: string;
};

export interface BrainBundleMetadata {
  readonly sha256: string;
  readonly protocolVersion: number;
  readonly size: number;
}

export interface WatchdogOptions {
  readonly brainUrl: string;
  readonly bundlePath: string;
  readonly childArgs: readonly string[];
  readonly nodeExecPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly pollIntervalMs?: number;
  readonly drainTimeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly onLog?: (message: string) => void;
  readonly onUpdated?: (info: {
    readonly previousSha256: string;
    readonly nextSha256: string;
  }) => void;
}

export interface WatchdogHandle {
  /** Trigger an immediate update check (for tests or manual invocations). */
  checkNow(): Promise<boolean>;
  /** Stop the watchdog and child cleanly. */
  stop(): Promise<void>;
  /** Resolves with the final process exit code when the watchdog stops. */
  readonly done: Promise<number>;
}

/** Compute the lowercase hex SHA-256 digest of a file on disk. */
export async function computeFileSha256(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash("sha256").update(bytes).digest("hex");
}

/** Query the Brain's current Worker bundle SHA-256 metadata. */
export async function fetchBrainBundleMeta(
  brainUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<BrainBundleMetadata | null> {
  const origin = normalizeBrainUrl(brainUrl);
  const response = await fetchImpl(`${origin}${WORKER_BUNDLE_SHA256_PATH}`, {
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    return null;
  }
  const raw = (await response.json()) as {
    sha256?: unknown;
    protocolVersion?: unknown;
    size?: unknown;
  };
  if (
    typeof raw.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/iu.test(raw.sha256.trim())
  ) {
    return null;
  }
  return {
    sha256: raw.sha256.trim().toLowerCase(),
    protocolVersion:
      typeof raw.protocolVersion === "number" ? raw.protocolVersion : 0,
    size: typeof raw.size === "number" ? raw.size : 0,
  };
}

/**
 * Download the Brain's Worker bundle to a sibling temporary file and verify its
 * SHA-256 digest strictly before returning the temp path for atomic swap.
 */
export async function downloadAndVerifyWorkerBundle(options: {
  readonly brainUrl: string;
  readonly expectedSha256: string;
  readonly destPath: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<string> {
  const origin = normalizeBrainUrl(options.brainUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const expected = options.expectedSha256.trim().toLowerCase();

  const response = await fetchFn(`${origin}${WORKER_BUNDLE_PATH}`);
  if (!response.ok) {
    throw new Error(
      `Failed to download Worker bundle (HTTP ${String(response.status)}).`
    );
  }

  const headerSha = response.headers
    .get("x-aify-worker-sha256")
    ?.trim()
    .toLowerCase();
  if (
    headerSha !== undefined &&
    headerSha.length > 0 &&
    headerSha !== expected
  ) {
    throw new Error(
      `Worker bundle header digest mismatch: expected ${expected}, got ${headerSha}.`
    );
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  const actualSha = createHash("sha256").update(bytes).digest("hex");
  if (actualSha !== expected) {
    throw new Error(
      `Worker bundle SHA-256 verification failed: expected ${expected}, got ${actualSha}.`
    );
  }

  const tempPath = join(
    dirname(options.destPath),
    `.worker.mjs.update-${String(process.pid)}-${randomUUID()}.tmp`
  );
  await writeFile(tempPath, bytes, { mode: 0o755 });
  try {
    await chmod(tempPath, 0o755);
  } catch {
    // chmod is best-effort on Windows.
  }
  return tempPath;
}

function isChildUpdateMessage(value: unknown): value is ChildToWatchdogMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "update_requested"
  );
}

/**
 * Supervise a standalone `aify worker` child process with SHA-256 verified,
 * idle-draining atomic bundle self-updates.
 */
export function startWorkerWatchdog(options: WatchdogOptions): WatchdogHandle {
  const origin = normalizeBrainUrl(options.brainUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const nodeExec = options.nodeExecPath ?? process.execPath;
  const pollIntervalMs =
    options.pollIntervalMs ?? DEFAULT_WATCHDOG_POLL_INTERVAL_MS;
  const drainTimeoutMs =
    options.drainTimeoutMs ?? DEFAULT_WATCHDOG_DRAIN_TIMEOUT_MS;
  const log =
    options.onLog ??
    ((msg: string) => {
      process.stderr.write(`[worker-watchdog] ${msg}\n`);
    });

  let stopping = false;
  let activeChild: ChildProcess | undefined;
  let activeChildExited: Promise<number> | undefined;
  let currentSha256 = "";
  let updateInFlight: Promise<boolean> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pendingSwap: {
    readonly tempPath: string;
    readonly nextSha256: string;
  } | null = null;

  const isStopping = (): boolean => stopping;

  const discardPendingSwap = async (): Promise<void> => {
    if (pendingSwap === null) {
      return;
    }
    const stale = pendingSwap.tempPath;
    pendingSwap = null;
    await rm(stale, { force: true }).catch(() => undefined);
  };

  const stopChildProcess = async (child: ChildProcess): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    const exited =
      activeChildExited ??
      new Promise<number>((resolve) => {
        child.once("exit", (code) => resolve(code ?? 0));
      });
    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          killTimer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // Ignore already-exited child.
            }
            resolve();
          }, 5000);
          killTimer.unref();
        }),
      ]);
    } finally {
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
      }
    }
  };

  const applyPendingSwap = async (): Promise<void> => {
    if (pendingSwap === null) {
      return;
    }
    const swap = pendingSwap;
    pendingSwap = null;
    const previousSha256 = currentSha256;
    try {
      await rename(swap.tempPath, options.bundlePath);
      currentSha256 = swap.nextSha256;
      log(
        `updated worker bundle ${previousSha256.slice(0, 12)} -> ${swap.nextSha256.slice(0, 12)}`
      );
      options.onUpdated?.({
        previousSha256,
        nextSha256: swap.nextSha256,
      });
    } catch (error) {
      await rm(swap.tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  };

  const tryApplyPendingSwap = async (): Promise<boolean> => {
    try {
      await applyPendingSwap();
      return true;
    } catch (error) {
      log(
        `failed to swap worker bundle: ${error instanceof Error ? error.message : String(error)}`
      );
      return false;
    }
  };

  const performUpdateCheck = async (): Promise<boolean> => {
    if (stopping) {
      return false;
    }
    if (updateInFlight !== undefined) {
      return await updateInFlight;
    }

    const run = (async (): Promise<boolean> => {
      let tempPath: string | undefined;
      try {
        const meta = await fetchBrainBundleMeta(origin, fetchFn);
        if (meta === null) {
          return false;
        }
        if (meta.sha256 === currentSha256) {
          return false;
        }

        log(
          `detected newer worker bundle ${meta.sha256.slice(0, 12)} (current ${currentSha256.slice(0, 12)}); downloading and verifying SHA-256`
        );
        tempPath = await downloadAndVerifyWorkerBundle({
          brainUrl: origin,
          expectedSha256: meta.sha256,
          destPath: options.bundlePath,
          fetchImpl: fetchFn,
        });

        if (stopping) {
          await rm(tempPath, { force: true }).catch(() => undefined);
          return false;
        }

        await discardPendingSwap();
        pendingSwap = { tempPath, nextSha256: meta.sha256 };
        tempPath = undefined;

        const child = activeChild;
        const childExited = activeChildExited;
        if (
          child !== undefined &&
          child.exitCode === null &&
          child.signalCode === null
        ) {
          const message: WatchdogToChildMessage = {
            type: "drain_for_update",
            targetSha256: meta.sha256,
          };
          let sentDrain = false;
          if (child.connected && typeof child.send === "function") {
            try {
              sentDrain = child.send(message);
            } catch {
              sentDrain = false;
            }
          }
          if (!sentDrain) {
            await stopChildProcess(child);
            return true;
          }
          // Wait for child to finish draining active execs before returning.
          if (childExited !== undefined) {
            let drainTimedOut = false;
            let drainTimer: ReturnType<typeof setTimeout> | undefined;
            try {
              await Promise.race([
                childExited,
                new Promise<void>((resolve) => {
                  if (drainTimeoutMs > 0) {
                    drainTimer = setTimeout(() => {
                      drainTimedOut = true;
                      resolve();
                    }, drainTimeoutMs);
                    drainTimer.unref();
                  }
                }),
              ]);
            } finally {
              if (drainTimer !== undefined) {
                clearTimeout(drainTimer);
              }
            }
            if (drainTimedOut) {
              log("drain timeout exceeded during self-update; stopping child");
              await stopChildProcess(child);
            }
          }
        } else {
          return await tryApplyPendingSwap();
        }
        return true;
      } catch (error) {
        if (tempPath !== undefined) {
          await rm(tempPath, { force: true }).catch(() => undefined);
        }
        log(
          `self-update skipped: ${error instanceof Error ? error.message : String(error)}`
        );
        return false;
      }
    })();

    updateInFlight = run;
    try {
      return await run;
    } finally {
      if (updateInFlight === run) {
        updateInFlight = undefined;
      }
    }
  };

  const spawnChild = (): {
    readonly child: ChildProcess;
    readonly exited: Promise<number>;
  } => {
    const child = spawn(nodeExec, [options.bundlePath, ...options.childArgs], {
      env: {
        ...(options.env ?? process.env),
        [WORKER_CHILD_ENV]: "1",
        [WORKER_WATCHDOG_ENV]: "1",
        [WORKER_BUNDLE_SHA256_ENV]: currentSha256,
      },
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });

    child.on("message", (message) => {
      if (isChildUpdateMessage(message)) {
        void performUpdateCheck();
      }
    });

    const exited = new Promise<number>((resolve) => {
      child.once("exit", (code) => {
        resolve(code ?? 0);
      });
      child.once("error", () => {
        resolve(1);
      });
    });

    return { child, exited };
  };

  const stop = async (): Promise<void> => {
    if (stopping) {
      await done;
      return;
    }
    stopping = true;
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    await discardPendingSwap();
    if (activeChild !== undefined) {
      await stopChildProcess(activeChild);
    }
    await done;
  };

  const onAbort = (): void => {
    void stop();
  };
  if (options.signal?.aborted) {
    stopping = true;
  } else {
    options.signal?.addEventListener("abort", onAbort, { once: true });
  }

  const done = (async (): Promise<number> => {
    try {
      currentSha256 = await computeFileSha256(options.bundlePath);
      if (pollIntervalMs > 0) {
        pollTimer = setInterval(() => {
          void performUpdateCheck();
        }, pollIntervalMs);
        pollTimer.unref();
      }

      while (!isStopping()) {
        if (pendingSwap !== null) {
          await tryApplyPendingSwap();
        }
        const { child, exited } = spawnChild();
        activeChild = child;
        activeChildExited = exited;

        const exitCode = await exited;
        if (activeChild === child) {
          activeChild = undefined;
          activeChildExited = undefined;
        }

        if (stopping) {
          return 0;
        }

        if (exitCode === EXIT_CODE_REVOKED) {
          return EXIT_CODE_REVOKED;
        }

        if (pendingSwap !== null) {
          await tryApplyPendingSwap();
          continue;
        }

        if (exitCode === EXIT_CODE_UPDATE_READY) {
          continue;
        }

        if (exitCode === EXIT_CODE_VERSION_MISMATCH) {
          // Attempt one immediate self-update from the Brain to heal major skew.
          const updated = await performUpdateCheck();
          if (updated) {
            continue;
          }
          return EXIT_CODE_VERSION_MISMATCH;
        }

        if (exitCode === 0) {
          return 0;
        }

        // Brief backoff before respawning after an unexpected crash.
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1000);
          timer.unref();
        });
      }
      return 0;
    } finally {
      if (pollTimer !== undefined) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      await discardPendingSwap();
    }
  })();

  return {
    checkNow: performUpdateCheck,
    stop,
    done,
  };
}
