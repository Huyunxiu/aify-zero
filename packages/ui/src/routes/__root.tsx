import { createRootRoute, Outlet } from "@tanstack/react-router";
import { AppSidebar } from "@workspace/ui/blocks/app-sidebar";
import { ShortcutProvider } from "@workspace/ui/blocks/shortcuts/shortcut-context";
import {
  SidebarInset,
  SidebarProvider,
} from "@workspace/ui/components/sidebar";

const RootComponent = () => (
  <ShortcutProvider>
    {/*
      The shell is the application frame: one viewport tall, and each pane scrolls
      inside it. With only a minimum height, a page whose content is taller than
      the window makes the frame grow, and the window scrolls instead of the pane.
    */}
    <SidebarProvider className="h-svh">
      <AppSidebar />
      <SidebarInset className="min-h-0 overflow-hidden bg-transparent">
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  </ShortcutProvider>
);

export const Route = createRootRoute({
  component: RootComponent,
});
