import {
  SidebarTriggerSlot,
  useSidebar,
} from "@workspace/ui/components/sidebar";
import { isDesktopShell } from "@workspace/ui/lib/desktop";
import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";

type PageHeaderChrome = {
  readonly clearsWindowControls: boolean;
  readonly showsSidebarTrigger: boolean;
};

function usePageHeaderChrome(): PageHeaderChrome {
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === "collapsed";

  return {
    clearsWindowControls: isDesktopShell && sidebarCollapsed,
    showsSidebarTrigger: !isDesktopShell || sidebarCollapsed,
  };
}

function PageHeaderTrigger({ shown }: { readonly shown: boolean }) {
  return (
    <SidebarTriggerSlot
      className={shown ? "-ml-1.5" : undefined}
      shown={shown}
    />
  );
}

/** The top bar of a page that shows its name and its actions. */
export function PageTitleHeader({
  actions,
  title,
}: {
  readonly actions?: ReactNode;
  readonly title: ReactNode;
}) {
  const { clearsWindowControls, showsSidebarTrigger } = usePageHeaderChrome();

  return (
    <header
      className={cn(
        "flex flex-col gap-3 px-3 pt-3 pb-2 motion-safe:transition-[padding-left] motion-safe:ease-[cubic-bezier(0.23,1,0.32,1)] sm:flex-row sm:items-center sm:justify-between",
        clearsWindowControls
          ? "pl-20 motion-safe:duration-[200ms]"
          : "motion-safe:duration-[250ms]"
      )}
      data-slot="page-header"
    >
      <div className="flex min-w-0 items-center gap-2">
        <PageHeaderTrigger shown={showsSidebarTrigger} />
        <h1 className="font-normal text-md">{title}</h1>
      </div>
      {actions}
    </header>
  );
}

/** The top bar of a subpage, with a breadcrumb and optional actions. */
export function PageBreadcrumbHeader({
  actions,
  border = false,
  children,
  srTitle,
}: {
  readonly actions?: ReactNode;
  readonly border?: boolean;
  readonly children: ReactNode;
  readonly srTitle?: string;
}) {
  const { clearsWindowControls, showsSidebarTrigger } = usePageHeaderChrome();

  return (
    <header
      className={cn(
        "flex h-12 shrink-0 items-center gap-2 px-3 sm:px-4",
        border && "border-b border-border",
        clearsWindowControls ? "pl-20" : undefined
      )}
      data-slot="page-header"
    >
      <PageHeaderTrigger shown={showsSidebarTrigger} />
      <div className="min-w-0 flex-1">{children}</div>
      {actions}
      {srTitle === undefined ? null : <h1 className="sr-only">{srTitle}</h1>}
    </header>
  );
}
