import type { ArtifactKind } from "@workspace/agent-client";
import { XIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ArtifactKindIcon } from "../preview/artifact-kind-icon";

export type BotArtifactTabDescriptor = {
  readonly artifactId: string;
  readonly kind: ArtifactKind;
  readonly title: string;
};

type BotArtifactTabsState = {
  readonly activeTabId: string | null;
  readonly tabs: readonly BotArtifactTabDescriptor[];
};

type BotArtifactTabsAction =
  | { readonly type: "close"; readonly artifactId: string }
  | { readonly type: "open"; readonly tab: BotArtifactTabDescriptor }
  | { readonly type: "reset" }
  | { readonly type: "select"; readonly artifactId: string };

function botArtifactTabsReducer(
  state: BotArtifactTabsState,
  action: BotArtifactTabsAction
): BotArtifactTabsState {
  switch (action.type) {
    case "reset": {
      return state.tabs.length === 0 && state.activeTabId === null
        ? state
        : { activeTabId: null, tabs: [] };
    }
    case "open": {
      if (state.tabs.some((tab) => tab.artifactId === action.tab.artifactId)) {
        return state.activeTabId === action.tab.artifactId
          ? state
          : { ...state, activeTabId: action.tab.artifactId };
      }
      return {
        activeTabId: action.tab.artifactId,
        tabs: [...state.tabs, action.tab],
      };
    }
    case "select": {
      if (
        state.activeTabId === action.artifactId ||
        !state.tabs.some((tab) => tab.artifactId === action.artifactId)
      ) {
        return state;
      }
      return { ...state, activeTabId: action.artifactId };
    }
    case "close": {
      const index = state.tabs.findIndex(
        (tab) => tab.artifactId === action.artifactId
      );
      if (index === -1) {
        return state;
      }
      const tabs = state.tabs.filter(
        (tab) => tab.artifactId !== action.artifactId
      );
      const activeTabId =
        state.activeTabId === action.artifactId
          ? ((tabs[index] ?? tabs[index - 1] ?? null)?.artifactId ?? null)
          : state.activeTabId;
      return { activeTabId, tabs };
    }
    default: {
      const unhandled: never = action;
      return unhandled;
    }
  }
}

/** Tabs and active selection for artifact detail views in the Bot portfolio. */
export function useBotArtifactTabs() {
  return React.useReducer(botArtifactTabsReducer, {
    activeTabId: null,
    tabs: [],
  });
}

export type BotArtifactTabStripProps = {
  readonly activeTabId: string | null;
  readonly onCloseTab: (artifactId: string) => void;
  readonly onSelectTab: (artifactId: string) => void;
  readonly tabs: readonly BotArtifactTabDescriptor[];
};

/** Tabs for the open artifact detail views beside the Bot artifact list. */
export function BotArtifactTabStrip({
  activeTabId,
  onCloseTab,
  onSelectTab,
  tabs,
}: BotArtifactTabStripProps) {
  const { t } = useTranslation();

  return (
    <div
      aria-label={t("artifacts.openViews")}
      className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b px-2"
      data-part="artifact-detail-tabs"
      role="tablist"
    >
      {tabs.map((tab) => {
        const active = tab.artifactId === activeTabId;
        return (
          <div
            className={cn(
              "flex max-w-60 shrink-0 items-center rounded-md border text-xs transition-colors",
              active
                ? "border-border bg-accent text-accent-foreground"
                : "border-transparent text-muted-foreground hover:bg-accent/50"
            )}
            key={tab.artifactId}
          >
            <button
              aria-selected={active}
              className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-left"
              onClick={() => onSelectTab(tab.artifactId)}
              role="tab"
              title={tab.title}
              type="button"
            >
              <ArtifactKindIcon
                className="size-3.5 shrink-0 text-muted-foreground"
                kind={tab.kind}
              />
              <span className="max-w-36 truncate font-medium">{tab.title}</span>
            </button>
            <button
              aria-label={t("panel.closeTab", { name: tab.title })}
              className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
              onClick={() => onCloseTab(tab.artifactId)}
              type="button"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
