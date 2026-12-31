/**
 * What each view of the panel is called and drawn as.
 *
 * Two tables and one set of names. A view added to `SessionPanelView` fails to
 * compile until it appears in both tables, so the icon and the label of every
 * view are answered in one place. The third thing a new view needs is its own
 * branch in `TabContent`, which ends in an exhaustive check.
 */
import { KubaiFolderIcon } from "@workspace/ui/blocks/folder-icon";
import { Badge } from "@workspace/ui/components/badge";
import {
  ActivityIcon,
  BotIcon,
  FileDiffIcon,
  GaugeIcon,
  LayersIcon,
  MessagesSquareIcon,
  PlugIcon,
  PlusIcon,
  SquareTerminalIcon,
} from "@workspace/ui/icons";
import { fileNameOf } from "@workspace/ui/lib/workspace-path";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";

import type { SubagentIdentity } from "../../lib/session/subagent-call";
import { DeliverableKindIcon } from "../preview/deliverable-kind-icon";
import type { OpenablePanelView, PanelTab, SessionPanelView } from "./tabs";

/** Allowlisted icon lookup for plugin-declared `ui.panelTabs` icons. */
export function resolvePluginTabIcon(icon?: string): ReactNode {
  if (icon === "layers") {
    return <LayersIcon className="size-3.5" />;
  }
  if (icon === "activity") {
    return <ActivityIcon className="size-3.5" />;
  }
  return <PlugIcon className="size-3.5" />;
}

/** The icon of each view. A new view adds one line here. */
export const TAB_ICONS: Record<SessionPanelView, ReactNode> = {
  activity: <ActivityIcon className="size-3.5" />,
  deliverable: <LayersIcon className="size-3.5" />,
  files: <KubaiFolderIcon size={14} />,
  outputs: <LayersIcon className="size-3.5" />,
  "plugin-view": <PlugIcon className="size-3.5" />,
  review: <FileDiffIcon size={14} />,
  side: <MessagesSquareIcon className="size-3.5" />,
  subagent: <BotIcon className="size-3.5" />,
  terminal: <SquareTerminalIcon size={14} />,
  trace: <GaugeIcon className="size-3.5" />,
};

/**
 * The label message of each view.
 *
 * A files tab and a subagent tab carry their own name, so their entry here is
 * the fallback: a tab that has lost its state still has a word.
 */
export const TAB_LABEL_KEYS = {
  activity: "panel.tabs.activity",
  deliverable: "panel.tabs.output",
  files: "panel.tabs.files",
  outputs: "panel.tabs.outputs",
  "plugin-view": "panel.tabs.pluginView",
  review: "panel.tabs.review",
  side: "panel.tabs.side",
  subagent: "panel.tabs.subagent",
  terminal: "panel.tabs.terminal",
  trace: "panel.tabs.trace",
} as const satisfies Record<SessionPanelView, string>;

/**
 * The views the new-tab page can create.
 *
 * A subagent view needs a session id and a deliverable detail view needs a
 * deliverable; that page has no input for either. The `task` row and the
 * Outputs list row are the ways into those views.
 */
export const PICKABLE_VIEWS = [
  "activity",
  "files",
  "outputs",
  "review",
  "side",
  "terminal",
  "trace",
] as const satisfies readonly OpenablePanelView[];

type TabDescription = {
  readonly closeLabel: string;
  readonly content?: ReactNode;
  readonly icon: ReactNode;
  readonly label: string;
};

/**
 * The name of one tab.
 *
 * A files tab says which file is open, and falls back to the name of the
 * workspace root. A subagent tab says what that `task` call asked for, from the
 * identity the parent record holds. Every other tab says what its view is
 * called.
 *
 * @param tab - The tab.
 * @param t - The translation function.
 * @param identity - What the parent record says about a subagent tab.
 * @returns The name of the tab.
 */
function tabLabel(
  tab: PanelTab,
  t: TFunction,
  identity?: SubagentIdentity
): string {
  switch (tab.view) {
    case null: {
      return t("panel.tabs.new");
    }
    case "deliverable": {
      return tab.deliverable.title;
    }
    case "plugin-view": {
      return tab.pluginView.title;
    }
    case "side": {
      return tab.side.title ?? t(TAB_LABEL_KEYS.side);
    }
    case "subagent": {
      const title = identity?.title;
      const bot = identity?.delegateBot;

      // A Delegated Bot is named in its own tab: the record is the Bot's work,
      // and the description alone does not say who did it.
      if (bot !== undefined) {
        return title === undefined ? bot.name : `${bot.name} · ${title}`;
      }

      return title ?? t(TAB_LABEL_KEYS.subagent);
    }
    case "files": {
      const path = tab.files.target?.path ?? null;

      if (path !== null) {
        return fileNameOf(path);
      }

      return tab.files.rootName ?? t(TAB_LABEL_KEYS.files);
    }
    case "activity":
    case "outputs":
    case "review":
    case "terminal":
    case "trace": {
      return t(TAB_LABEL_KEYS[tab.view]);
    }
    default: {
      const unhandled: never = tab;
      return unhandled;
    }
  }
}

/**
 * The icon, the name, and the close prompt of one tab.
 *
 * @param tab - The tab.
 * @param t - The translation function.
 * @param identity - What the parent record says about a subagent tab.
 * @returns The icon, the name, and the close prompt.
 */
export function describeTab(
  tab: PanelTab,
  t: TFunction,
  identity?: SubagentIdentity
): TabDescription {
  const label = tabLabel(tab, t, identity);

  if (tab.view === "deliverable") {
    const pinned = tab.deliverable.pinnedRevisionNumber;
    const description: TabDescription = {
      closeLabel: t("panel.closeTab", { name: label }),
      icon: (
        <DeliverableKindIcon className="size-3.5" kind={tab.deliverable.kind} />
      ),
      label,
    };
    if (pinned === undefined) {
      return description;
    }
    return {
      ...description,
      content: (
        <>
          <span className="min-w-0 truncate">{label}</span>
          <Badge className="h-4 shrink-0 px-1 text-xs" variant="secondary">
            v{pinned}
          </Badge>
        </>
      ),
    };
  }

  return {
    closeLabel:
      tab.view === null
        ? t("panel.closeNewTab")
        : t("panel.closeTab", { name: label }),
    icon:
      tab.view === null ? (
        <PlusIcon size={14} />
      ) : tab.view === "plugin-view" ? (
        resolvePluginTabIcon(tab.pluginView.icon)
      ) : (
        TAB_ICONS[tab.view]
      ),
    label,
  };
}
