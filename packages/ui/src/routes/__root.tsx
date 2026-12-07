import { createRootRoute, Outlet } from "@tanstack/react-router";
import { AppSidebar } from "@workspace/ui/blocks/app-sidebar";
import { ShortcutProvider } from "@workspace/ui/blocks/shortcuts/shortcut-context";
import {
  SidebarInset,
  SidebarProvider,
} from "@workspace/ui/components/sidebar";

const RootComponent = () => (
  <ShortcutProvider>
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset className="bg-transparent">
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  </ShortcutProvider>
);

export const Route = createRootRoute({
  component: RootComponent,
});
