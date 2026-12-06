import { createFileRoute } from "@tanstack/react-router";
import { ShortcutsSettings } from "@workspace/ui/blocks/settings/shortcuts-settings";

export const Route = createFileRoute("/_shell/settings/shortcuts")({
  component: ShortcutsSettings,
});
