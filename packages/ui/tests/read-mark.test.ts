import { describe, expect, test, vi } from "vitest";

import { createReadMarkSync } from "../src/lib/session/read-mark";
import type {
  ReadMarkSyncInput,
  VisibilityPort,
} from "../src/lib/session/read-mark";

type FakeVisibility = VisibilityPort & {
  listenerCount: () => number;
  setVisible: (visible: boolean) => void;
};

const createVisibility = (): FakeVisibility => {
  let visible = true;
  const listeners = new Set<() => void>();

  return {
    isVisible: () => visible,
    listenerCount: () => listeners.size,
    onChange: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    setVisible: (next) => {
      visible = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
};

const ready: ReadMarkSyncInput = {
  covered: false,
  hydrated: true,
  runEnded: false,
  sessionId: "session-1",
  status: "ready",
};

const setup = () => {
  const visibility = createVisibility();
  const markRead = vi.fn<(input: { sessionId: string }) => Promise<unknown>>(
    async () => {}
  );
  const refresh = vi.fn<() => Promise<unknown>>(async () => {});
  const sync = createReadMarkSync({ markRead, refresh, visibility });

  return { markRead, refresh, sync, visibility };
};

describe("read mark", () => {
  test("marks the session read and refreshes the sidebar when the page can see it", async () => {
    const { markRead, refresh, sync } = setup();

    sync.settle(ready);

    expect(markRead).toHaveBeenCalledWith({ sessionId: "session-1" });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(markRead.mock.invocationCallOrder[0]!).toBeLessThan(
      refresh.mock.invocationCallOrder[0]!
    );
  });

  test("a hidden page does not mark the session read, but still refreshes", async () => {
    const { markRead, refresh, sync, visibility } = setup();
    visibility.setVisible(false);

    sync.settle(ready);

    expect(markRead).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  test("a covered session is not read, but still refreshes", async () => {
    const { markRead, refresh, sync } = setup();

    sync.settle({ ...ready, covered: true });

    expect(markRead).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  test("waits for hydration", () => {
    const { markRead, refresh, sync } = setup();

    sync.settle({ ...ready, hydrated: false });

    expect(markRead).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  test("waits for a session id", () => {
    const { markRead, refresh, sync } = setup();

    sync.settle({ ...ready, sessionId: undefined });

    expect(markRead).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  test("marks a failed Run read when the page can see it so no delayed notice fires", async () => {
    const { markRead, refresh, sync } = setup();

    sync.settle({ ...ready, runEnded: true, status: "error" });

    expect(markRead).toHaveBeenCalledWith({ sessionId: "session-1" });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  });

  test("does not mark a client error read when no Run ended", () => {
    const { markRead, refresh, sync } = setup();

    sync.settle({ ...ready, status: "error" });

    expect(markRead).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  test("waits for the run to settle", () => {
    const { markRead, refresh, sync } = setup();

    sync.settle({ ...ready, status: "streaming" });

    expect(markRead).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  test("catches up when the page comes back to the front", async () => {
    const { markRead, refresh, sync, visibility } = setup();
    visibility.setVisible(false);

    sync.settle(ready);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(markRead).not.toHaveBeenCalled();

    visibility.setVisible(true);
    await vi.waitFor(() =>
      expect(markRead).toHaveBeenCalledWith({ sessionId: "session-1" })
    );
  });

  test("does nothing on a visibility change before any settle", () => {
    const { markRead, refresh, visibility } = setup();

    visibility.setVisible(false);
    visibility.setVisible(true);

    expect(markRead).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  test("subscribes once and stops at dispose", async () => {
    const { markRead, refresh, sync, visibility } = setup();

    sync.settle(ready);
    sync.settle(ready);
    expect(visibility.listenerCount()).toBe(1);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));

    sync.dispose();
    expect(visibility.listenerCount()).toBe(0);

    visibility.setVisible(false);
    visibility.setVisible(true);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(markRead).toHaveBeenCalledTimes(2);
  });

  test("a failed read mark still refreshes the sidebar", async () => {
    const { markRead, refresh, sync } = setup();
    markRead.mockRejectedValueOnce(new Error("broken link"));

    sync.settle(ready);

    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(markRead).toHaveBeenCalledOnce();
  });
});
