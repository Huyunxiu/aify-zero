import { useNavigate } from "@tanstack/react-router";
import { Island, IslandGroup } from "@workspace/ui/blocks/island";
import { useTranslation } from "react-i18next";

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
    void navigate({ ignoreBlocker: true, to: "/automations" });
  };

  return (
    <IslandGroup orientation="horizontal">
      <Island
        className="flex min-h-0 flex-col overflow-hidden"
        defaultSize="100%"
      >
        <div
          className="flex h-full min-h-0 flex-col"
          data-slot="automation-detail"
        >
          <AutomationPageHeader title={t("automations.newAutomation")} />
          <div className="min-h-0 flex-1 overflow-y-auto">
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
          </div>
        </div>
      </Island>
    </IslandGroup>
  );
}
