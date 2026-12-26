import { useQuery } from "@tanstack/react-query";
import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import type { PluginViewDescriptor } from "@workspace/shared/plugin";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@workspace/ui/components/sidebar";
import {
  ChevronRightIcon,
  EyeOff,
  PinIcon,
  PlugIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

const PREFS_KEY = "aify.pluginPages.prefs";

interface PluginPagePrefs {
  readonly pinned: readonly string[];
  readonly hidden: readonly string[];
}

function readPrefs(): PluginPagePrefs {
  if (typeof window === "undefined") {
    return { pinned: [], hidden: [] };
  }
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) {
      return { pinned: [], hidden: [] };
    }
    const parsed = JSON.parse(raw) as Partial<PluginPagePrefs>;
    return {
      pinned: Array.isArray(parsed.pinned) ? parsed.pinned : [],
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden : [],
    };
  } catch {
    return { pinned: [], hidden: [] };
  }
}

function writePrefs(prefs: PluginPagePrefs): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // localStorage may be unavailable or full in restricted browser contexts.
  }
}

function pageKey(
  page: Pick<PluginViewDescriptor, "canonicalId" | "viewId">
): string {
  return `${page.canonicalId}:${page.viewId}`;
}

/**
 * Collapsible sidebar section listing enabled `operator`-scoped `ui.pages`.
 *
 * Pages mount lazily only when clicked, never mix into the session list, and
 * support Operator Pin and Hide controls persisted in `localStorage`.
 */
export function NavPluginPages() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const matchRoute = useMatchRoute();
  const [open, setOpen] = React.useState(true);
  const [prefs, setPrefs] = React.useState<PluginPagePrefs>(() => readPrefs());

  const pagesQuery = useQuery({
    queryKey: ["plugin-operator-pages"],
    queryFn: async () => await client.plugin.canvas.listOperatorPages(),
  });

  const visiblePages = (pagesQuery.data?.items ?? []).filter(
    (page) => !prefs.hidden.includes(pageKey(page))
  );

  if (visiblePages.length === 0) {
    return null;
  }

  const ordered = [
    ...visiblePages.filter((p) => prefs.pinned.includes(pageKey(p))),
    ...visiblePages.filter((p) => !prefs.pinned.includes(pageKey(p))),
  ];

  const togglePin = (key: string) => {
    setPrefs((prev) => {
      const next: PluginPagePrefs = {
        ...prev,
        pinned: prev.pinned.includes(key)
          ? prev.pinned.filter((item) => item !== key)
          : [...prev.pinned, key],
      };
      writePrefs(next);
      return next;
    });
  };

  const hidePage = (key: string) => {
    setPrefs((prev) => {
      const next: PluginPagePrefs = {
        pinned: prev.pinned.filter((item) => item !== key),
        hidden: prev.hidden.includes(key) ? prev.hidden : [...prev.hidden, key],
      };
      writePrefs(next);
      return next;
    });
  };

  return (
    <Collapsible
      className="group/collapsible"
      onOpenChange={setOpen}
      open={open}
    >
      <SidebarGroup className="py-0 group-data-[collapsible=icon]:hidden">
        <SidebarGroupLabel>
          <CollapsibleTrigger className="flex w-full items-center gap-1">
            <ChevronRightIcon className="size-3.5 transition-transform duration-150 group-data-[open]/collapsible:rotate-90" />
            <span>{t("pluginCanvas.sidebarPages", "Plugins")}</span>
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        <CollapsibleContent>
          <SidebarMenu>
            {ordered.map((page) => {
              const key = pageKey(page);
              const installId = page.installId ?? page.canonicalId;
              const isPinned = prefs.pinned.includes(key);
              const isActive = Boolean(
                matchRoute({
                  to: "/plugin-pages/$installId/$pageId",
                  params: { installId, pageId: page.viewId },
                })
              );
              return (
                <SidebarMenuItem key={key}>
                  <SidebarMenuButton
                    isActive={isActive}
                    onClick={() => {
                      void navigate({
                        to: "/plugin-pages/$installId/$pageId",
                        params: { installId, pageId: page.viewId },
                      });
                    }}
                  >
                    <PlugIcon className="size-3.5" />
                    <span className="truncate">{page.title}</span>
                  </SidebarMenuButton>
                  <div className="flex items-center">
                    <SidebarMenuAction
                      aria-label={
                        isPinned
                          ? t("pluginCanvas.unpinPage", "Unpin")
                          : t("pluginCanvas.pinPage", "Pin")
                      }
                      onClick={(event) => {
                        event.stopPropagation();
                        togglePin(key);
                      }}
                      showOnHover={!isPinned}
                    >
                      <PinIcon className="size-3" />
                    </SidebarMenuAction>
                    <SidebarMenuAction
                      aria-label={t("pluginCanvas.hidePage", "Hide")}
                      className="right-6"
                      onClick={(event) => {
                        event.stopPropagation();
                        hidePage(key);
                      }}
                      showOnHover
                    >
                      <EyeOff className="size-3" />
                    </SidebarMenuAction>
                  </div>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}
