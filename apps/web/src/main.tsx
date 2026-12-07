/**
 * apps/web is the only frontend entry:
 * - Browser: `vite dev` and `vite build` run it alone.
 * - Desktop: the Forge renderer build reuses the same source, and the window loads it
 *   through `aify-app://`.
 *
 * The product app is `@workspace/ui/app.tsx`, and it mounts itself on `#root`.
 */
import "@workspace/ui/app.tsx";
import { initDesktopIpc } from "./platform/desktop";

void initDesktopIpc();
