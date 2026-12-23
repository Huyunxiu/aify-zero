import { createFileRoute } from "@tanstack/react-router";
import { HIDES_SESSION } from "@workspace/ui/lib/route-static-data";

import { LiveAutomationPage } from "../../../prototypes/automations/detail/live/live-automation-page";

/**
 * Prototype: the Automation subpage.
 *
 * The subpage owns the Settings and Run history tabs. On Run history, the
 * selected run opens in its own Session Island beside the subpage. This route
 * is a workbench for that interaction and is not linked from the product.
 */
export const Route = createFileRoute("/_shell/prototype/automations")({
  component: LiveAutomationPage,
  staticData: HIDES_SESSION,
});
