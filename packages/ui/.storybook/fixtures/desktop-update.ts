import type {
  DesktopUpdateSnapshot,
  DesktopUpdateStatus,
  UpdatePreferencesPatch,
  UpdateProgress,
} from "@workspace/shared/desktop-update";

import type { UseDesktopUpdateResult } from "../../src/hooks/use-desktop-update";

const updateStoryCurrentVersion = "0.0.1-beta.1";
const updateStoryVersion = "0.0.2-beta.1";

const MEGABYTE = 1024 * 1024;
const TOTAL_BYTES = 48 * MEGABYTE;
const DOWNLOAD_SPEED = 6.2 * MEGABYTE;
const PUBLISHED_AT = "2026-12-21T22:41:00.000Z";
const RELEASE_NOTES =
  "Faster update checks and a clearer status message for every download.";

const progress = (
  percent: number,
  bytesPerSecond = DOWNLOAD_SPEED
): UpdateProgress => ({
  downloadedBytes: Math.round((TOTAL_BYTES * percent) / 100),
  totalBytes: TOTAL_BYTES,
  percent,
  bytesPerSecond,
});

const snapshot = (status: DesktopUpdateStatus): DesktopUpdateSnapshot => ({
  currentVersion: updateStoryCurrentVersion,
  supported: true,
  preferences: { mode: "manual", channel: "beta" },
  status,
});

export const updateStorySnapshots = {
  idle: snapshot({ state: "idle" }),
  checking: snapshot({ state: "checking" }),
  upToDate: snapshot({
    state: "up-to-date",
    checkedAt: "2026-12-21T22:40:00.000Z",
  }),
  available: snapshot({
    state: "available",
    version: updateStoryVersion,
    releaseNotes: RELEASE_NOTES,
    publishedAt: PUBLISHED_AT,
  }),
  downloading: snapshot({
    state: "downloading",
    version: updateStoryVersion,
    progress: progress(42),
  }),
  verifying: snapshot({ state: "verifying", version: updateStoryVersion }),
  ready: snapshot({
    state: "ready",
    version: updateStoryVersion,
    releaseNotes: RELEASE_NOTES,
  }),
  checkError: snapshot({
    state: "error",
    message: "Failed to check updates: HTTP 503 Service Unavailable",
    canRetry: true,
  }),
  downloadError: snapshot({
    state: "error",
    version: updateStoryVersion,
    message: "Failed to download update: HTTP 503 Service Unavailable",
    canRetry: true,
  }),
} satisfies Record<string, DesktopUpdateSnapshot>;

export const updateStoryWorstCaseSnapshot = {
  ...snapshot({
    state: "error",
    version: `0.0.2-beta.20261221.${"a".repeat(72)}`,
    message: `SHA-256 verification failed: expected ${"0".repeat(64)}, got ${"f".repeat(64)}. The update archive could not be verified. Check your network connection, then retry the download. If the problem continues, download the update again from the release page.`,
    canRetry: true,
  }),
  currentVersion: `0.0.1-beta.20261221.${"b".repeat(56)}`,
} satisfies DesktopUpdateSnapshot;

export const updateStorySidebarWorstCaseSnapshot = snapshot({
  state: "available",
  version: `0.0.2-beta.20261221.${"a".repeat(72)}`,
  releaseNotes: RELEASE_NOTES,
});

const resolvedUpdateAction = (): Promise<void> => Promise.resolve();

export function createStaticDesktopUpdateUpdater(
  storySnapshot: DesktopUpdateSnapshot
): UseDesktopUpdateResult {
  return {
    snapshot: storySnapshot,
    check: resolvedUpdateAction,
    download: resolvedUpdateAction,
    cancelDownload: resolvedUpdateAction,
    install: resolvedUpdateAction,
    setPreferences: resolvedUpdateAction,
  };
}

export type InteractiveDesktopUpdateUpdater = UseDesktopUpdateResult & {
  getSnapshot(): DesktopUpdateSnapshot;
  subscribe(listener: () => void): () => void;
  dispose(): void;
};

const CHECK_DELAY_MS = 600;
const TICK_MS = 120;
const VERIFY_DELAY_MS = 650;
const PROGRESS_STEP = 6;
const FAILURE_PERCENT = 42;

