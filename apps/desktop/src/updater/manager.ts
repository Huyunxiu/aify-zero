import { rm } from "node:fs/promises";
import path from "node:path";

import { DESKTOP_UPDATE_API_URL_ENV } from "@workspace/shared/desktop-update";
import type {
  DesktopUpdateSnapshot,
  DesktopUpdateStatus,
  UpdatePreferences,
  UpdatePreferencesPatch,
} from "@workspace/shared/desktop-update";

import { downloadAndVerifyArchive } from "./downloader";
import { checkGitHubReleases } from "./github-releases";
import type { ResolvedUpdateRelease } from "./github-releases";
import { startLoopbackHandoff } from "./loopback-handoff";
import type { LoopbackHandoff } from "./loopback-handoff";
import {
  defaultUpdatePreferences,
  readUpdatePreferences,
  UPDATE_PREFERENCES_FILENAME,
  writeUpdatePreferences,
} from "./preferences";

/** Minimal subset of Electron's `autoUpdater` used by the macOS updater. */
export type AutoUpdaterAdapter = {
  setFeedURL(options: { url: string; serverType?: "default" | "json" }): void;
  checkForUpdates(): void;
  quitAndInstall(): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
};

/** Configuration and injectable boundaries for `DesktopUpdateManager`. */
export type DesktopUpdateManagerOptions = {
  readonly userDataDir: string;
  readonly currentVersion: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly isPackaged: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly autoUpdater?: AutoUpdaterAdapter;
  readonly fetchImpl?: typeof fetch;
  readonly onStateChange: (snapshot: DesktopUpdateSnapshot) => void;
  readonly prepareQuitAndInstall: () => Promise<void>;
  readonly log: (message: string) => void;
  readonly startupDelayMs?: number;
  readonly checkIntervalMs?: number;
  readonly handoffTimeoutMs?: number;
};

const DEFAULT_STARTUP_DELAY_MS = 15_000;
const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_HANDOFF_TIMEOUT_MS = 60_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error &&
      (error.name === "AbortError" ||
        error.message === "Update download cancelled")) ||
    false
  );
}

/** Coordinates update checks, preferences, verified downloads, and Squirrel.Mac handoff. */
export class DesktopUpdateManager {
  private readonly options: DesktopUpdateManagerOptions;
  private readonly preferencesPath: string;
  private readonly downloadDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly supported: boolean;

