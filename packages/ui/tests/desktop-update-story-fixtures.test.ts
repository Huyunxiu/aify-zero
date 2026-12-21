import { afterEach, describe, expect, test, vi } from "vitest";

import {
  createInteractiveDesktopUpdateUpdater,
  createStaticDesktopUpdateUpdater,
  updateStorySidebarWorstCaseSnapshot,
  updateStorySnapshots,
  updateStoryWorstCaseSnapshot,
} from "../.storybook/fixtures/desktop-update";

describe("desktop update story fixtures", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("cover every updater state", () => {
    expect(Object.keys(updateStorySnapshots).toSorted()).toStrictEqual([
      "available",
      "checkError",
      "checking",
      "downloadError",
      "downloading",
      "idle",
      "ready",
      "upToDate",
      "verifying",
    ]);

    const states = new Set(
      Object.values(updateStorySnapshots).map(({ status }) => status.state)
    );
    expect(states).toStrictEqual(
      new Set([
        "idle",
        "checking",
        "up-to-date",
        "available",
        "downloading",
        "verifying",
        "ready",
        "error",
      ])
    );
  });

  test("use the requested downloading speed and both error retry paths", () => {
    expect({
      downloading: updateStorySnapshots.downloading.status,
      checkError: updateStorySnapshots.checkError.status,
      downloadError: updateStorySnapshots.downloadError.status,
    }).toMatchObject({
      downloading: {
        state: "downloading",
        version: "0.0.2-beta.1",
        progress: {
          percent: 42,
          bytesPerSecond: 6.2 * 1024 * 1024,
        },
      },
      checkError: { state: "error", canRetry: true },
      downloadError: {
        state: "error",
        version: "0.0.2-beta.1",
        canRetry: true,
      },
    });
    expect(updateStorySnapshots.checkError.status).not.toHaveProperty(
      "version"
    );
  });

  test("hold worst-case versions and messages for the layout checks", () => {
    const { status } = updateStoryWorstCaseSnapshot;
    const message = status.state === "error" ? status.message : "";

    expect(status.state).toBe("error");
    expect(message.length).toBeGreaterThan(200);
    expect(updateStoryWorstCaseSnapshot.currentVersion.length).toBeGreaterThan(
      60
    );
    expect(updateStorySidebarWorstCaseSnapshot.status).toMatchObject({
      state: "available",
      version: expect.stringMatching(/^.{80,}$/u),
    });
  });

  test("a static updater keeps the snapshot and presents resolved actions", async () => {
    const snapshot = updateStorySnapshots.available;
    const updater = createStaticDesktopUpdateUpdater(snapshot);

    const results = await Promise.all([
      updater.check(),
      updater.download(),
      updater.cancelDownload(),
      updater.install(),
      updater.setPreferences({ mode: "manual" }),
    ]);

    expect({
      sameSnapshot: updater.snapshot === snapshot,
      results,
    }).toStrictEqual({
      sameSnapshot: true,
      results: [undefined, undefined, undefined, undefined, undefined],
    });
  });

  test("the interactive updater runs check, cancel, retry, verify, and ready", async () => {
    vi.useFakeTimers();
    const updater = createInteractiveDesktopUpdateUpdater();
    const seen: string[] = [];
    updater.subscribe(() => {
      const { state } = updater.snapshot.status;
      if (seen.at(-1) !== state) {
        seen.push(state);
      }
    });

    const check = updater.check();
    const checkingState = updater.snapshot.status.state;
    await vi.advanceTimersByTimeAsync(700);
    await check;
    expect({
      checking: checkingState,
      available: updater.snapshot.status.state,
    }).toStrictEqual({ checking: "checking", available: "available" });

    const canceled = updater.download();
    await vi.advanceTimersByTimeAsync(300);
    expect(updater.snapshot.status).toMatchObject({
      state: "downloading",
      progress: { percent: 12 },
    });
    await updater.cancelDownload();
    await canceled;
    expect({
      state: updater.snapshot.status.state,
      timers: vi.getTimerCount(),
    }).toStrictEqual({ state: "available", timers: 0 });

    const first = updater.download();
    await vi.advanceTimersByTimeAsync(1000);
    await first;
    expect(updater.snapshot.status).toMatchObject({
      state: "error",
      version: "0.0.2-beta.1",
      canRetry: true,
    });

    const retry = updater.download();
    await vi.advanceTimersByTimeAsync(3000);
    await retry;
    expect({
      state: updater.snapshot.status.state,
      seen,
    }).toStrictEqual({
      state: "ready",
      seen: [
        "checking",
        "available",
        "downloading",
        "available",
        "downloading",
        "error",
        "downloading",
        "verifying",
        "ready",
      ],
    });

    updater.dispose();
  });

  test("the interactive updater ignores check while it is busy", async () => {
    vi.useFakeTimers();
    const updater = createInteractiveDesktopUpdateUpdater();

    const check = updater.check();
    await vi.advanceTimersByTimeAsync(300);
    void updater.check();
    await vi.advanceTimersByTimeAsync(300);
    await check;
    const afterChecking = updater.snapshot.status.state;

    const download = updater.download();
    await vi.advanceTimersByTimeAsync(120);
    void updater.check();
    const afterDownloading = updater.snapshot.status.state;
    await vi.advanceTimersByTimeAsync(720);
    await download;

    const retry = updater.download();
    await vi.advanceTimersByTimeAsync(2040);
    void updater.check();
    const afterVerifying = updater.snapshot.status.state;
    await vi.advanceTimersByTimeAsync(650);
    await retry;
    void updater.check();
    const afterReady = updater.snapshot.status.state;

    expect({
      afterChecking,
      afterDownloading,
      afterVerifying,
      afterReady,
    }).toStrictEqual({
      afterChecking: "available",
      afterDownloading: "downloading",
      afterVerifying: "verifying",
      afterReady: "ready",
    });
    updater.dispose();
  });

  test("the interactive updater ignores a second download while one is active", async () => {
    vi.useFakeTimers();
    const updater = createInteractiveDesktopUpdateUpdater();
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(600);
    await check;

    const download = updater.download();
    await vi.advanceTimersByTimeAsync(120);
    const duplicate = updater.download();
    const afterDuplicate = updater.snapshot.status;
    await vi.advanceTimersByTimeAsync(120);
    const afterNextTick = updater.snapshot.status;
    await updater.cancelDownload();
    await Promise.all([download, duplicate]);

    expect({
      afterDuplicate:
        afterDuplicate.state === "downloading"
          ? afterDuplicate.progress.percent
          : undefined,
      afterNextTick:
        afterNextTick.state === "downloading"
          ? afterNextTick.progress.percent
          : undefined,
    }).toStrictEqual({ afterDuplicate: 6, afterNextTick: 12 });
    updater.dispose();
  });

  test("cancelDownload leaves idle and available states unchanged", async () => {
    vi.useFakeTimers();
    const updater = createInteractiveDesktopUpdateUpdater();

    await updater.cancelDownload();
    const afterIdleCancel = updater.snapshot.status.state;
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(600);
    await check;
    await updater.cancelDownload();
    const afterAvailableCancel = updater.snapshot.status.state;

    expect({
      afterIdleCancel,
      afterAvailableCancel,
    }).toStrictEqual({
      afterIdleCancel: "idle",
      afterAvailableCancel: "available",
    });
    updater.dispose();
  });

  test("setPreferences updates mode without a check and rechecks after a channel change", async () => {
    vi.useFakeTimers();
    const updater = createInteractiveDesktopUpdateUpdater();
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(600);
    await check;

    void updater.setPreferences({ mode: "automatic" });
    const afterMode = {
      status: updater.snapshot.status.state,
      mode: updater.snapshot.preferences.mode,
    };

    const changingChannel = updater.setPreferences({ channel: "stable" });
    const duringChannelChange = updater.snapshot.status.state;
    await vi.advanceTimersByTimeAsync(600);
    await changingChannel;
    const afterChannelChange = {
      status: updater.snapshot.status.state,
      channel: updater.snapshot.preferences.channel,
    };

    const download = updater.download();
    await vi.advanceTimersByTimeAsync(120);
    void updater.setPreferences({ channel: "beta" });
    const duringDownload = {
      status: updater.snapshot.status.state,
      channel: updater.snapshot.preferences.channel,
    };
    await updater.cancelDownload();
    await download;

    expect({
      afterMode,
      duringChannelChange,
      afterChannelChange,
      duringDownload,
    }).toStrictEqual({
      afterMode: { status: "available", mode: "automatic" },
      duringChannelChange: "checking",
      afterChannelChange: { status: "available", channel: "stable" },
      duringDownload: { status: "downloading", channel: "beta" },
    });
    updater.dispose();
  });

  test("a cancel from a state listener stops a just-started download", async () => {
    vi.useFakeTimers();
    const updater = createInteractiveDesktopUpdateUpdater();
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(600);
    await check;

    let canceling = false;
    updater.subscribe(() => {
      if (!canceling && updater.snapshot.status.state === "downloading") {
        canceling = true;
        void updater.cancelDownload();
      }
    });
    const download = updater.download();
    await download;

    expect({
      state: updater.snapshot.status.state,
      timers: vi.getTimerCount(),
    }).toStrictEqual({ state: "available", timers: 0 });
    updater.dispose();
  });

  test("dispose aborts work and removes state listeners", async () => {
    vi.useFakeTimers();
    const updater = createInteractiveDesktopUpdateUpdater();
    let notifications = 0;
    updater.subscribe(() => {
      notifications += 1;
    });
    const check = updater.check();
    updater.dispose();
    await check;
    await vi.advanceTimersByTimeAsync(1000);
    void updater.setPreferences({ mode: "automatic" });
    await vi.advanceTimersByTimeAsync(0);

    expect({
      state: updater.snapshot.status.state,
      mode: updater.snapshot.preferences.mode,
      notifications,
      timers: vi.getTimerCount(),
    }).toStrictEqual({
      state: "checking",
      mode: "automatic",
      notifications: 1,
      timers: 0,
    });
  });

  test("dispose during a download stops further progress", async () => {
    vi.useFakeTimers();
    const updater = createInteractiveDesktopUpdateUpdater();
    const check = updater.check();
    await vi.advanceTimersByTimeAsync(600);
    await check;
    const download = updater.download();
    await vi.advanceTimersByTimeAsync(120);
    const before = updater.snapshot.status;
    updater.dispose();
    await download;
    await vi.advanceTimersByTimeAsync(2000);
    const after = updater.snapshot.status;

    expect({
      beforeState: before.state,
      beforePercent:
        before.state === "downloading" ? before.progress.percent : undefined,
      afterState: after.state,
      afterPercent:
        after.state === "downloading" ? after.progress.percent : undefined,
      timers: vi.getTimerCount(),
    }).toStrictEqual({
      beforeState: "downloading",
      beforePercent: 6,
      afterState: "downloading",
      afterPercent: 6,
      timers: 0,
    });
  });
});