async function wait(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return false;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      new Promise<true>((resolve) => {
        timer = setTimeout(() => resolve(true), ms);
      }),
      new Promise<false>((resolve) => {
        onAbort = (): void => resolve(false);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

type ActiveDownloadStatus = Extract<
  DesktopUpdateStatus,
  { state: "downloading" | "verifying" }
>;

const isActiveDownload = (
  status: DesktopUpdateStatus
): status is ActiveDownloadStatus =>
  status.state === "downloading" || status.state === "verifying";

const isBusy = (status: DesktopUpdateStatus): boolean =>
  isActiveDownload(status) || status.state === "ready";

export function createInteractiveDesktopUpdateUpdater(): InteractiveDesktopUpdateUpdater {
  let state: DesktopUpdateSnapshot = {
    ...updateStorySnapshots.idle,
    preferences: { ...updateStorySnapshots.idle.preferences },
  };
  let failedOnce = false;
  let activeCheck: AbortController | null = null;
  let activeDownload: AbortController | null = null;
  const listeners = new Set<() => void>();

  const emit = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setSnapshot = (next: DesktopUpdateSnapshot): void => {
    state = next;
    emit();
  };

  const setStatus = (status: DesktopUpdateStatus): void => {
    setSnapshot({ ...state, status });
  };

  const nextVersion = (): string | undefined => {
    if (state.status.state === "available") {
      return state.status.version;
    }
    if (state.status.state === "error" && state.status.version !== undefined) {
      return state.status.version;
    }
    return undefined;
  };

  const check = async (): Promise<void> => {
    if (state.status.state === "checking" || isBusy(state.status)) {
      return;
    }

    activeCheck?.abort();
    const controller = new AbortController();
    activeCheck = controller;
    setStatus({ state: "checking" });

    if (!(await wait(CHECK_DELAY_MS, controller.signal))) {
      return;
    }

    if (activeCheck !== controller) {
      return;
    }
    activeCheck = null;
    setStatus({
      state: "available",
      version: updateStoryVersion,
      releaseNotes: RELEASE_NOTES,
      publishedAt: PUBLISHED_AT,
    });
  };

  const download = async (): Promise<void> => {
    const version = nextVersion();
    if (version === undefined) {
      return;
    }

    activeCheck?.abort();
    activeCheck = null;
    const controller = new AbortController();
    activeDownload = controller;
    let percent = 0;
    const downloading = (): void => {
      setStatus({
        state: "downloading",
        version,
        progress: progress(percent),
      });
    };
    downloading();

    while (percent < 100) {
      if (!(await wait(TICK_MS, controller.signal))) {
        return;
      }
      if (activeDownload !== controller) {
        return;
      }
      percent = Math.min(100, percent + PROGRESS_STEP);
      if (!failedOnce && percent >= FAILURE_PERCENT) {
        failedOnce = true;
        activeDownload = null;
        setStatus({
          state: "error",
          version,
          message:
            "Simulated download failure: the connection closed. Retry to continue.",
          canRetry: true,
        });
        return;
      }
      downloading();
    }

    setStatus({ state: "verifying", version });
    if (!(await wait(VERIFY_DELAY_MS, controller.signal))) {
      return;
    }
    if (activeDownload !== controller) {
      return;
    }
    activeDownload = null;
    setStatus({ state: "ready", version, releaseNotes: RELEASE_NOTES });
  };

  const cancelDownload = (): Promise<void> => {
    if (!isActiveDownload(state.status)) {
      return Promise.resolve();
    }

    const { version } = state.status;
    activeDownload?.abort();
    activeDownload = null;
    setStatus({
      state: "available",
      version,
      releaseNotes: RELEASE_NOTES,
      publishedAt: PUBLISHED_AT,
    });
    return Promise.resolve();
  };

  const setPreferences = async (
    patch: UpdatePreferencesPatch
  ): Promise<void> => {
    const previousChannel = state.preferences.channel;
    const preferences = {
      mode: patch.mode ?? state.preferences.mode,
      channel: patch.channel ?? state.preferences.channel,
    };
    setSnapshot({ ...state, preferences });

    if (preferences.channel !== previousChannel) {
      await check();
    }
  };

  return {
    get snapshot() {
      return state;
    },
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose: () => {
      activeCheck?.abort();
      activeDownload?.abort();
      activeCheck = null;
      activeDownload = null;
      listeners.clear();
    },
    check,
    download,
    cancelDownload,
    install: resolvedUpdateAction,
    setPreferences,
  };
}
