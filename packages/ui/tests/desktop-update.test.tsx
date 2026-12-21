// @vitest-environment happy-dom

import type {
  DesktopUpdateSnapshot,
  DesktopUpdatesBridge,
  UpdatePreferencesPatch,
} from "@workspace/shared/desktop-update";
import { changeLanguage } from "i18next";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";

import { SidebarUpdateItem } from "../src/blocks/nav-bottom";
import { UpdateSettings } from "../src/blocks/settings/update-settings";
import { SidebarProvider } from "../src/components/sidebar";
import {
  formatBytes,
  formatDownloadSpeed,
} from "../src/hooks/use-desktop-update";
import "../src/i18n";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const makeBridge = (initial: DesktopUpdateSnapshot) => {
  let current = initial;
  const listeners = new Map<
    number,
    (snapshot: DesktopUpdateSnapshot) => void
  >();
  let nextId = 0;

  const emit = (next: DesktopUpdateSnapshot) => {
    current = next;
    for (const listener of listeners.values()) {
      listener(next);
    }
  };

  const bridge = {
    getState: vi.fn<() => Promise<DesktopUpdateSnapshot>>(() =>
      Promise.resolve(current)
    ),
    onState: vi.fn<
      (listener: (snapshot: DesktopUpdateSnapshot) => void) => number
    >((listener) => {
      nextId += 1;
      listeners.set(nextId, listener);
      return nextId;
    }),
    offState: vi.fn<(id: number) => void>((id) => {
      listeners.delete(id);
    }),
    check: vi.fn<() => Promise<DesktopUpdateSnapshot>>(() =>
      Promise.resolve(current)
    ),
    download: vi.fn<() => Promise<DesktopUpdateSnapshot>>(() =>
      Promise.resolve(current)
    ),
    cancelDownload: vi.fn<() => Promise<DesktopUpdateSnapshot>>(() =>
      Promise.resolve(current)
    ),
    install: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    setPreferences: vi.fn<
      (patch: UpdatePreferencesPatch) => Promise<DesktopUpdateSnapshot>
    >((patch) => {
      emit({
        ...current,
        preferences: { ...current.preferences, ...patch },
      });
      return Promise.resolve(current);
    }),
  } satisfies DesktopUpdatesBridge;

  return { bridge, emit };
};

const installDesktopUpdates = (bridge: DesktopUpdatesBridge | undefined) => {
  if (bridge === undefined) {
    delete window.aifyDesktop;
    return;
  }
  window.aifyDesktop = {
    platform: "darwin",
    useServer: () => Promise.resolve(""),
    getServerStatus: () => undefined,
    onServerStatus: () => 1,
    offServerStatus: () => {},
    updates: bridge,
  };
};

const flushAct = (run: () => void): Promise<void> =>
  act(() => {
    run();
    return Promise.resolve();
  });

const mount = async (node: React.ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  await flushAct(() => {
    root.render(node);
  });

  return {
    container,
    unmount: async () => {
      await flushAct(() => {
        root.unmount();
      });
      container.remove();
    },
  };
};

const findButton = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes(text)
  );

describe("desktop update formatters", () => {
  afterEach(async () => {
    delete window.aifyDesktop;
    await changeLanguage("en-US");
  });

  test("keeps Latin units in every locale", () => {
    expect({
      zero: formatBytes(0),
      kb: formatBytes(1536),
      mbps: formatDownloadSpeed(2 * 1024 * 1024),
      kbps: formatDownloadSpeed(512 * 1024),
    }).toStrictEqual({
      zero: "0 B",
      kb: "1.5 KB",
      mbps: "2.0 MB/s",
      kbps: "512 KB/s",
    });
  });
});

