import { createFileRoute } from "@tanstack/react-router";
import { AutomationDetailPage } from "@workspace/ui/blocks/automations/automation-detail-page";
import { validateAutomationDetailSearch } from "@workspace/ui/blocks/automations/automation-detail-search";

const AutomationDetailRoute = () => {
  const { automationId } = Route.useParams();

  return <AutomationDetailPage automationId={automationId} />;
};

/** One Automation, with its Settings and Run history tabs. */
export const Route = createFileRoute("/_shell/automations/$automationId")({
  component: AutomationDetailRoute,
  validateSearch: validateAutomationDetailSearch,
});
