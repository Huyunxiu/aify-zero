import { Link } from "@tanstack/react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@workspace/ui/components/breadcrumb";
import {
  SidebarTriggerSlot,
  useSidebar,
} from "@workspace/ui/components/sidebar";
import { isDesktopShell } from "@workspace/ui/lib/desktop";
import { cn } from "@workspace/ui/lib/utils";
import { useTranslation } from "react-i18next";

/**
 * The top bar of an Automation page.
 *
 * The page title is the last breadcrumb item, and the breadcrumb carries the
 * way back to the Automations list.
 */
export function AutomationPageHeader({ title }: { readonly title: string }) {
  const { t } = useTranslation();
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === "collapsed";
  const clearsWindowControls = isDesktopShell && sidebarCollapsed;
  const showsSidebarTrigger = !isDesktopShell || sidebarCollapsed;

  return (
    <header
      className={cn(
        "flex h-14 shrink-0 items-center gap-2 border-b border-border px-4 sm:px-5",
        clearsWindowControls ? "pl-20" : undefined
      )}
    >
      <SidebarTriggerSlot shown={showsSidebarTrigger} />
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap gap-1">
          <BreadcrumbItem className="shrink-0">
            <Link
              className="transition-colors hover:text-foreground"
              search={{}}
              to="/automations"
            >
              {t("automations.myAutomations")}
            </Link>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="truncate font-medium">
              {title}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <h1 className="sr-only">{title}</h1>
    </header>
  );
}
