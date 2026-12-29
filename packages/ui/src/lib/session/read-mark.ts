import type { SessionClientStatus } from "./session-client";

/** The answer to "can a person see this page", and the changes to that answer. */
export type VisibilityPort = {
  isVisible: () => boolean;
  onChange: (listener: () => void) => () => void;
};

export type ReadMarkSyncInput = {
  covered: boolean;
  hydrated: boolean;
  /** Whether the current status came from an ended Run. */
  runEnded: boolean;
  sessionId: string | undefined;
  status: SessionClientStatus;
};

export type ReadMarkSyncDeps = {
  markRead: (input: { sessionId: string }) => Promise<unknown>;
  refresh: () => Promise<unknown>;
  visibility: VisibilityPort;
};

export type ReadMarkSync = {
  settle: (input: ReadMarkSyncInput) => void;
  dispose: () => void;
};

/**
 * Marks a session read when the page can see it, and refreshes the sidebar when
 * the Run settles.
 *
 * ADR-0020: a page that exists is not a page that a person sees. A hidden page
 * or a Covered session stays unread, so its notice still fires; the page does
 * the same work when it comes back to the front. A client error alone is not a
 * settled Run: hydration and send failures must not expire a pending Outbox Item.
 */
export function createReadMarkSync({
  markRead,
  refresh,
  visibility,
}: ReadMarkSyncDeps): ReadMarkSync {
  let lastInput: ReadMarkSyncInput | undefined;
  let unlisten: (() => void) | undefined;

  const run = async (input: ReadMarkSyncInput): Promise<void> => {
    if (
      input.sessionId === undefined ||
      !input.hydrated ||
      (input.status !== "ready" &&
        !(input.status === "error" && input.runEnded))
    ) {
      return;
    }

    const { sessionId } = input;

    if (!input.covered && visibility.isVisible()) {
      try {
        await markRead({ sessionId });
      } catch {
        // Marking read is bookkeeping, not the page's work: a broken link leaves
        // the tick, and the transcript still shows.
      }
    }

    try {
      // The sidebar shows the last activity and the unread tick. Both change when
      // a Run settles, whether or not this page is the one looking.
      await refresh();
    } catch {
      // A failed refresh leaves the old sidebar; the next settle asks again.
    }
  };

  const settle = (input: ReadMarkSyncInput): void => {
    lastInput = input;

    if (unlisten === undefined) {
      unlisten = visibility.onChange(() => {
        if (lastInput !== undefined) {
          void run(lastInput);
        }
      });
    }

    void run(input);
  };

  const dispose = (): void => {
    unlisten?.();
    unlisten = undefined;
  };

  return { dispose, settle };
}

/**
 * The production visibility adapter.
 *
 * The page itself is the only thing that knows whether a person can see it; the
 * desktop main process does not (ADR-0020).
 */
export const documentVisibility: VisibilityPort = {
  isVisible: () => document.visibilityState === "visible",
  onChange: (listener) => {
    document.addEventListener("visibilitychange", listener);

    return () => {
      document.removeEventListener("visibilitychange", listener);
    };
  },
};
