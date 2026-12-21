import { Outlet, useMatchRoute, useNavigate } from "@tanstack/react-router";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  SidebarTriggerSlot,
  useSidebar,
} from "@workspace/ui/components/sidebar";
import { isDesktopShell } from "@workspace/ui/lib/desktop";
import { cn } from "@workspace/ui/lib/utils";
import { useTranslation } from "react-i18next";

import { CAPABILITY_SECTIONS } from "./sections";

/**
 * Shell of the top-level `/capabilities` page.
 *
 * Uses the same main-pane Island layout as Automations so the sidebar stays
 * visible and the active Session Host remains mounted behind it.
 */
export function CapabilitiesLayout() {
  const { t } = useTranslation();
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === "collapsed";
  const clearsWindowControls = isDesktopShell && sidebarCollapsed;
  const showsSidebarTrigger = !isDesktopShell || sidebarCollapsed;
  const matchRoute = useMatchRoute();
  const navigate = useNavigate();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scroll-fade h-full min-h-0 overflow-y-auto">
        <header
          className={cn(
            "flex flex-col gap-3 px-4 pt-4 pb-3 motion-safe:transition-[padding-left] motion-safe:ease-[cubic-bezier(0.23,1,0.32,1)] sm:flex-row sm:items-center sm:justify-between",
            clearsWindowControls
              ? "pl-20 motion-safe:duration-[200ms]"
              : "motion-safe:duration-[250ms]"
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <SidebarTriggerSlot shown={showsSidebarTrigger} />
            <h1 className="font-semibold text-base">
              {t("capabilities.title")}
            </h1>
          </div>

          <SegmentedControl size="sm">
            {CAPABILITY_SECTIONS.map((section) => {
              const Icon = section.icon;
              const active = Boolean(matchRoute({ to: section.to }));
              return (
                <SegmentedControlItem
                  aria-pressed={active}
                  className="gap-1.5"
                  data-checked={active ? "" : undefined}
                  key={section.id}
                  onClick={() => {
                    void navigate({ to: section.to });
                  }}
                  type="button"
                >
                  <Icon aria-hidden className="size-3.5" />
                  <span>{t(section.titleKey)}</span>
                </SegmentedControlItem>
              );
            })}
          </SegmentedControl>
        </header>

        <div className="mx-auto flex w-full max-w-6xl flex-col px-[clamp(0.75rem,3vw,2.5rem)] pt-3 pb-10">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
