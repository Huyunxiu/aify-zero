import type { App, WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";

import {
  installWindowGuards,
  installWindowPoliciesForApp,
} from "../src/window-guards";

type Listener = (...args: unknown[]) => void;
type OpenHandler = (details: { readonly url: string }) => {
  readonly action: string;
};
type NavigateHandler = (
  event: { preventDefault: () => void },
  target: string
) => void;
type GuardedWebContents = Pick<
  WebContents,
  "on" | "send" | "setWindowOpenHandler"
>;

function createWebContents() {
  const handlers = new Map<string, Listener>();
  let openHandler: OpenHandler | undefined;
  const on = vi.fn<(event: string, handler: Listener) => void>(
    (event, handler) => {
      handlers.set(event, handler);
    }
  );
  const send = vi.fn<(channel: string, ...args: unknown[]) => void>();
  const setWindowOpenHandler = vi.fn<(handler: OpenHandler) => void>(
    (handler) => {
      openHandler = handler;
    }
  );
  const webContents = {
    on,
    send,
    setWindowOpenHandler,
  } as unknown as GuardedWebContents;
  const handlerFor = (event: string): Listener => {
    const handler = handlers.get(event);
    if (!handler) {
      throw new Error(`missing ${event} handler`);
    }
    return handler;
  };

  return {
    webContents,
    on,
    send,
    setWindowOpenHandler,
    openHandler: (): OpenHandler => {
      if (!openHandler) {
        throw new Error("missing window open handler");
      }
      return openHandler;
    },
    navigateHandler: (): NavigateHandler =>
      handlerFor("will-navigate") as NavigateHandler,
    emit: (event: string, ...args: unknown[]) => {
      handlerFor(event)(...args);
    },
  };
}

function createApp() {
  const listeners = new Map<string, Listener>();
  const on = vi.fn<(event: string, listener: Listener) => void>(
    (event, listener) => {
      listeners.set(event, listener);
    }
  );
  const app = { on } as unknown as Pick<App, "on">;

  return {
    app,
    createWindow: (webContents: GuardedWebContents) => {
      const listener = listeners.get("browser-window-created");
      if (!listener) {
        throw new Error("missing browser-window-created listener");
      }
      listener({}, { webContents });
    },
  };
}

describe("desktop window guards", () => {
  it("denies child window creation even for trusted document targets", () => {
    const { openHandler, webContents } = createWebContents();
    const openExternal = vi.fn<(url: string) => void>();
    installWindowGuards(webContents, {
      isTrustedDocument: (url) => url?.startsWith("aify-app://app/") === true,
      openExternal,
    });

    expect(
      openHandler()({ url: "aify-app://app/#/artifacts/session/artifact" })
    ).toStrictEqual({
      action: "deny",
    });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("opens an untrusted http link in the system browser and denies the window", () => {
    const { openHandler, webContents } = createWebContents();
    const openExternal = vi.fn<(url: string) => void>();
    installWindowGuards(webContents, {
      isTrustedDocument: () => false,
      openExternal,
    });

    expect(openHandler()({ url: "https://example.com/page" })).toStrictEqual({
      action: "deny",
    });
    expect(openExternal).toHaveBeenCalledWith("https://example.com/page");
  });

  it("blocks untrusted navigation and lets trusted navigation pass", () => {
    const { navigateHandler, webContents } = createWebContents();
    const onBlockedNavigation = vi.fn<(target: string) => void>();
    const openExternal = vi.fn<(url: string) => void>();
    installWindowGuards(webContents, {
      isTrustedDocument: (url) => url === "aify-app://app/",
      onBlockedNavigation,
      openExternal,
    });
    const navigate = navigateHandler();

    const blocked = vi.fn<() => void>();
    navigate({ preventDefault: blocked }, "https://example.com/leave");
    expect(blocked).toHaveBeenCalledOnce();
    expect(onBlockedNavigation).toHaveBeenCalledWith(
      "https://example.com/leave"
    );
    expect(openExternal).toHaveBeenCalledWith("https://example.com/leave");

    const trusted = vi.fn<() => void>();
    navigate({ preventDefault: trusted }, "aify-app://app/");
    expect(trusted).not.toHaveBeenCalled();
  });

  it("installs guards and status sync on every created app window", () => {
    const { app, createWindow } = createApp();
    const first = createWebContents();
    const second = createWebContents();
    const status = { state: "ready" };
    installWindowPoliciesForApp(app, {
      isTrustedDocument: (url) => url?.startsWith("aify-app://app/") === true,
      openExternal: vi.fn<(url: string) => void>(),
      statusChannel: "server-status",
      currentServerStatus: () => status,
    });

    createWindow(first.webContents);
    createWindow(second.webContents);
    expect(first.setWindowOpenHandler).toHaveBeenCalledOnce();
    expect(second.setWindowOpenHandler).toHaveBeenCalledOnce();
    expect(first.on.mock.calls.map(([event]) => event)).toStrictEqual([
      "will-navigate",
      "will-frame-navigate",
      "did-finish-load",
      "did-fail-load",
    ]);

    first.emit("did-finish-load");
    second.emit("did-finish-load");
    expect(first.send).toHaveBeenCalledWith("server-status", status);
    expect(second.send).toHaveBeenCalledWith("server-status", status);
  });

  it("reports main-frame load failures only", () => {
    const { app, createWindow } = createApp();
    const first = createWebContents();
    const onLoadFailure =
      vi.fn<
        (failure: { code: number; description: string; target: string }) => void
      >();
    installWindowPoliciesForApp(app, {
      isTrustedDocument: (url) => url?.startsWith("aify-app://app/") === true,
      openExternal: vi.fn<(url: string) => void>(),
      statusChannel: "server-status",
      currentServerStatus: () => ({ state: "ready" }),
      onLoadFailure,
    });
    createWindow(first.webContents);
    first.emit(
      "did-fail-load",
      {},
      -6,
      "ERR_CONNECTION_REFUSED",
      "http://127.0.0.1/",
      true
    );
    expect(onLoadFailure).toHaveBeenCalledExactlyOnceWith({
      code: -6,
      description: "ERR_CONNECTION_REFUSED",
      target: "http://127.0.0.1/",
    });
    first.emit("did-fail-load", {}, -3, "ABORTED", "http://127.0.0.1/", false);
    expect(onLoadFailure).toHaveBeenCalledOnce();
  });

  it("allows sandbox and local schemes in subframes and blocks external navigation", () => {
    const wc = createWebContents();
    const onBlockedNavigation = vi.fn<(url: string) => void>();
    installWindowGuards(wc.webContents, {
      isTrustedDocument: (url) => url?.startsWith("aify-app://app/") === true,
      openExternal: vi.fn<(url: string) => void>(),
      onBlockedNavigation,
    });

    const preventAllowed = vi.fn<() => void>();
    wc.emit("will-frame-navigate", {
      isMainFrame: false,
      url: "aify-sandbox://abc123/proxy.html",
      preventDefault: preventAllowed,
    });
    wc.emit("will-frame-navigate", {
      isMainFrame: false,
      url: "about:srcdoc",
      preventDefault: preventAllowed,
    });
    expect(preventAllowed).not.toHaveBeenCalled();

    const preventBlocked = vi.fn<() => void>();
    wc.emit("will-frame-navigate", {
      isMainFrame: false,
      url: "https://evil.example/phish",
      preventDefault: preventBlocked,
    });
    expect(preventBlocked).toHaveBeenCalledOnce();
    expect(onBlockedNavigation).toHaveBeenCalledWith(
      "https://evil.example/phish"
    );
  });
});
