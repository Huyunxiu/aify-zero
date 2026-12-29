import { createFileRoute, useSearch } from "@tanstack/react-router";
import { PluginDetailPage } from "@workspace/ui/blocks/capabilities/plugins/plugin-detail-page";
import { validatePluginDetailSearch } from "@workspace/ui/blocks/capabilities/plugins/plugin-detail-search";

function PluginDetailRoute() {
  const { installId } = Route.useParams();
  const rawSearch: Record<string, unknown> = useSearch({ strict: false });
  const search = validatePluginDetailSearch(rawSearch);

  return <PluginDetailPage installId={installId} search={search} />;
}

/** One installed Plugin and all of its detail sections. */
export const Route = createFileRoute("/_shell/capabilities/plugins/$installId")(
  {
    component: PluginDetailRoute,
    validateSearch: validatePluginDetailSearch,
  }
);
