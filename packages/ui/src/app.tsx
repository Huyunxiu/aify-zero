import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createHashHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LangProvider } from "@workspace/ui/blocks/lang-provider";
import { LayoutProvider } from "@workspace/ui/blocks/layout-provider";
import { ServerStatusBanner } from "@workspace/ui/blocks/server-status-banner";
import { SignInGate } from "@workspace/ui/blocks/sign-in-gate";
import { ThemeProvider } from "@workspace/ui/blocks/theme-provider";
import { Toaster } from "@workspace/ui/components/toast";
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";

import "@workspace/ui/styles/globals.css";
import { subscribeWorkspaceTrustNotices } from "./blocks/capabilities/plugins/workspace-trust-dialog";
import { subscribeBotsChanged } from "./lib/bots-changed";
import { isDesktopShell } from "./lib/desktop";
import { subscribeDeliverablesChanged } from "./lib/session/deliverables-changed";
import { queryClient } from "./lib/transport/orpc";
import { routeTree } from "./routeTree.gen";
import { useChannelStore } from "./stores/channel";

/**
 * The address bar follows the route, so history is the document's own.
 *
 * The desktop document comes from `aify-app://`, where the protocol handler
 * serves files by path. A hash keeps the business path out of that lookup.
 */
const history = isDesktopShell ? createHashHistory() : createBrowserHistory();

const isSessionRoute = (pathname: string): boolean =>
  pathname === "/sessions" || pathname.startsWith("/sessions/");

const supportsPageTransitions =
  typeof document !== "undefined" &&
  "startViewTransition" in document &&
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("selector(:active-view-transition-type(page))");

export const router = createRouter({
  defaultPendingMinMs: 0,
  defaultViewTransition: supportsPageTransitions
    ? {
        types: ({ fromLocation, pathChanged, toLocation }) => {
          if (
            fromLocation === undefined ||
            !pathChanged ||
            fromLocation.pathname === "/"
          ) {
            return false;
          }

          if (
            isSessionRoute(fromLocation.pathname) &&
            isSessionRoute(toLocation.pathname)
          ) {
            return false;
          }

          return ["page"];
        },
      }
    : false,
  history,
  routeTree,
  scrollRestoration: true,
});

export default function App() {
  // 整个应用只有一条通道：启动时建连，之后任何地方都用 useChannelStore 取。
  useEffect(() => {
    const { connect, disconnect } = useChannelStore.getState();

    connect();

    return disconnect;
  }, []);

  // A Bot change from any client refreshes the Bot list, the Delegation
  // candidates, and the open Bot settings without a page reload.
  useEffect(() => subscribeBotsChanged(queryClient), []);

  // A Deliverable change from any client refreshes open Outputs Views and standalone Output Pages.
  useEffect(() => subscribeDeliverablesChanged(queryClient), []);

  // Unattended safe-mode Workspace Trust notices refresh trust banners and show a toast.
  useEffect(() => subscribeWorkspaceTrustNotices(queryClient), []);

  // 用户点了发件箱的通知：主进程把会话 id 送进来，这里负责切过去。浏览器里
  // 没有这个桥，所以整段跳过。
  useEffect(() => {
    const desktop = window.aifyDesktop;

    if (desktop?.onOpenSession === undefined) {
      return;
    }

    const id = desktop.onOpenSession((sessionId) => {
      void router.navigate({
        params: { sessionId },
        to: "/sessions/$sessionId",
      });
    });

    return () => {
      desktop.offOpenSession?.(id);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ServerStatusBanner />
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

const rootElement = document.querySelector("#root");

if (!rootElement) {
  throw new Error("Root element not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
      <LangProvider>
        <LayoutProvider>
          <Toaster>
            {/* The sign-in state gates the application: no channel or query starts before sign-in. */}
            <SignInGate>
              <App />
            </SignInGate>
          </Toaster>
        </LayoutProvider>
      </LangProvider>
    </ThemeProvider>
  </StrictMode>
);
