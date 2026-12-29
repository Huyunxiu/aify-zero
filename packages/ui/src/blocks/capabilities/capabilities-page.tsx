import { useMatchRoute, useNavigate } from "@tanstack/react-router";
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
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Island, IslandGroup } from "../island";
import { CAPABILITY_SECTIONS } from "./sections";

/** The shared page chrome around one Capabilities section. */
export function CapabilitiesPage({
  children,
}: {
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === "collapsed";
  const clearsWindowControls = isDesktopShell && sidebarCollapsed;
  const showsSidebarTrigger = !isDesktopShell || sidebarCollapsed;
  const matchRoute = useMatchRoute();
  const navigate = useNavigate();
  const activeSection = CAPABILITY_SECTIONS.find((section) =>
    Boolean(matchRoute({ to: section.to }))
  );

  return (
    <IslandGroup orientation="horizontal">
      <Island defaultSize="100%">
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

              <SegmentedControl
                onValueChange={(next) => {
                  const section = CAPABILITY_SECTIONS.find(
                    (item) => item.id === next
                  );
                  if (section !== undefined) {
                    void navigate({ to: section.to });
                  }
                }}
                size="sm"
                value={activeSection?.id ?? null}
              >
                {CAPABILITY_SECTIONS.map((section) => {
                  const Icon = section.icon;

                  return (
                    <SegmentedControlItem
                      className="gap-1.5"
                      key={section.id}
                      value={section.id}
                    >
                      <Icon aria-hidden className="size-3.5" />
                      <span>{t(section.titleKey)}</span>
                    </SegmentedControlItem>
                  );
                })}
              </SegmentedControl>
            </header>

            <div className="mx-auto flex w-full max-w-6xl flex-col px-[clamp(0.75rem,3vw,2.5rem)] pt-3 pb-10">
              {children}
            </div>
          </div>
        </div>
      </Island>
    </IslandGroup>
  );
}
