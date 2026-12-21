import type {
  DesktopUpdateSnapshot,
  UpdatePreferencesPatch,
} from "@workspace/shared/desktop-update";
import { useEffect, useState } from "react";

const UNITS = ["B", "KB", "MB", "GB"] as const;

/** Format a byte count with Latin units in every locale. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }

  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  const unit = UNITS[unitIndex] ?? "B";
  const formatted =
    unitIndex === 0 || value >= 10
      ? String(Math.round(value))
      : value.toFixed(1);
  return `${formatted} ${unit}`;
}

/** Format a transfer speed with Latin units in every locale. */
export function formatDownloadSpeed(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

export type UseDesktopUpdateResult = {
  readonly snapshot: DesktopUpdateSnapshot;
  check(): Promise<void>;
  download(): Promise<void>;
  cancelDownload(): Promise<void>;
  install(): Promise<void>;
  setPreferences(patch: UpdatePreferencesPatch): Promise<void>;
};

/**
 * Subscribe to the desktop auto-updater bridge.
 * Returns `null` when running in a browser without `window.aifyDesktop.updates`.
 */
export function useDesktopUpdate(): UseDesktopUpdateResult | null {
  const bridge =
    typeof window === "undefined" ? undefined : window.aifyDesktop?.updates;
  const [snapshot, setSnapshot] = useState<DesktopUpdateSnapshot | null>(null);

  useEffect(() => {
    if (bridge === undefined) {
      setSnapshot(null);
      return;
    }

    let active = true;
    const listenerId = bridge.onState((next) => {
      if (active) {
        setSnapshot(next);
      }
    });

    void bridge
      .getState()
      .then((initial) => {
        if (active) {
          setSnapshot(initial);
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
      bridge.offState(listenerId);
    };
  }, [bridge]);

  if (bridge === undefined || snapshot === null) {
    return null;
  }

  return {
    snapshot,
    check: async () => {
      const next = await bridge.check();
      setSnapshot(next);
    },
    download: async () => {
      const next = await bridge.download();
      setSnapshot(next);
    },
    cancelDownload: async () => {
      const next = await bridge.cancelDownload();
      setSnapshot(next);
    },
    install: async () => {
      await bridge.install();
    },
    setPreferences: async (patch) => {
      const next = await bridge.setPreferences(patch);
      setSnapshot(next);
    },
  };
}