describe(UpdateSettings, () => {
  afterEach(async () => {
    delete window.aifyDesktop;
    await changeLanguage("en-US");
  });

  test("renders nothing in a browser without the desktop update bridge", async () => {
    installDesktopUpdates(undefined);
    const view = await mount(<UpdateSettings />);
    expect(view.container.innerHTML).toBe("");
    await view.unmount();
  });

  test("renders version, download progress/speed, and cancel action", async () => {
    const base: DesktopUpdateSnapshot = {
      currentVersion: "0.0.1-beta.1",
      supported: true,
      preferences: { mode: "manual", channel: "beta" },
      status: { state: "idle" },
    };
    const { bridge, emit } = makeBridge(base);
    installDesktopUpdates(bridge);

    const view = await mount(<UpdateSettings />);
    expect(view.container.textContent).toContain("0.0.1-beta.1");

    await flushAct(() => {
      emit({
        ...base,
        status: {
          state: "downloading",
          version: "0.0.1-beta.2",
          progress: {
            downloadedBytes: 512 * 1024,
            totalBytes: 1024 * 1024,
            percent: 50,
            bytesPerSecond: 1.5 * 1024 * 1024,
          },
        },
      });
    });
    expect(view.container.textContent).toContain("50%");
    expect(view.container.textContent).toContain("1.5 MB/s");

    const cancelButton = findButton(view.container, "Cancel");
    await flushAct(() => {
      cancelButton?.click();
    });
    expect(bridge.cancelDownload).toHaveBeenCalledOnce();

    await view.unmount();
  });

  test("renders ready/restart and error/retry actions", async () => {
    const base: DesktopUpdateSnapshot = {
      currentVersion: "0.0.1-beta.1",
      supported: true,
      preferences: { mode: "manual", channel: "beta" },
      status: { state: "ready", version: "0.0.1-beta.2" },
    };
    const { bridge, emit } = makeBridge(base);
    installDesktopUpdates(bridge);

    const view = await mount(<UpdateSettings />);
    const restartButton = findButton(view.container, "Restart now");
    await flushAct(() => {
      restartButton?.click();
    });
    expect(bridge.install).toHaveBeenCalledOnce();

    await flushAct(() => {
      emit({
        ...base,
        status: {
          state: "error",
          version: "0.0.1-beta.2",
          message: "SHA-256 mismatch",
          canRetry: true,
        },
      });
    });
    expect(view.container.textContent).toContain("SHA-256 mismatch");
    const retryButton = findButton(view.container, "Retry");
    await flushAct(() => {
      retryButton?.click();
    });
    expect(bridge.download).toHaveBeenCalledOnce();

    await view.unmount();
  });

  test("persists Update Mode and Update Channel changes through the desktop bridge", async () => {
    const base: DesktopUpdateSnapshot = {
      currentVersion: "0.0.1-beta.1",
      supported: true,
      preferences: { mode: "automatic", channel: "beta" },
      status: { state: "idle" },
    };
    const { bridge } = makeBridge(base);
    installDesktopUpdates(bridge);

    const view = await mount(<UpdateSettings />);
    const triggers = [
      ...view.container.querySelectorAll<HTMLButtonElement>(
        'button[role="combobox"], button[aria-haspopup="listbox"], button[data-slot="select-trigger"]'
      ),
    ];
    expect(triggers).toHaveLength(2);

    await flushAct(() => {
      triggers[0]?.click();
    });
    const manualOption = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => option.textContent?.includes("Manual"));
    await flushAct(() => {
      manualOption?.click();
    });
    expect(bridge.setPreferences).toHaveBeenCalledWith({ mode: "manual" });

    await flushAct(() => {
      triggers[1]?.click();
    });
    const stableOption = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => option.textContent?.includes("Stable"));
    await flushAct(() => {
      stableOption?.click();
    });
    expect(bridge.setPreferences).toHaveBeenCalledWith({ channel: "stable" });

    await view.unmount();
  });
});

describe(SidebarUpdateItem, () => {
  afterEach(async () => {
    delete window.aifyDesktop;
    await changeLanguage("en-US");
  });

  test("stays hidden outside desktop and in idle states, and triggers download/install in active states", async () => {
    installDesktopUpdates(undefined);
    const browserView = await mount(
      <SidebarProvider>
        <SidebarUpdateItem onOpenSettings={() => {}} />
      </SidebarProvider>
    );
    expect(browserView.container.textContent).toBe("");
    await browserView.unmount();

    const base: DesktopUpdateSnapshot = {
      currentVersion: "0.0.1-beta.1",
      supported: true,
      preferences: { mode: "manual", channel: "beta" },
      status: { state: "up-to-date", checkedAt: "2026-12-21T00:00:00.000Z" },
    };
    const { bridge, emit } = makeBridge(base);
    installDesktopUpdates(bridge);

    const view = await mount(
      <SidebarProvider>
        <SidebarUpdateItem onOpenSettings={() => {}} />
      </SidebarProvider>
    );
    expect(view.container.textContent).toBe("");

    await flushAct(() => {
      emit({
        ...base,
        status: { state: "available", version: "0.0.1-beta.2" },
      });
    });
    await flushAct(() => {
      view.container.querySelector("button")?.click();
    });
    expect(bridge.download).toHaveBeenCalledOnce();

    await flushAct(() => {
      emit({
        ...base,
        status: { state: "ready", version: "0.0.1-beta.2" },
      });
    });
    await flushAct(() => {
      view.container.querySelector("button")?.click();
    });
    expect(bridge.install).toHaveBeenCalledOnce();

    await view.unmount();
  });
});
