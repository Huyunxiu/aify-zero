import { createFileRoute } from "@tanstack/react-router";
import { ProviderSettings } from "@workspace/ui/blocks/settings/provider-settings";
import { validateProviderSearch } from "@workspace/ui/lib/provider-search";

export const Route = createFileRoute("/_shell/settings/provider")({
  component: ProviderSettings,
  validateSearch: validateProviderSearch,
});
