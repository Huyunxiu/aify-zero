import { createFileRoute, useSearch } from "@tanstack/react-router";
import { RepoLocalPluginPage } from "@workspace/ui/blocks/capabilities/plugins/plugin-detail-page";
import { validateRepoLocalPluginSearch } from "@workspace/ui/blocks/capabilities/plugins/plugin-detail-search";

function RepoLocalPluginRoute() {
  const rawSearch: Record<string, unknown> = useSearch({ strict: false });
  const search = validateRepoLocalPluginSearch(rawSearch);

  return (
    <RepoLocalPluginPage canonicalId={search.canonicalId} search={search} />
  );
}

/** Configuration for a repository-local Plugin without an Install Record. */
export const Route = createFileRoute("/_shell/capabilities/plugins/repo-local")(
  {
    component: RepoLocalPluginRoute,
    validateSearch: validateRepoLocalPluginSearch,
  }
);
