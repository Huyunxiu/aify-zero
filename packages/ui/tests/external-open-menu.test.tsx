// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  ExternalAppDiscoveryResult,
  ExternalOpenQuery,
  OpenPathWithAppInput,
} from "@workspace/shared/desktop-open";
import { changeLanguage } from "i18next";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  ExternalOpenContextMenu,
  ExternalOpenSplitButton,
} from "../src/blocks/preview/external-open-menu";
import { toast } from "../src/components/toast";
import "../src/i18n";
import { mount } from "./support/desktop-update-dom";
import { installStorage, memoryStorage } from "./support/memory-storage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

interface MockBridgeOptions {
  readonly platform?: string;
  readonly serverOrigin?: string;
  readonly listOpenApps?: (
    query: ExternalOpenQuery
  ) => Promise<ExternalAppDiscoveryResult>;
  readonly openPathWithApp?: (input: OpenPathWithAppInput) => Promise<void>;
  readonly showItemInFolder?: (targetPath: string) => Promise<void>;
}

const DEFAULT_TS_DISCOVERY: ExternalAppDiscoveryResult = {
  apps: [
    {
      id: "com.todesktop.cursor",
      name: "Cursor",
      iconDataUrl: "data:image/png;base64,AAA",
      isDefault: true,
      category: "primary",
    },
    {
      id: "com.microsoft.VSCode",
      name: "Visual Studio Code",
      isDefault: false,
      category: "primary",
    },
    {
      id: "com.barebones.bbedit",
      name: "BBEdit",
      isDefault: false,
      category: "other",
    },
  ],
  canOpenDefault: true,
  executableRestricted: false,
  preferenceKey: "ext:.ts",
};

function installMockDesktop(options: MockBridgeOptions = {}) {
  const listOpenApps = vi.fn<
    (query: ExternalOpenQuery) => Promise<ExternalAppDiscoveryResult>
  >(options.listOpenApps ?? (() => Promise.resolve(DEFAULT_TS_DISCOVERY)));
  const openPathWithApp = vi.fn<(input: OpenPathWithAppInput) => Promise<void>>(
    options.openPathWithApp ?? (() => Promise.resolve())
  );
  const showItemInFolder = vi.fn<(targetPath: string) => Promise<void>>(
    options.showItemInFolder ?? (() => Promise.resolve())
  );

  window.aifyDesktop = {
    platform: options.platform ?? "darwin",
    useServer: () => Promise.resolve(""),
    getServerStatus: () =>
      options.serverOrigin === undefined
        ? { state: "ready", origin: "http://127.0.0.1:18086" }
        : { state: "ready", origin: options.serverOrigin },
    onServerStatus: () => 1,
    offServerStatus: () => {},
    listOpenApps,
    openPathWithApp,
    showItemInFolder,
  };

  return { listOpenApps, openPathWithApp, showItemInFolder };
}

function renderWithQuery(node: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return mount(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
  );
}

function splitButtons(container: HTMLElement): {
  readonly primary: HTMLButtonElement | undefined;
  readonly trigger: HTMLButtonElement | undefined;
} {
  const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
  return {
    primary: buttons[0],
    trigger: buttons.find(
      (button) => button.getAttribute("aria-label") === "Choose app to open"
    ),
  };
}

const ORIGINAL_INNER_WIDTH = window.innerWidth;
const ORIGINAL_INNER_HEIGHT = window.innerHeight;

function activeMenuFocusSnapshot() {
  return {
    role: document.activeElement?.getAttribute("role") ?? null,
    text: (document.activeElement?.textContent ?? "").trim(),
  };
}

