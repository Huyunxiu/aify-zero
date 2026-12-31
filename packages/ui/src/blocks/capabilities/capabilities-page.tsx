import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Island, IslandGroup } from "../island";
import { PageContent } from "../page/page-content";
import { PageTitleHeader } from "../page/page-header";
import { PageLayout } from "../page/page-layout";
import { CAPABILITY_SECTIONS } from "./sections";

/** The shared page chrome around one Capabilities section. */
export function CapabilitiesPage({
  children,
}: {
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const matchRoute = useMatchRoute();
  const navigate = useNavigate();
  const activeSection = CAPABILITY_SECTIONS.find((section) =>
    Boolean(matchRoute({ to: section.to }))
  );

  return (
    <IslandGroup orientation="horizontal">
      <Island defaultSize="100%">
        <PageLayout
          header={
            <PageTitleHeader
              actions={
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
              }
              title={t("capabilities.title")}
            />
          }
          scrollHeader
        >
          <PageContent size="list">{children}</PageContent>
        </PageLayout>
      </Island>
    </IslandGroup>
  );
}
