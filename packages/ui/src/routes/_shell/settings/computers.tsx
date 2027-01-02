import { createFileRoute } from "@tanstack/react-router";
import { ComputersSettings } from "@workspace/ui/blocks/settings/computers-settings";

export const Route = createFileRoute("/_shell/settings/computers")({
  component: ComputersSettings,
});
