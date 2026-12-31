// @vitest-environment happy-dom

import type {
  DesktopUpdateSnapshot,
  UpdatePreferencesPatch,
} from "@workspace/shared/desktop-update";
import { changeLanguage } from "i18next";
import { afterEach, describe, expect, test, vi } from "vitest";

import { UpdateSettings } from "../src/blocks/settings/update-settings";
import {
  NavBottomContent,
  SidebarUpdateItem,
} from "../src/blocks/sidebar/nav-bottom";
import type { SidebarSection } from "../src/blocks/sidebar/nav-bottom";
import { SidebarProvider } from "../src/components/sidebar";
import type { UseDesktopUpdateResult } from "../src/hooks/use-desktop-update";
import "../src/i18n";
import { findButton, flushAct, mount } from "./support/desktop-update-dom";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const makeSnapshot = (
  status: DesktopUpdateSnapshot["status"]
): DesktopUpdateSnapshot => ({
  currentVersion: "0.0.1-beta.1",
  supported: true,
  preferences: { mode: "manual", channel: "beta" },
  status,
});

const makeUpdater = (snapshot: DesktopUpdateSnapshot) => {
  const updater = {
    snapshot,
    check: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    download: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    cancelDownload: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    install: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    setPreferences: vi.fn<(patch: UpdatePreferencesPatch) => Promise<void>>(
      () => Promise.resolve()
    ),
  } satisfies UseDesktopUpdateResult;
  return updater;
};

describe("update views with an explicit updater", () => {
  afterEach(async () => {
    delete window.aifyDesktop;
    await changeLanguage("en-US");
  });

  test("UpdateSettings renders a downloading snapshot without a desktop bridge", async () => {
    expect(window.aifyDesktop).toBeUndefined();
    const updater = makeUpdater(
      makeSnapshot({
        state: "downloading",
        version: "0.0.2-beta.1",
        progress: {
          downloadedBytes: 128 * 1024,
          totalBytes: 1024 * 1024,
          percent: 42,
          bytesPerSecond: 6.2 * 1024 * 1024,
        },
      })
    );

    const view = await mount(<UpdateSettings updater={updater} />);
    expect(view.container.textContent).toContain("42%");
    expect(view.container.textContent).toContain("6.2 MB/s");

    await flushAct(() => {
      findButton(view.container, "Cancel")?.click();
    });
    expect(updater.cancelDownload).toHaveBeenCalledOnce();

    await view.unmount();
  });

  test("UpdateSettings hides for an explicit null updater", async () => {
    const view = await mount(<UpdateSettings updater={null} />);
    expect(view.container.innerHTML).toBe("");
    await view.unmount();
  });

  test("UpdateSettings retries a check error by checking again", async () => {
    const updater = makeUpdater(
      makeSnapshot({
        state: "error",
        message: "Failed to check updates: HTTP 503 Service Unavailable",
        canRetry: true,
      })
    );
    const view = await mount(<UpdateSettings updater={updater} />);

    await flushAct(() => {
      findButton(view.container, "Retry")?.click();
    });
    expect(updater.check).toHaveBeenCalledOnce();
    expect(updater.download).not.toHaveBeenCalled();

    await view.unmount();
  });

  test("SidebarUpdateItem uses an explicit updater and keeps its click actions", async () => {
    expect(window.aifyDesktop).toBeUndefined();
    const updater = makeUpdater(
      makeSnapshot({ state: "available", version: "0.0.2-beta.1" })
    );
    const onOpenSettings = vi.fn<() => void>();

    const view = await mount(
      <SidebarProvider>
        <SidebarUpdateItem onOpenSettings={onOpenSettings} updater={updater} />
      </SidebarProvider>
    );
    expect(view.container.textContent).toContain("Update to 0.0.2-beta.1");

    await flushAct(() => {
      view.container.querySelector("button")?.click();
    });
    expect(updater.download).toHaveBeenCalledOnce();
    expect(onOpenSettings).not.toHaveBeenCalled();

    await view.unmount();
  });

  test("SidebarUpdateItem sends a downloading click to settings", async () => {
    const updater = makeUpdater(
      makeSnapshot({
        state: "downloading",
        version: "0.0.2-beta.1",
        progress: {
          downloadedBytes: 512 * 1024,
          totalBytes: 1024 * 1024,
          percent: 50,
          bytesPerSecond: 1.5 * 1024 * 1024,
        },
      })
    );
    const onOpenSettings = vi.fn<() => void>();

    const view = await mount(
      <SidebarProvider>
        <SidebarUpdateItem onOpenSettings={onOpenSettings} updater={updater} />
      </SidebarProvider>
    );

    await flushAct(() => {
      view.container.querySelector("button")?.click();
    });
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(updater.download).not.toHaveBeenCalled();

    await view.unmount();
  });

  test("NavBottomContent keeps the Settings action below the update entry", async () => {
    const updater = makeUpdater(
      makeSnapshot({ state: "available", version: "0.0.2-beta.1" })
    );
    const onOpenSettings = vi.fn<() => void>();
    const onSectionChange = vi.fn<(section: SidebarSection) => void>();

    const view = await mount(
      <SidebarProvider>
        <NavBottomContent
          activeSection="bots"
          onOpenSettings={onOpenSettings}
          onSectionChange={onSectionChange}
          updater={updater}
        />
      </SidebarProvider>
    );
    const buttons = [...view.container.querySelectorAll("button")];

    expect(
      buttons.map(
        (button) =>
          button.getAttribute("aria-label") ?? button.textContent?.trim()
      )
    ).toStrictEqual([
      "Update to 0.0.2-beta.1",
      "Bots",
      "Projects",
      "Automations",
      "Settings",
    ]);

    const projects = buttons.find(
      (button) => button.getAttribute("aria-label") === "Projects"
    );
    const settings = buttons.find(
      (button) => button.getAttribute("aria-label") === "Settings"
    );

    await flushAct(() => {
      projects?.click();
    });
    expect(onSectionChange).toHaveBeenCalledWith("projects");

    await flushAct(() => {
      settings?.click();
    });
    expect(onOpenSettings).toHaveBeenCalledOnce();

    await view.unmount();
  });
});
