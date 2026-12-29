import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Island, IslandGroup } from "@workspace/ui/blocks/island";
import { PluginViewFrame } from "@workspace/ui/blocks/plugin-view/plugin-view-frame";
import { TitleBar } from "@workspace/ui/blocks/title-bar";
import { HIDES_SESSION } from "@workspace/ui/lib/route-static-data";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useTranslation } from "react-i18next";

export const Route = createFileRoute("/_shell/plugin-pages/$installId/$pageId")(
  {
    staticData: HIDES_SESSION,
    component: PluginPageRoute,
  }
);

/** Standalone `operator`-scoped `ui.pages` workspace route (`HIDES_SESSION`). */
function PluginPageRoute() {
  const { installId, pageId } = Route.useParams();
  const { t } = useTranslation();

  const pagesQuery = useQuery({
    queryKey: ["plugin-operator-pages"],
    queryFn: async () => await client.plugin.canvas.listOperatorPages(),
  });

  const page = pagesQuery.data?.items.find(
    (item) =>
      (item.installId === installId || item.canonicalId === installId) &&
      item.viewId === pageId
  );

  return (
    <IslandGroup orientation="horizontal">
      <Island defaultSize="100%">
        <div className="flex h-full min-h-0 flex-col">
          <TitleBar className="flex h-12 shrink-0 items-center border-b px-4">
            <span className="truncate font-medium text-sm">
              {page?.title ?? t("pluginCanvas.pageNotFound", "Plugin Page")}
            </span>
          </TitleBar>
          <div className="min-h-0 flex-1">
            {pagesQuery.isLoading ? (
              <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
                {t("capabilities.loading")}
              </div>
            ) : !page ? (
              <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
                {t(
                  "pluginCanvas.pageNotFound",
                  "This Plugin Page is unavailable or disabled."
                )}
              </div>
            ) : (
              <PluginViewFrame
                canonicalId={page.canonicalId}
                className="h-full"
                csp={page.csp}
                displayMode="fullscreen"
                entry={page.entry}
                isStandalonePage
                permissions={page.permissions}
                serverKey={page.serverKey}
                title={page.title}
                trust={page.trust}
                viewId={page.viewId}
                viewKey={`page:${page.canonicalId}:${page.viewId}`}
              />
            )}
          </div>
        </div>
      </Island>
    </IslandGroup>
  );
}
