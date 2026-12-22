import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type {
  DesktopUpdateSnapshot,
  UpdateManifest,
} from "@workspace/shared/desktop-update";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DesktopUpdateManager } from "../src/updater/manager";
import type { AutoUpdaterAdapter } from "../src/updater/manager";

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aify-updater-mgr-"));
  tempDirs.push(dir);
  return dir;
};

type FakeAutoUpdater = AutoUpdaterAdapter & {
  feedUrl?: string;
  checkCalls: number;
  quitCalls: number;
  emit: (event: string, ...args: unknown[]) => void;
};

const createFakeAutoUpdater = (
  behavior: "downloaded" | "error" | "manual" = "downloaded"
): FakeAutoUpdater => {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const updater: FakeAutoUpdater = {
    checkCalls: 0,
    quitCalls: 0,
    setFeedURL(options) {
      updater.feedUrl = options.url;
    },
    checkForUpdates() {
      updater.checkCalls += 1;
      if (behavior === "downloaded") {
        queueMicrotask(() => {
          updater.emit("update-downloaded");
        });
      } else if (behavior === "error") {
        queueMicrotask(() => {
          updater.emit("error", new Error("Squirrel signature mismatch"));
        });
      }
    },
    quitAndInstall() {
      updater.quitCalls += 1;
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
    removeListener(event, listener) {
      const list = listeners.get(event) ?? [];
      listeners.set(
        event,
        list.filter((entry) => entry !== listener)
      );
    },
    emit(event, ...args) {
      for (const listener of listeners.get(event) ?? []) {
        listener(...args);
      }
    },
  };
  return updater;
};

const makeMockFetch = (options: {
  readonly releases: readonly {
    readonly tag_name: string;
    readonly draft?: boolean;
    readonly prerelease?: boolean;
    readonly body?: string;
    readonly payload: string;
    readonly sha256Override?: string;
    readonly arch?: string;
  }[];
}): typeof fetch => {
  const manifestMap = new Map<string, UpdateManifest>();
  const payloadMap = new Map<string, string>();

  const releaseList = options.releases.map((release) => {
    const version = release.tag_name.replace(/^v/, "");
    const arch = release.arch ?? "arm64";
    const manifestUrl = `https://mock.local/manifests/${version}-${arch}.json`;
    const archiveUrl = `https://mock.local/zips/${version}-${arch}.zip`;
    const sha256 =
      release.sha256Override ??
      createHash("sha256").update(release.payload).digest("hex");

    manifestMap.set(manifestUrl, {
      name: `Aify Zero ${version}`,
      version,
      url: archiveUrl,
      sha256,
      size: Buffer.byteLength(release.payload, "utf-8"),
      pub_date: "2026-12-21T00:00:00.000Z",
      notes: release.body,
    });
    payloadMap.set(archiveUrl, release.payload);

    return {
      tag_name: release.tag_name,
      draft: release.draft ?? false,
      prerelease: release.prerelease ?? false,
      body: release.body ?? "",
      assets: [
        {
          name: `update-darwin-${arch}.json`,
          browser_download_url: manifestUrl,
        },
      ],
    };
  });

  return vi.fn<typeof fetch>((input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url === "https://mock.local/releases") {
      return Promise.resolve(Response.json(releaseList));
    }
    const manifest = manifestMap.get(url);
    if (manifest !== undefined) {
      return Promise.resolve(Response.json(manifest));
    }
    const payload = payloadMap.get(url);
    if (payload !== undefined) {
      return Promise.resolve(
        new Response(payload, {
          status: 200,
          headers: {
            "content-length": String(Buffer.byteLength(payload, "utf-8")),
          },
        })
      );
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  });
};

describe(DesktopUpdateManager, () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  it("stays at available in manual mode, then downloads, verifies, hands off via loopback, and installs cleanly", async () => {
    const userDataDir = await makeTempDir();
    const autoUpdater = createFakeAutoUpdater("downloaded");
    const callOrder: string[] = [];
    const seenStates: string[] = [];

    const manager = new DesktopUpdateManager({
      userDataDir,
      currentVersion: "0.0.1-beta.1",
      platform: "darwin",
      arch: "arm64",
      isPackaged: true,
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      autoUpdater,
      fetchImpl: makeMockFetch({
        releases: [
          {
            tag_name: "v0.0.1-beta.2",
            prerelease: true,
            body: "Fixes",
            payload: "signed-zip-content",
          },
        ],
      }),
      onStateChange: (snapshot: DesktopUpdateSnapshot) => {
        seenStates.push(snapshot.status.state);
      },
      prepareQuitAndInstall: () => {
        callOrder.push("prepare");
        return Promise.resolve();
      },
      log: () => {},
    });

    await manager.init();
    await manager.setPreferences({ mode: "manual" });

    const checked = await manager.check();
    const checksBeforeDownload = autoUpdater.checkCalls;
    const downloaded = await manager.download();
    await manager.install();

    // Loopback server and temp archive must be closed and removed after handoff.
    await expect(fetch(autoUpdater.feedUrl!)).rejects.toThrow(/fetch failed/i);
    await expect(
      readdir(path.join(userDataDir, "updates"))
    ).resolves.toStrictEqual([]);
    expect({
      checkedState: checked.status.state,
      checksBeforeDownload,
      downloadedState: downloaded.status.state,
      feedUrlIsLoopback: /^http:\/\/127\.0\.0\.1:\d+\//.test(
        autoUpdater.feedUrl ?? ""
      ),
      checkCallsAfterDownload: autoUpdater.checkCalls,
      hasDownloadingAndVerifying:
        seenStates.includes("downloading") && seenStates.includes("verifying"),
      callOrder,
      quitCalls: autoUpdater.quitCalls,
    }).toStrictEqual({
      checkedState: "available",
      checksBeforeDownload: 0,
      downloadedState: "ready",
      feedUrlIsLoopback: true,
      checkCallsAfterDownload: 1,
      hasDownloadingAndVerifying: true,
      callOrder: ["prepare"],
      quitCalls: 1,
    });
  });

  it("auto-downloads updates in automatic mode", async () => {
    const userDataDir = await makeTempDir();
    const autoUpdater = createFakeAutoUpdater("downloaded");

    const manager = new DesktopUpdateManager({
      userDataDir,
      currentVersion: "0.0.1-beta.1",
      platform: "darwin",
      arch: "arm64",
      isPackaged: true,
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      autoUpdater,
      fetchImpl: makeMockFetch({
        releases: [
          {
            tag_name: "v0.0.1",
            prerelease: false,
            payload: "stable-zip",
          },
        ],
      }),
      onStateChange: () => {},
      prepareQuitAndInstall: () => Promise.resolve(),
      log: () => {},
    });

    await manager.init();
    const snapshot = await manager.check();
    expect(snapshot.status).toMatchObject({ state: "ready", version: "0.0.1" });
  });

  it("reports a retryable error and cleans up when SHA-256 or Squirrel verification fails", async () => {
    const userDataDir = await makeTempDir();
    const autoUpdater = createFakeAutoUpdater("error");

    const manager = new DesktopUpdateManager({
      userDataDir,
      currentVersion: "0.0.1",
      platform: "darwin",
      arch: "arm64",
      isPackaged: true,
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      autoUpdater,
      fetchImpl: makeMockFetch({
        releases: [
          {
            tag_name: "v0.0.2",
            prerelease: false,
            payload: "good-zip",
          },
        ],
      }),
      onStateChange: () => {},
      prepareQuitAndInstall: () => Promise.resolve(),
      log: () => {},
    });

    await manager.init();
    await manager.setPreferences({ mode: "manual" });
    await manager.check();

    const failed = await manager.download();
    expect(failed.status).toMatchObject({
      state: "error",
      version: "0.0.2",
      canRetry: true,
    });
    await expect(
      readdir(path.join(userDataDir, "updates"))
    ).resolves.toStrictEqual([]);
    await expect(fetch(autoUpdater.feedUrl!)).rejects.toThrow(/fetch failed/i);
  });

  it("clears a cached beta update and never downgrades when switching from beta to stable", async () => {
    const userDataDir = await makeTempDir();
    const manager = new DesktopUpdateManager({
      userDataDir,
      currentVersion: "0.0.1-beta.1",
      platform: "darwin",
      arch: "arm64",
      isPackaged: true,
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      autoUpdater: createFakeAutoUpdater("downloaded"),
      fetchImpl: makeMockFetch({
        releases: [
          {
            tag_name: "v0.0.1-beta.2",
            prerelease: true,
            payload: "beta-2",
          },
        ],
      }),
      onStateChange: () => {},
      prepareQuitAndInstall: async () => {},
      log: () => {},
    });

    await manager.init();
    await manager.setPreferences({ mode: "manual" });
    const betaResult = await manager.check();
    expect(betaResult.status).toMatchObject({
      state: "available",
      version: "0.0.1-beta.2",
    });

    const switched = await manager.setPreferences({ channel: "stable" });
    expect(switched.preferences.channel).toBe("stable");
    expect(switched.status.state).toBe("up-to-date");
  });

  it("downloads only once when download() triggers check() in automatic mode", async () => {
    const userDataDir = await makeTempDir();
    const autoUpdater = createFakeAutoUpdater("downloaded");

    const manager = new DesktopUpdateManager({
      userDataDir,
      currentVersion: "0.0.1-beta.1",
      platform: "darwin",
      arch: "arm64",
      isPackaged: true,
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      autoUpdater,
      fetchImpl: makeMockFetch({
        releases: [
          {
            tag_name: "v0.0.1-beta.2",
            prerelease: true,
            payload: "beta-2-zip",
          },
        ],
      }),
      onStateChange: () => {},
      prepareQuitAndInstall: () => Promise.resolve(),
      log: () => {},
    });

    await manager.init();
    const result = await manager.download();
    expect({
      state: result.status.state,
      checkCalls: autoUpdater.checkCalls,
    }).toStrictEqual({
      state: "ready",
      checkCalls: 1,
    });
  });

  it("keeps ready state if cancelDownload() is called after Squirrel.Mac handoff completes", async () => {
    const userDataDir = await makeTempDir();
    const autoUpdater = createFakeAutoUpdater("downloaded");

    const manager = new DesktopUpdateManager({
      userDataDir,
      currentVersion: "0.0.1-beta.1",
      platform: "darwin",
      arch: "arm64",
      isPackaged: true,
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      autoUpdater,
      fetchImpl: makeMockFetch({
        releases: [
          {
            tag_name: "v0.0.1-beta.2",
            prerelease: true,
            payload: "beta-2-zip",
          },
        ],
      }),
      onStateChange: () => {},
      prepareQuitAndInstall: () => Promise.resolve(),
      log: () => {},
    });

    await manager.init();
    await manager.check();
    const afterCancel = await manager.cancelDownload();
    expect(afterCancel.status).toMatchObject({
      state: "ready",
      version: "0.0.1-beta.2",
    });
  });
});
