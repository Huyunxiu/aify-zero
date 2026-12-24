import { createFileRoute } from "@tanstack/react-router";
import { AutomationDetailPage } from "@workspace/ui/blocks/automations/automation-detail-page";
import { validateAutomationDetailSearch } from "@workspace/ui/blocks/automations/automation-detail-search";

const AutomationDetailRoute = () => {
  const { automationId } = Route.useParams();

  return <AutomationDetailPage automationId={automationId} />;
};

/** One Automation, with its Overview and Run history views. */
export const Route = createFileRoute("/_shell/automations/$automationId")({
  component: AutomationDetailRoute,
  validateSearch: validateAutomationDetailSearch,
});
