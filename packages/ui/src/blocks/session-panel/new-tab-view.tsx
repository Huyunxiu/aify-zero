/**
 * The new-tab page of the panel.
 *
 * While it is selected, the reader picks a view to open. The page then becomes
 * that view, and it comes back once every tab is closed. Only the views in
 * `PICKABLE_VIEWS` are offered here: a view that needs a session id has no entry,
 * because the only way in is the call that started it.
 */
import type { PluginViewDescriptor } from "@workspace/shared/plugin";
import { Button } from "@workspace/ui/components/button";
import { useTranslation } from "react-i18next";

import type { OpenablePanelView, PluginViewTabState } from "./tabs";
import {
  PICKABLE_VIEWS,
  resolvePluginTabIcon,
  TAB_ICONS,
  TAB_LABEL_KEYS,
} from "./views";

export type NewTabViewProps = {
  /** Open a view tab. */
  readonly onCreate: (view: OpenablePanelView) => void;
  /** Active Plugin Panel Tabs available in this session. */
  readonly panelTabs?: readonly PluginViewDescriptor[];
  /** Open a Plugin Panel Tab. */
  readonly onOpenPluginView?: (view: PluginViewTabState) => void;
};

export function NewTabView({
  onCreate,
  panelTabs = [],
  onOpenPluginView,
}: NewTabViewProps) {
  const { t } = useTranslation();

  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="flex flex-wrap items-center justify-center gap-2">
        {PICKABLE_VIEWS.map((view) => (
          <Button
            key={view}
            onClick={() => {
              onCreate(view);
            }}
            size="lg"
            variant="outline"
          >
            {TAB_ICONS[view]}
            {t(TAB_LABEL_KEYS[view])}
          </Button>
        ))}
        {onOpenPluginView === undefined
          ? null
          : panelTabs.map((tab) => {
              const viewKey = `${tab.canonicalId}:${tab.viewId}:panel`;
              return (
                <Button
                  key={viewKey}
                  onClick={() => {
                    onOpenPluginView({
                      canonicalId: tab.canonicalId,
                      viewId: tab.viewId,
                      viewKey,
                      title: tab.title,
                      entry: tab.entry,
                      ...(tab.entry.startsWith("ui://")
                        ? { resourceUri: tab.entry }
                        : {}),
                      trust: tab.trust,
                      ...(tab.serverKey === undefined
                        ? {}
                        : { serverKey: tab.serverKey }),
                      ...(tab.csp === undefined ? {} : { csp: tab.csp }),
                      ...(tab.permissions === undefined
                        ? {}
                        : { permissions: tab.permissions }),
                      ...(tab.icon === undefined ? {} : { icon: tab.icon }),
                    });
                  }}
                  size="lg"
                  variant="outline"
                >
                  {resolvePluginTabIcon(tab.icon)}
                  {tab.title}
                </Button>
              );
            })}
      </div>
    </div>
  );
}
