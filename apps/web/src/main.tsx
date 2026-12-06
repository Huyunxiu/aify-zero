/**
 * apps/web is the only frontend entry:
 * - Browser: `vite dev` and `vite build` run it alone.
 * - Desktop: the Forge renderer build reuses the same source, and the window loads it
 *   through `aify-app://`.
 *
 * The product app is `@workspace/ui/app.tsx`, and it mounts itself on `#root`. An
 * address with `noticeDemo` mounts the development page instead. A production build
 * removes that branch.
 */
import { initDesktopIpc } from "./platform/desktop";

const showNoticeDemo =
  import.meta.env.DEV &&
  new URLSearchParams(window.location.search).has("noticeDemo");

if (showNoticeDemo) {
  void import("./demo/notice-demo-entry");
} else {
  void import("@workspace/ui/app.tsx");
}

void initDesktopIpc();
