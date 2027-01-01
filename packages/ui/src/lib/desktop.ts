import type { ApiServerStatus } from "@workspace/shared/api-status";
import { isLoopbackOrigin } from "@workspace/shared/desktop-open";
import type {
  ExternalAppDiscoveryResult,
  ExternalOpenQuery,
  OpenPathWithAppInput,
} from "@workspace/shared/desktop-open";
import * as React from "react";

/**
 * Whether the UI renders inside the Electron desktop shell.
 *
 * The preload script injects `aifyDesktop` synchronously; browser sessions omit it.
 */
export const isDesktopShell =
  typeof window !== "undefined" && window.aifyDesktop !== undefined;

/** Check dynamically whether the Electron preload bridge is attached. */
export function hasDesktopBridge(): boolean {
  return typeof window !== "undefined" && window.aifyDesktop !== undefined;
}

/** Check whether the Desktop shell runs on macOS. */
export function isMacDesktopPlatform(): boolean {
  return (
    typeof window !== "undefined" && window.aifyDesktop?.platform === "darwin"
  );
}

function isLocalServerStatus(status: ApiServerStatus | undefined): boolean {
  if (status?.origin === undefined || status.origin.trim() === "") {
    return false;
  }
  return isLoopbackOrigin(status.origin);
}

function readCanOpenLocally(): boolean {
  if (typeof window === "undefined" || window.aifyDesktop === undefined) {
    return false;
  }
  return isLocalServerStatus(window.aifyDesktop.getServerStatus());
}

/**
 * React hook tracking whether local External Open is available (Desktop bridge
 * present and attached to a local loopback API server).
 */
export function useCanOpenLocally(): boolean {
  const [allowed, setAllowed] = React.useState<boolean>(() =>
    readCanOpenLocally()
  );

  React.useEffect(() => {
    const bridge =
      typeof window === "undefined" ? undefined : window.aifyDesktop;
    if (bridge === undefined) {
      setAllowed(false);
      return;
    }
    const id = bridge.onServerStatus((status) => {
      setAllowed(isLocalServerStatus(status));
    });
    // Re-read after subscribing so a status push between render and effect is not missed.
    setAllowed(isLocalServerStatus(bridge.getServerStatus()));
    return () => {
      bridge.offServerStatus(id);
    };
  }, []);

  return allowed;
}

/** Open an HTTP(S) URL in the system browser through the Desktop bridge. */
export async function openExternalUrl(url: string): Promise<boolean> {
  if (typeof window !== "undefined" && window.aifyDesktop?.openExternal) {
    await window.aifyDesktop.openExternal(url);
    return true;
  }
  return false;
}

/**
 * Open a local path in the OS file manager inside Desktop, or copy it to the
 * clipboard in Web environments.
 */
export async function openLocalPath(
  targetPath: string
): Promise<"opened" | "copied"> {
  if (typeof window !== "undefined" && window.aifyDesktop?.openPath) {
    try {
      const errorMessage = await window.aifyDesktop.openPath(targetPath);
      if (errorMessage === "") {
        return "opened";
      }
    } catch {
      // Fall back to copying the path when OS open fails.
    }
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(targetPath);
  }
  return "copied";
}

/** List installed OS apps that can open a given file or directory descriptor. */
export async function listExternalApps(
  query: ExternalOpenQuery
): Promise<ExternalAppDiscoveryResult> {
  const bridge = typeof window === "undefined" ? undefined : window.aifyDesktop;
  if (!bridge?.listOpenApps) {
    throw new Error("External app discovery is not available");
  }
  return await bridge.listOpenApps(query);
}

/** Open a local path with a registered OS app or the system default handler. */
export async function openPathWithApp(
  input: OpenPathWithAppInput
): Promise<void> {
  const bridge = typeof window === "undefined" ? undefined : window.aifyDesktop;
  if (!bridge?.openPathWithApp) {
    throw new Error("External app opening is not available");
  }
  await bridge.openPathWithApp(input);
}

/** Reveal a local file or directory in Finder or the OS file manager. */
export async function showItemInFolder(targetPath: string): Promise<void> {
  const bridge = typeof window === "undefined" ? undefined : window.aifyDesktop;
  if (!bridge?.showItemInFolder) {
    throw new Error("Reveal in folder is not available");
  }
  await bridge.showItemInFolder(targetPath);
}
