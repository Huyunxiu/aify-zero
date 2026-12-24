import { createFileRoute } from "@tanstack/react-router";
import { NewAutomationPage } from "@workspace/ui/blocks/automations/new-automation-page";

/** The New Automation page in the main pane. */
export const Route = createFileRoute("/_shell/automations/new")({
  component: NewAutomationPage,
});