describe("ExternalOpenSplitButton & ExternalOpenContextMenu", () => {
  beforeEach(async () => {
    await changeLanguage("en-US");
    installStorage(memoryStorage());
  });

  afterEach(() => {
    delete window.aifyDesktop;
    vi.restoreAllMocks();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: ORIGINAL_INNER_WIDTH,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: ORIGINAL_INNER_HEIGHT,
    });
  });

  test("renders nothing outside Desktop and hides when attached to a remote server", async () => {
    const webView = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="index.ts"
        kind="file"
        resolvePath={() => Promise.resolve("/tmp/index.ts")}
      />
    );
    await settle();
    expect(webView.container.textContent).toBe("");
    await webView.unmount();

    installMockDesktop({ serverOrigin: "https://remote.example.com" });
    const remoteView = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="index.ts"
        kind="file"
        resolvePath={() => Promise.resolve("/tmp/index.ts")}
      />
    );
    await settle();
    expect(remoteView.container.textContent).toBe("");
    await remoteView.unmount();
  });

  test("opens with the default app on primary click and persists preferred app per extension", async () => {
    const { openPathWithApp } = installMockDesktop();
    const resolvePath = vi.fn<() => Promise<string>>(() =>
      Promise.resolve("/tmp/project/index.ts")
    );

    const view = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="index.ts"
        kind="file"
        resolvePath={resolvePath}
      />
    );
    await settle();

    const { primary: primaryButton, trigger: menuTrigger } = splitButtons(
      view.container
    );
    expect(primaryButton?.textContent).toContain("Cursor");

    await act(async () => {
      primaryButton?.click();
      await Promise.resolve();
    });
    expect(openPathWithApp).toHaveBeenCalledWith({
      targetPath: "/tmp/project/index.ts",
      appId: "com.todesktop.cursor",
    });

    await act(async () => {
      menuTrigger?.click();
      await Promise.resolve();
    });

    const vsCodeItem = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.includes("Visual Studio Code"));
    await act(async () => {
      vsCodeItem?.click();
      await Promise.resolve();
    });

    expect(resolvePath).toHaveBeenCalledTimes(2);
    expect(openPathWithApp).toHaveBeenLastCalledWith({
      targetPath: "/tmp/project/index.ts",
      appId: "com.microsoft.VSCode",
    });
    expect(primaryButton?.textContent).toContain("Visual Studio Code");

    await view.unmount();
  });

  test("falls back to Show in Finder for restricted binary executables and never invokes default open", async () => {
    const { openPathWithApp, showItemInFolder } = installMockDesktop({
      listOpenApps: () =>
        Promise.resolve({
          apps: [],
          canOpenDefault: false,
          executableRestricted: true,
          preferenceKey: "ext:.dmg",
        }),
    });

    const view = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="Installer.dmg"
        kind="file"
        resolvePath={() => Promise.resolve("/tmp/Installer.dmg")}
      />
    );
    await settle();

    const { primary: primaryButton } = splitButtons(view.container);
    expect(primaryButton?.textContent).toContain("Show in Finder");

    await act(async () => {
      primaryButton?.click();
      await Promise.resolve();
    });

    expect(openPathWithApp).not.toHaveBeenCalled();
    expect(showItemInFolder).toHaveBeenCalledWith("/tmp/Installer.dmg");

    await view.unmount();
  });

  test("shows an error toast when opening fails instead of silently copying to clipboard", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(() =>
      Promise.resolve()
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("");

    installMockDesktop({
      openPathWithApp: () => Promise.reject(new Error("App crashed on launch")),
    });

    const view = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="index.ts"
        kind="file"
        resolvePath={() => Promise.resolve("/tmp/project/index.ts")}
      />
    );
    await settle();

    const { primary: primaryButton } = splitButtons(view.container);
    await act(async () => {
      primaryButton?.click();
      await Promise.resolve();
    });

    expect(errorToast).toHaveBeenCalledWith("Could not open", {
      description: "App crashed on launch",
    });
    expect(writeText).not.toHaveBeenCalled();

    await view.unmount();
  });

  test("ExternalOpenContextMenu opens a directory with selected app or reveals it and closes", async () => {
    const { openPathWithApp, showItemInFolder } = installMockDesktop({
      listOpenApps: () =>
        Promise.resolve({
          apps: [
            {
              id: "com.apple.finder",
              name: "Finder",
              isDefault: true,
              category: "primary",
            },
            {
              id: "com.todesktop.cursor",
              name: "Cursor",
              isDefault: false,
              category: "primary",
            },
          ],
          canOpenDefault: true,
          executableRestricted: false,
          preferenceKey: "directory",
        }),
    });
    const onClose = vi.fn<() => void>();

    const view = await renderWithQuery(
      <ExternalOpenContextMenu
        filename="packages"
        kind="directory"
        onClose={onClose}
        resolvePath={() => Promise.resolve("/tmp/project/packages")}
      />
    );
    await settle();

    const buttons = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ];
    const cursorBtn = buttons.find((button) =>
      button.textContent?.includes("Cursor")
    );
    await act(async () => {
      cursorBtn?.click();
      await Promise.resolve();
    });

    expect(openPathWithApp).toHaveBeenCalledWith({
      targetPath: "/tmp/project/packages",
      appId: "com.todesktop.cursor",
    });
    expect(onClose).toHaveBeenCalledOnce();

    const revealBtn = buttons.find((button) =>
      button.textContent?.includes("Show in Finder")
    );
    await act(async () => {
      revealBtn?.click();
      await Promise.resolve();
    });
    expect(showItemInFolder).toHaveBeenCalledWith("/tmp/project/packages");

    await view.unmount();
  });

  test("keeps directory preferences isolated from file extension preferences and renders Other apps submenu", async () => {
    installMockDesktop({
      listOpenApps: (query) =>
        Promise.resolve(
          query.kind === "directory"
            ? {
                apps: [
                  {
                    id: "com.apple.finder",
                    name: "Finder",
                    isDefault: true,
                    category: "primary",
                  },
                  {
                    id: "dev.zed.Zed",
                    name: "Zed",
                    isDefault: false,
                    category: "primary",
                  },
                ],
                canOpenDefault: true,
                executableRestricted: false,
                preferenceKey: "directory",
              }
            : DEFAULT_TS_DISCOVERY
        ),
    });

    const dirView = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="workspace"
        kind="directory"
        resolvePath={() => Promise.resolve("/tmp/workspace")}
      />
    );
    await settle();

    const { trigger: dirTrigger } = splitButtons(dirView.container);
    await act(async () => {
      dirTrigger?.click();
      await Promise.resolve();
    });
    const zedItem = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.includes("Zed"));
    await act(async () => {
      zedItem?.click();
      await Promise.resolve();
    });
    expect(splitButtons(dirView.container).primary?.textContent).toContain(
      "Zed"
    );
    await dirView.unmount();

    const fileView = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="main.ts"
        kind="file"
        resolvePath={() => Promise.resolve("/tmp/workspace/main.ts")}
      />
    );
    await settle();
    expect(splitButtons(fileView.container).primary?.textContent).toContain(
      "Cursor"
    );

    const { trigger: fileTrigger } = splitButtons(fileView.container);
    await act(async () => {
      fileTrigger?.click();
      await Promise.resolve();
    });
    expect(document.body.textContent).toContain("Other apps");
    await fileView.unmount();
  });

  test("falls back cleanly to System default and Show in folder on non-macOS platforms", async () => {
    const { openPathWithApp, showItemInFolder } = installMockDesktop({
      platform: "win32",
      listOpenApps: () =>
        Promise.resolve({
          apps: [],
          canOpenDefault: true,
          executableRestricted: false,
          preferenceKey: "ext:.pdf",
        }),
    });

    const view = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="report.pdf"
        kind="file"
        resolvePath={() => Promise.resolve("C:\\work\\report.pdf")}
      />
    );
    await settle();

    const { primary: primaryButton, trigger } = splitButtons(view.container);
    expect(primaryButton?.textContent).toContain("Open");

    await act(async () => {
      primaryButton?.click();
      await Promise.resolve();
    });
    expect(openPathWithApp).toHaveBeenCalledWith({
      targetPath: "C:\\work\\report.pdf",
    });

    await act(async () => {
      trigger?.click();
      await Promise.resolve();
    });

    const menuItems = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
    expect(
      menuItems.some((item) => item.textContent?.includes("System default"))
    ).toBeTruthy();
    const revealItem = menuItems.find((item) =>
      item.textContent?.includes("Show in folder")
    );

    await act(async () => {
      revealItem?.click();
      await Promise.resolve();
    });
    expect(showItemInFolder).toHaveBeenCalledWith("C:\\work\\report.pdf");

    await view.unmount();
  });

  test("stays hidden until a local loopback server status arrives and reacts to status transitions", async () => {
    let statusListener:
      | ((status: { state: "starting" | "ready"; origin?: string }) => void)
      | undefined;
    const listOpenApps = vi.fn<
      (query: ExternalOpenQuery) => Promise<ExternalAppDiscoveryResult>
    >(() => Promise.resolve(DEFAULT_TS_DISCOVERY));

    window.aifyDesktop = {
      platform: "darwin",
      useServer: () => Promise.resolve(""),
      getServerStatus: () => undefined,
      onServerStatus: (listener) => {
        statusListener = listener;
        return 1;
      },
      offServerStatus: () => {},
      listOpenApps,
      openPathWithApp: () => Promise.resolve(),
      showItemInFolder: () => Promise.resolve(),
    };

    const view = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="index.ts"
        kind="file"
        resolvePath={() => Promise.resolve("/tmp/index.ts")}
      />
    );
    await settle();
    expect(view.container.textContent).toBe("");
    expect(listOpenApps).not.toHaveBeenCalled();

    act(() => {
      statusListener?.({ state: "ready", origin: "http://127.0.0.1:18086" });
    });
    await settle();
    expect(view.container.textContent).toContain("Cursor");

    await act(async () => {
      statusListener?.({
        state: "ready",
        origin: "https://remote.example.com",
      });
      await Promise.resolve();
    });
    expect(view.container.textContent).toBe("");

    await view.unmount();
  });

  test("restricted executable dropdown shows the blocked label without crashing the renderer", async () => {
    installMockDesktop({
      listOpenApps: () =>
        Promise.resolve({
          apps: [],
          canOpenDefault: false,
          executableRestricted: true,
          preferenceKey: "ext:.dmg",
        }),
    });

    const view = await renderWithQuery(
      <ExternalOpenSplitButton
        filename="Installer.dmg"
        kind="file"
        resolvePath={() => Promise.resolve("/tmp/Installer.dmg")}
      />
    );
    await settle();

    const { trigger } = splitButtons(view.container);
    await act(async () => {
      trigger?.click();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain(
      "Executables cannot run directly"
    );
    expect(document.body.textContent).toContain("Show in Finder");

    await view.unmount();
  });

  test("ExternalOpenContextMenu portals to the body, clamps inside the viewport, and focuses the first item", async () => {
    installMockDesktop();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1440,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 700,
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function measuredRect(this: HTMLElement): DOMRect {
        if (this.getAttribute("role") === "menu") {
          return {
            bottom: 500,
            height: 300,
            left: 0,
            right: 220,
            top: 200,
            width: 220,
            x: 0,
            y: 200,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          bottom: 0,
          height: 0,
          left: 0,
          right: 0,
          top: 0,
          width: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
    );

    const view = await renderWithQuery(
      <ExternalOpenContextMenu
        anchorRect={{
          bottom: 100,
          height: 0,
          left: 1328,
          right: 1328,
          top: 100,
          width: 0,
          x: 1328,
          y: 100,
        }}
        filename="index.ts"
        kind="file"
        onClose={() => {}}
        resolvePath={() => Promise.resolve("/tmp/index.ts")}
      />
    );
    await settle();

    const menu = document.body.querySelector<HTMLDivElement>('[role="menu"]');
    if (menu === null) {
      throw new Error("context menu did not portal to the body");
    }
    expect(menu.parentElement).toBe(document.body);
    expect(menu.dataset.fileTreeContextMenuRoot).toBe("true");
    expect(menu.style.left).toBe("1212px");
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
    expect(document.activeElement?.textContent).toContain("Cursor");

    await view.unmount();
  });

  test("ExternalOpenContextMenu re-clamps to the bottom edge after the async app list resolves", async () => {
    let resolveApps: ((value: ExternalAppDiscoveryResult) => void) | undefined;
    installMockDesktop({
      listOpenApps: () =>
        new Promise<ExternalAppDiscoveryResult>((resolve) => {
          resolveApps = resolve;
        }),
    });
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1440,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: 700,
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function measuredMenuRect(this: HTMLElement): DOMRect {
        if (this.getAttribute("role") === "menu") {
          const itemCount = this.querySelectorAll('[role="menuitem"]').length;
          const height = 20 + 32 * itemCount;
          return {
            bottom: height,
            height,
            left: 0,
            right: 220,
            top: 0,
            width: 220,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          bottom: 0,
          height: 0,
          left: 0,
          right: 0,
          top: 0,
          width: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
    );

    const view = await renderWithQuery(
      <ExternalOpenContextMenu
        anchorRect={{
          bottom: 650,
          height: 0,
          left: 600,
          right: 600,
          top: 650,
          width: 0,
          x: 600,
          y: 650,
        }}
        filename="index.ts"
        kind="file"
        onClose={() => {}}
        resolvePath={() => Promise.resolve("/tmp/index.ts")}
      />
    );
    await settle();

    const menu = document.body.querySelector<HTMLDivElement>('[role="menu"]');
    if (menu === null) {
      throw new Error("context menu did not portal to the body");
    }
    expect(menu.style.top).toBe("594px");

    await act(async () => {
      resolveApps?.({
        apps: [
          {
            id: "com.todesktop.cursor",
            name: "Cursor",
            isDefault: true,
            category: "primary",
          },
          {
            id: "com.microsoft.VSCode",
            name: "Visual Studio Code",
            isDefault: false,
            category: "primary",
          },
          {
            id: "dev.zed.Zed",
            name: "Zed",
            isDefault: false,
            category: "primary",
          },
          {
            id: "com.barebones.bbedit",
            name: "BBEdit",
            isDefault: false,
            category: "other",
          },
        ],
        canOpenDefault: true,
        executableRestricted: false,
        preferenceKey: "ext:.ts",
      });
      await Promise.resolve();
    });
    await settle();
    const resolvedTop = menu.style.top;

    const otherToggle = [
      ...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((button) => button.textContent?.includes("Other apps"));
    await act(async () => {
      otherToggle?.click();
      await Promise.resolve();
    });
    await settle();
    const expandedTop = menu.style.top;

    expect(["594px", "466px", "434px"]).toStrictEqual([
      "594px",
      resolvedTop,
      expandedTop,
    ]);
    expect(Number.parseFloat(expandedTop) + 212).toBeLessThanOrEqual(700 - 8);

    await view.unmount();
  });

  test("ExternalOpenContextMenu supports Escape and Arrow/Home/End keyboard navigation", async () => {
    installMockDesktop();
    const onClose = vi.fn<() => void>();

    const view = await renderWithQuery(
      <ExternalOpenContextMenu
        filename="index.ts"
        kind="file"
        onClose={onClose}
        resolvePath={() => Promise.resolve("/tmp/index.ts")}
      />
    );
    await settle();

    const menu = document.body.querySelector<HTMLDivElement>('[role="menu"]');
    if (menu === null) {
      throw new Error("context menu did not portal to the body");
    }
    const press = async (key: string): Promise<void> => {
      await act(async () => {
        menu.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true })
        );
        await Promise.resolve();
      });
    };
    const initial = {
      ...activeMenuFocusSnapshot(),
      insideMenu: menu.contains(document.activeElement),
    };

    await press("ArrowDown");
    const afterDown = activeMenuFocusSnapshot();
    await press("ArrowUp");
    const afterUp = activeMenuFocusSnapshot();
    await press("End");
    const afterEnd = activeMenuFocusSnapshot();
    await press("Home");
    const afterHome = activeMenuFocusSnapshot();
    menu.focus();
    await press("ArrowUp");
    const afterContainerUp = activeMenuFocusSnapshot();
    menu.focus();
    await press("ArrowDown");
    const afterContainerDown = activeMenuFocusSnapshot();
    await press("Escape");

    expect({
      afterContainerDown,
      afterContainerUp,
      afterDown,
      afterEnd,
      afterHome,
      afterUp,
      initial,
    }).toStrictEqual({
      afterContainerDown: { role: "menuitem", text: "Cursor" },
      afterContainerUp: { role: "menuitem", text: "Show in Finder" },
      afterDown: { role: "menuitem", text: "Visual Studio Code" },
      afterEnd: { role: "menuitem", text: "Show in Finder" },
      afterHome: { role: "menuitem", text: "Cursor" },
      afterUp: { role: "menuitem", text: "Cursor" },
      initial: { insideMenu: true, role: "menuitem", text: "Cursor" },
    });
    expect(onClose).toHaveBeenCalledOnce();

    await view.unmount();
  });
});