  private preferences: UpdatePreferences;
  private status: DesktopUpdateStatus = { state: "idle" };
  private candidate: ResolvedUpdateRelease | null = null;
  private activeDownloadController: AbortController | null = null;
  private activeHandoff: LoopbackHandoff | null = null;
  private activeCheck: Promise<DesktopUpdateSnapshot> | null = null;
  private activeDownload: Promise<DesktopUpdateSnapshot> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: DesktopUpdateManagerOptions) {
    this.options = options;
    this.env = options.env ?? process.env;
    this.preferencesPath = path.join(
      options.userDataDir,
      UPDATE_PREFERENCES_FILENAME
    );
    this.downloadDir = path.join(options.userDataDir, "updates");
    this.preferences = defaultUpdatePreferences(options.currentVersion);
    this.supported =
      options.platform === "darwin" &&
      (options.isPackaged ||
        Boolean(this.env[DESKTOP_UPDATE_API_URL_ENV]?.trim()));
  }

  /** Load persisted update preferences from disk and emit the initial snapshot. */
  async init(): Promise<DesktopUpdateSnapshot> {
    this.preferences = await readUpdatePreferences(
      this.preferencesPath,
      this.options.currentVersion
    );
    return this.emit();
  }

  /** Return the current update state snapshot. */
  getSnapshot(): DesktopUpdateSnapshot {
    return {
      currentVersion: this.options.currentVersion,
      supported: this.supported,
      preferences: this.preferences,
      status: this.status,
    };
  }

  /** Start delayed and periodic update checks for packaged or overridden runs. */
  startPeriodicChecks(): void {
    if (!this.supported) {
      return;
    }

    this.stop();
    const startupDelayMs =
      this.options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS;
    const intervalMs =
      this.options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;

    this.startupTimer = setTimeout(() => {
      void this.check();
    }, startupDelayMs);
    this.startupTimer.unref?.();

    this.intervalTimer = setInterval(() => {
      void this.check();
    }, intervalMs);
    this.intervalTimer.unref?.();
  }

  /** Cancel timers, in-flight downloads, and any active loopback handoff server. */
  stop(): void {
    if (this.startupTimer !== null) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer !== null) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    this.activeDownloadController?.abort();
    if (this.activeHandoff !== null) {
      const handoff = this.activeHandoff;
      this.activeHandoff = null;
      void handoff.close();
    }
  }

  /** Check GitHub Releases for a newer build on the selected Update Channel. */
  check(): Promise<DesktopUpdateSnapshot> {
    if (this.activeCheck !== null) {
      return this.activeCheck;
    }
    if (
      this.status.state === "downloading" ||
      this.status.state === "verifying" ||
      this.status.state === "ready"
    ) {
      return Promise.resolve(this.getSnapshot());
    }

    this.activeCheck = this.runCheck().finally(() => {
      this.activeCheck = null;
    });
    return this.activeCheck;
  }

  /** Download, verify, and hand off the available update archive to Squirrel.Mac. */
  async download(): Promise<DesktopUpdateSnapshot> {
    if (this.activeDownload !== null) {
      return await this.activeDownload;
    }
    if (this.status.state === "ready") {
      return this.getSnapshot();
    }
    if (this.candidate === null) {
      const checked = await this.check();
      if (this.candidate === null || this.status.state !== "available") {
        return checked;
      }
    }

    const release = this.candidate;
    this.activeDownload = this.runDownload(release).finally(() => {
      this.activeDownload = null;
    });
    return await this.activeDownload;
  }

  /** Abort an active download and remove any temporary archive files. */
  async cancelDownload(): Promise<DesktopUpdateSnapshot> {
    if (this.status.state === "ready") {
      return this.getSnapshot();
    }

    this.activeDownloadController?.abort();
    await this.closeHandoff();
    if (this.activeDownload !== null) {
      await this.activeDownload.catch(() => undefined);
    }
    await rm(this.downloadDir, { recursive: true, force: true }).catch(
      () => undefined
    );

    if (this.candidate !== null) {
      this.setStatus({
        state: "available",
        version: this.candidate.version,
        ...(this.candidate.releaseNotes !== undefined
          ? { releaseNotes: this.candidate.releaseNotes }
          : {}),
        ...(this.candidate.publishedAt !== undefined
          ? { publishedAt: this.candidate.publishedAt }
          : {}),
      });
    } else {
      this.setStatus({ state: "idle" });
    }

    return this.getSnapshot();
  }

  /** Prepare application services for shutdown and invoke Squirrel.Mac quit-and-install. */
  async install(): Promise<void> {
    if (this.status.state !== "ready") {
      return;
    }
    if (this.options.autoUpdater === undefined) {
      throw new Error("Desktop auto-updater is unavailable in this build");
    }

    this.stop();
    await this.options.prepareQuitAndInstall();
    this.options.autoUpdater.quitAndInstall();
  }

  /** Persist updated Update Mode or Update Channel preferences and re-check when channel changes. */
  async setPreferences(
    patch: UpdatePreferencesPatch
  ): Promise<DesktopUpdateSnapshot> {
    const previousChannel = this.preferences.channel;
    const next: UpdatePreferences = {
      mode: patch.mode ?? this.preferences.mode,
      channel: patch.channel ?? this.preferences.channel,
    };
    await writeUpdatePreferences(this.preferencesPath, next);
    this.preferences = next;
    this.emit();

    if (
      next.channel !== previousChannel &&
      this.status.state !== "downloading" &&
      this.status.state !== "verifying" &&
      this.status.state !== "ready"
    ) {
      this.candidate = null;
      return await this.check();
    }

    return this.getSnapshot();
  }

  private async runCheck(): Promise<DesktopUpdateSnapshot> {
    if (this.options.platform !== "darwin") {
      this.setStatus({
        state: "up-to-date",
        checkedAt: new Date().toISOString(),
      });
      return this.getSnapshot();
    }

    this.setStatus({ state: "checking" });

    try {
      const release = await checkGitHubReleases({
        currentVersion: this.options.currentVersion,
        channel: this.preferences.channel,
        arch: this.options.arch,
        env: this.env,
        fetchImpl: this.options.fetchImpl,
      });

      if (release === null) {
        this.candidate = null;
        this.setStatus({
          state: "up-to-date",
          checkedAt: new Date().toISOString(),
        });
        return this.getSnapshot();
      }

      this.candidate = release;
      this.setStatus({
        state: "available",
        version: release.version,
        ...(release.releaseNotes !== undefined
          ? { releaseNotes: release.releaseNotes }
          : {}),
        ...(release.publishedAt !== undefined
          ? { publishedAt: release.publishedAt }
          : {}),
      });

      if (this.preferences.mode === "automatic" && this.supported) {
        return await this.download();
      }

      return this.getSnapshot();
    } catch (error) {
      const message = errorMessage(error);
      this.options.log(`Update check failed: ${message}`);
      this.setStatus({
        state: "error",
        message,
        canRetry: true,
      });
      return this.getSnapshot();
    }
  }

  private async runDownload(
    release: ResolvedUpdateRelease
  ): Promise<DesktopUpdateSnapshot> {
    const controller = new AbortController();
    this.activeDownloadController = controller;
    let archivePath: string | null = null;

    this.setStatus({
      state: "downloading",
      version: release.version,
      progress: {
        downloadedBytes: 0,
        totalBytes: release.manifest.size,
        percent: 0,
        bytesPerSecond: 0,
      },
    });

    try {
      archivePath = await downloadAndVerifyArchive({
        url: release.manifest.url,
        expectedSha256: release.manifest.sha256,
        expectedSize: release.manifest.size,
        destinationDir: this.downloadDir,
        filename: `update-${release.version}.zip`,
        signal: controller.signal,
        fetchImpl: this.options.fetchImpl,
        onProgress: (progress) => {
          if (controller.signal.aborted) {
            return;
          }
          this.setStatus({
            state: "downloading",
            version: release.version,
            progress,
          });
        },
        onVerifying: () => {
          if (controller.signal.aborted) {
            return;
          }
          this.setStatus({ state: "verifying", version: release.version });
        },
      });

      if (controller.signal.aborted) {
        return this.getSnapshot();
      }

      if (this.options.autoUpdater !== undefined) {
        await this.handOffToAutoUpdater(
          this.options.autoUpdater,
          archivePath,
          release
        );
      }

      if (controller.signal.aborted) {
        return this.getSnapshot();
      }

      this.setStatus({
        state: "ready",
        version: release.version,
        ...(release.releaseNotes !== undefined
          ? { releaseNotes: release.releaseNotes }
          : {}),
      });
      return this.getSnapshot();
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        return this.getSnapshot();
      }

      const message = errorMessage(error);
      this.options.log(`Update download failed: ${message}`);
      this.setStatus({
        state: "error",
        message,
        version: release.version,
        canRetry: true,
      });
      return this.getSnapshot();
    } finally {
      this.activeDownloadController = null;
      await this.closeHandoff();
      if (archivePath !== null) {
        await rm(archivePath, { force: true }).catch(() => undefined);
      }
    }
  }

  private async handOffToAutoUpdater(
    autoUpdater: AutoUpdaterAdapter,
    archivePath: string,
    release: ResolvedUpdateRelease
  ): Promise<void> {
    const handoff = await startLoopbackHandoff({
      archivePath,
      manifest: release.manifest,
    });
    this.activeHandoff = handoff;

    const timeoutMs =
      this.options.handoffTimeoutMs ?? DEFAULT_HANDOFF_TIMEOUT_MS;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `Timed out waiting for Squirrel.Mac update handoff (${timeoutMs}ms)`
          )
        );
      }, timeoutMs);
      timer.unref?.();

      const cleanup = (): void => {
        clearTimeout(timer);
        autoUpdater.removeListener("update-downloaded", onDownloaded);
        autoUpdater.removeListener("update-not-available", onNotAvailable);
        autoUpdater.removeListener("error", onError);
      };

      const onDownloaded = (): void => {
        cleanup();
        resolve();
      };

      const onNotAvailable = (): void => {
        cleanup();
        reject(new Error("Squirrel.Mac reported no update available"));
      };

      const onError = (error: unknown): void => {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      autoUpdater.on("update-downloaded", onDownloaded);
      autoUpdater.on("update-not-available", onNotAvailable);
      autoUpdater.on("error", onError);
      autoUpdater.setFeedURL({ url: handoff.feedUrl, serverType: "json" });
      autoUpdater.checkForUpdates();
    });
  }

  private async closeHandoff(): Promise<void> {
    if (this.activeHandoff === null) {
      return;
    }
    const handoff = this.activeHandoff;
    this.activeHandoff = null;
    await handoff.close();
  }

  private setStatus(status: DesktopUpdateStatus): void {
    this.status = status;
    this.emit();
  }

  private emit(): DesktopUpdateSnapshot {
    const snapshot = this.getSnapshot();
    this.options.onStateChange(snapshot);
    return snapshot;
  }
}
