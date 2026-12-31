import { useNavigate } from "@tanstack/react-router";
import { Island, IslandGroup } from "@workspace/ui/blocks/island";
import { useTranslation } from "react-i18next";

import { PageLayout } from "../page/page-layout";
import {
  AutomationOverview,
  AutomationOverviewDraftProvider,
} from "./automation-overview";
import { AutomationPageHeader } from "./automation-page-header";

/** The New Automation page, with the same Overview editor an Automation uses. */
export function NewAutomationPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const leave = (): void => {
    void navigate({ to: "/automations" });
  };

  return (
    <IslandGroup orientation="horizontal">
      <Island
        className="flex min-h-0 flex-col overflow-hidden"
        defaultSize="100%"
      >
        <PageLayout
          data-slot="automation-detail"
          header={
            <AutomationPageHeader title={t("automations.newAutomation")} />
          }
        >
          <AutomationOverviewDraftProvider automation={null}>
            <AutomationOverview
              automation={null}
              onCancel={leave}
              onSaved={(saved) => {
                void navigate({
                  ignoreBlocker: true,
                  params: { automationId: saved.id },
                  replace: true,
                  search: {},
                  to: "/automations/$automationId",
                });
              }}
              waiting={0}
            />
          </AutomationOverviewDraftProvider>
        </PageLayout>
      </Island>
    </IslandGroup>
  );
}
