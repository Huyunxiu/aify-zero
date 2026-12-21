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
