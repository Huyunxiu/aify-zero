import type { RouterHistory } from "@tanstack/react-router";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import * as React from "react";

function readStoredIndex(entryKey: string): number | undefined {
  if (typeof sessionStorage === "undefined") {
    return undefined;
  }
  try {
    const raw = sessionStorage.getItem(entryKey);
    return raw === null ? undefined : Number(raw);
  } catch {
    return undefined;
  }
}

function writeStoredIndex(entryKey: string, index: number): void {
  if (typeof sessionStorage === "undefined") {
    return;
  }
  try {
    sessionStorage.setItem(entryKey, String(index));
  } catch {
    // Storage can be unavailable in a sandboxed page; closing still works
    // while the layout stays mounted.
  }
}

function clearStoredIndex(entryKey: string): void {
  if (typeof sessionStorage === "undefined") {
    return;
  }
  try {
    sessionStorage.removeItem(entryKey);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}

/**
 * Close a route overlay back to the app entry that opened it.
 *
 * The opener index is kept in sessionStorage for the tab while the overlay is
 * mounted, so a reload of a deep section keeps the opener and closes to the app
 * instead of the previous section.
 */
export function useRouteOverlayClose(entryKey: string): {
  readonly close: () => void;
} {
  const navigate = useNavigate();
  const { history }: { history: RouterHistory } = useRouter();
  const index = useRouterState({
    select: (state) => state.location.state.__TSR_index,
  });
  const baseIndex = React.useRef<number | null>(null);
  if (baseIndex.current === null) {
    const stored = readStoredIndex(entryKey);
    baseIndex.current =
      stored !== undefined && Number.isFinite(stored) ? stored : index - 1;
  }
  const closed = React.useRef(false);

  React.useEffect(() => {
    if (!closed.current) {
      writeStoredIndex(entryKey, baseIndex.current ?? index);
    }
    return () => {
      clearStoredIndex(entryKey);
    };
  }, [entryKey, index]);

  const close = (): void => {
    closed.current = true;
    clearStoredIndex(entryKey);
    const steps = index - (baseIndex.current ?? index - 1);

    if (history.canGoBack() && steps > 0) {
      history.go(-steps);

      return;
    }

    // A visit that starts at a section has nothing behind it.
    void navigate({ replace: true, to: "/sessions" });
  };

  return { close };
}
