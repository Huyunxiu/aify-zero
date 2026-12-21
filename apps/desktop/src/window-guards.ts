import type { App, WebContents } from "electron";

type GuardedWebContents = Pick<
  WebContents,
  "on" | "send" | "setWindowOpenHandler"
>;

/** Callbacks that make one window follow the app's navigation policy. */
export type WindowGuardOptions = {
  readonly isTrustedDocument: (url: string | undefined) => boolean;
  readonly openExternal: (url: string) => void;
  readonly onBlockedNavigation?: (target: string) => void;
};

export type WindowPolicyOptions = WindowGuardOptions & {
  readonly statusChannel: string;
  readonly currentServerStatus: () => unknown;
  readonly onLoadFailure?: (failure: {
    readonly code: number;
    readonly description: string;
    readonly target: string;
  }) => void;
};

function isExternalHttpUrl(target: string): boolean {
  return target.startsWith("http:") || target.startsWith("https:");
}

/** Install the navigation and window-open policy on one window. */
export function installWindowGuards(
  webContents: GuardedWebContents,
  options: WindowGuardOptions
): void {
  webContents.setWindowOpenHandler(({ url: target }) => {
    if (!options.isTrustedDocument(target) && isExternalHttpUrl(target)) {
      options.openExternal(target);
    }
    return { action: "deny" };
  });

  webContents.on("will-navigate", (event, target) => {
    if (options.isTrustedDocument(target)) {
      return;
    }

    event.preventDefault();
    options.onBlockedNavigation?.(target);
    if (isExternalHttpUrl(target)) {
      options.openExternal(target);
    }
  });
}

/** Install the navigation, status, and load-failure policy on each window the app creates. */
export function installWindowPoliciesForApp(
  app: Pick<App, "on">,
  options: WindowPolicyOptions
): void {
  app.on("browser-window-created", (_event, window) => {
    const { webContents } = window;
    installWindowGuards(webContents, options);
    webContents.on("did-finish-load", () => {
      webContents.send(options.statusChannel, options.currentServerStatus());
    });
    webContents.on(
      "did-fail-load",
      (_loadEvent, code, description, target, isMainFrame) => {
        if (isMainFrame) {
          options.onLoadFailure?.({ code, description, target });
        }
      }
    );
  });
}
