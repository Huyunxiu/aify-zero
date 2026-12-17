import { createRootRoute, Outlet } from "@tanstack/react-router";
import { ShortcutProvider } from "@workspace/ui/blocks/shortcuts/shortcut-context";

const RootComponent = () => (
  <ShortcutProvider>
    <Outlet />
  </ShortcutProvider>
);

export const Route = createRootRoute({
  component: RootComponent,
});
