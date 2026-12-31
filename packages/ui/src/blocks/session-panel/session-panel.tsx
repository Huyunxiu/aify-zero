/**
 * The session panel: the tab strip and the content of each tab.
 *
 * The session owns the tab state in its panel controller. This component
 * renders that state and calls the controller's commands; it has no request
 * props and no effects that copy a request into a tab. A view added to the
 * panel joins `SessionPanelView`, its icon and label tables, and its own branch
 * in `TabContent`, which ends in an exhaustive check. See ADR 0075.
 */
import { useQuery } from "@tanstack/react-query";
import type { BotSummary } from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import type { PluginViewDescriptor } from "@workspace/shared/plugin";
import { TitleBar } from "@workspace/ui/blocks/title-bar";
import { Button } from "@workspace/ui/components/button";
import {
  TabStripList,
  TabStripTrigger,
  Tabs,
  TabsContent,
} from "@workspace/ui/components/tabs";
import { PanelRightIcon, PlusIcon } from "@workspace/ui/icons";
import { client as orpcClient } from "@workspace/ui/lib/transport/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import type { SessionClient } from "../../lib/session/session-client";
import type { SubagentIdentity } from "../../lib/session/subagent-call";
import { ActivityView } from "../background-activity/activity-view";
import { PluginViewFrame } from "../plugin-view/plugin-view-frame";
import { SubagentOpenerProvider } from "../session/subagent-open";
import { DeliverableTabView } from "./deliverable-tab-view";
import { FilesView } from "./files-view";
import { NewTabView } from "./new-tab-view";
import { OutputsView } from "./outputs-view";
import { ReviewView } from "./review-view";
import { SideSessionView } from "./side-session-view";
import { useSubagentIdentities } from "./subagent-identities";
import { SubagentView } from "./subagent-view";
import type { PanelTab } from "./tabs";
import { TerminalView } from "./terminal-view";
import { TraceView } from "./trace-view/trace-view";
import type { PanelController } from "./use-panel-controller";
import { describeTab } from "./views";

export type SessionPanelProps = {
  /** Whether the host model takes an image. */
  readonly acceptsImage: boolean;
  /**
   * The Bot of the session.
   *
   * A subagent's row follows its parent, so this is the face that stands beside
   * every answer in the record too.
   */
  readonly bot?: BotSummary | null;
  readonly botId: string;
  /** The conversation client that holds the host record. */
  readonly client: SessionClient;
  /** The context window of the host model, for the Side Session meter. */
  readonly contextWindow: number;
  /** The tab state and commands that the session owns. */
  readonly controller: PanelController;
  /** Whether the host session is covered by an opaque route. */
  readonly hostCovered: boolean;
  readonly onPrefillComposer?: (text: string) => void;
  readonly onModelContextUpdated?: () => void;
  /** The host session's Model and effort, which every Side Session follows. */
  readonly hostModel: ModelRef | undefined;
  readonly hostModelEffort: ModelEffort | undefined;
  readonly sessionId: string;
};

export function SessionPanel({
  acceptsImage,
  bot,
  botId,
  client,
  contextWindow,
  controller,
  hostCovered,
  hostModel,
  hostModelEffort,
  onPrefillComposer,
  onModelContextUpdated,
  sessionId,
}: SessionPanelProps) {
  const { t } = useTranslation();
  const { open, state } = controller;
  const { activeId, tabs } = state;
  const identities = useSubagentIdentities(client, tabs);
  const clientStatus = React.useSyncExternalStore(
    client.subscribe,
    client.getStatus,
    client.getStatus
  );
  const isSessionStreaming =
    clientStatus === "streaming" || clientStatus === "submitted";
  // The + button does nothing when a new-tab page is already open, so it hides.
  const hasNewTab = tabs.some((tab) => tab.view === null);
  const pluginViewsQuery = useQuery({
    enabled: hasNewTab && sessionId !== "",
    queryKey: ["plugin-canvas-views", sessionId],
    queryFn: async () =>
      await orpcClient.plugin.canvas.listSessionViews({ sessionId }),
  });
  const panelTabs = React.useMemo(
    () =>
      (pluginViewsQuery.data?.items ?? []).filter(
        (item): item is PluginViewDescriptor => item.slot === "panelTab"
      ),
    [pluginViewsQuery.data?.items]
  );

  return (
    <Tabs
      className="flex h-full min-h-0 flex-col gap-0"
      data-part="session-panel"
      onValueChange={(value) => {
        if (value !== null) {
          controller.selectTab(value);
        }
      }}
      value={activeId}
    >
      <TitleBar className="sticky top-0 flex h-12 shrink-0 items-center gap-1 border-b pl-2 pr-4">
        <TabStripList className="[-webkit-app-region:no-drag]">
          {tabs.map((tab) => {
            const identity =
              tab.view === "subagent"
                ? identities.get(tab.subagent.sessionId)
                : undefined;
            const { closeLabel, content, icon, label } = describeTab(
              tab,
              t,
              identity
            );

            return (
              <TabStripTrigger
                className="min-w-30"
                closeLabel={closeLabel}
                icon={icon}
                key={tab.id}
                onClose={() => {
                  controller.closeTab(tab.id);
                }}
                value={tab.id}
              >
                {content ?? label}
              </TabStripTrigger>
            );
          })}
          {!hasNewTab && (
            <Button
              aria-label={t("panel.addTab")}
              className="[-webkit-app-region:no-drag] shrink-0"
              onClick={controller.addTab}
              size="icon-sm"
              variant="ghost"
            >
              <PlusIcon className="size-4" />
            </Button>
          )}
        </TabStripList>
        <Button
          aria-label={t("panel.close")}
          className="[-webkit-app-region:no-drag] shrink-0"
          onClick={controller.closePanel}
          size="icon-sm"
          variant="ghost"
        >
          <PanelRightIcon className="size-4" />
        </Button>
      </TitleBar>
      {tabs.map((tab) => (
        <TabContent
          acceptsImage={acceptsImage}
          active={open && activeId === tab.id}
          bot={bot}
          botId={botId}
          contextWindow={contextWindow}
          controller={controller}
          hostCovered={hostCovered}
          isSessionStreaming={isSessionStreaming}
          onPrefillComposer={onPrefillComposer}
          onModelContextUpdated={onModelContextUpdated}
          hostModel={hostModel}
          hostModelEffort={hostModelEffort}
          identity={
            tab.view === "subagent"
              ? identities.get(tab.subagent.sessionId)
              : undefined
          }
          key={tab.id}
          panelTabs={panelTabs}
          sessionId={sessionId}
          tab={tab}
        />
      ))}
    </Tabs>
  );
}

type TabContentProps = {
  readonly acceptsImage: boolean;
  /** This tab is the active tab and the panel is not collapsed. */
  readonly active: boolean;
  readonly bot?: BotSummary | null;
  readonly botId: string;
  readonly contextWindow: number;
  readonly controller: PanelController;
  readonly hostCovered: boolean;
  readonly isSessionStreaming: boolean;
  readonly onPrefillComposer?: (text: string) => void;
  readonly onModelContextUpdated?: () => void;
  readonly hostModel: ModelRef | undefined;
  readonly hostModelEffort: ModelEffort | undefined;
  readonly identity: SubagentIdentity | undefined;
  readonly panelTabs: readonly PluginViewDescriptor[];
  readonly sessionId: string;
  readonly tab: PanelTab;
};

/** One tab's area; its content mounts according to its view. */
function TabContent({
  acceptsImage,
  active,
  bot,
  botId,
  contextWindow,
  controller,
  hostCovered,
  hostModel,
  hostModelEffort,
  isSessionStreaming,
  onPrefillComposer,
  onModelContextUpdated,
  identity,
  panelTabs,
  sessionId,
  tab,
}: TabContentProps) {
  const className = "min-h-0 flex-1 overflow-hidden";

  switch (tab.view) {
    case null: {
      return (
        <TabsContent className={className} value={tab.id}>
          <NewTabView
            onCreate={(view) => {
              // The new-tab page turns into the selected view; its id stays.
              controller.openView(tab.id, view);
            }}
            onOpenPluginView={controller.openPluginView}
            panelTabs={panelTabs}
          />
        </TabsContent>
      );
    }
    case "activity": {
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <ActivityView />
        </TabsContent>
      );
    }
    case "deliverable": {
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <DeliverableTabView
            active={active}
            deliverable={tab.deliverable}
            onCloseTab={() => {
              controller.closeTab(tab.id);
            }}
            onModelContextUpdated={onModelContextUpdated}
            onPinCleared={() => {
              controller.clearDeliverablePin(tab.id);
            }}
            onPrefillComposer={onPrefillComposer}
            sessionId={sessionId}
          />
        </TabsContent>
      );
    }
    case "outputs": {
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <OutputsView
            onDismissRequest={() => {
              controller.clearDeliverableRequest(tab.id);
            }}
            onOpenDeliverable={(deliverable) => {
              controller.openDeliverableDetail(deliverable);
            }}
            request={tab.outputs.request}
            sessionId={sessionId}
          />
        </TabsContent>
      );
    }
    case "files": {
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <FilesTabContent
            active={active}
            controller={controller}
            onModelContextUpdated={onModelContextUpdated}
            onPrefillComposer={onPrefillComposer}
            sessionId={sessionId}
            tab={tab}
          />
        </TabsContent>
      );
    }
    case "plugin-view": {
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <PluginViewFrame
            bindingId={tab.pluginView.bindingId}
            canonicalId={tab.pluginView.canonicalId}
            onCanActivate={() => active}
            onPrefillComposer={onPrefillComposer}
            onModelContextUpdated={onModelContextUpdated}
            className="h-full"
            csp={tab.pluginView.csp}
            displayMode="panel"
            entry={tab.pluginView.entry}
            permissions={tab.pluginView.permissions}
            rawFallbackText={tab.pluginView.rawFallbackText}
            resourceUri={tab.pluginView.resourceUri}
            serverKey={tab.pluginView.serverKey}
            sessionId={sessionId}
            snapshotId={tab.pluginView.snapshotId}
            title={tab.pluginView.title}
            trust={tab.pluginView.trust}
            viewId={tab.pluginView.viewId}
            viewKey={tab.pluginView.viewKey}
          />
        </TabsContent>
      );
    }
    case "review": {
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <ReviewView active={active} sessionId={sessionId} />
        </TabsContent>
      );
    }
    case "side": {
      // A Side Session reads its own stream and owns its own panel-less body.
      // The opener keeps a nested subagent click inside this panel: it must not
      // point the host's address at a subagent that belongs to a side record.
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <SubagentOpenerProvider
            value={{
              select: controller.openSubagentInPanel,
              selectedSubagentSessionId: undefined,
            }}
          >
            <SideSessionView
              acceptsImage={acceptsImage}
              active={active}
              bot={bot}
              botId={botId}
              contextWindow={contextWindow}
              hostCovered={hostCovered}
              hostModel={hostModel}
              hostModelEffort={hostModelEffort}
              hostSessionId={sessionId}
              onCloseTab={() => {
                controller.dropTab(tab.id);
              }}
              onOpenActivity={controller.openActivity}
              onOpenFile={controller.openFile}
              onOpenSide={controller.openSide}
              onTitle={(title) => {
                controller.setSideTitle(tab.id, title);
              }}
              sideSessionId={tab.side.sessionId}
              {...(tab.side.title === undefined
                ? {}
                : { tabTitle: tab.side.title })}
            />
          </SubagentOpenerProvider>
        </TabsContent>
      );
    }
    case "subagent": {
      // A subagent's record reads its own stream, so a change of tab must not stop
      // it.
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <SubagentView
            bot={bot}
            delegateBot={identity?.delegateBot}
            sessionId={tab.subagent.sessionId}
          />
        </TabsContent>
      );
    }
    case "terminal": {
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <TerminalView active={active} sessionId={sessionId} />
        </TabsContent>
      );
    }
    case "trace": {
      return (
        <TabsContent className={className} keepMounted value={tab.id}>
          <TraceView
            active={active}
            focusSpanId={tab.trace.focusSpanId}
            focusTurnId={tab.trace.focusTurnId}
            isSessionStreaming={isSessionStreaming}
            onFocusConsumed={() => {
              controller.clearTraceFocus(tab.id);
            }}
            sessionId={sessionId}
          />
        </TabsContent>
      );
    }
    default: {
      // Every view has its own branch above. A view added without one fails to
      // compile here.
      const unhandled: never = tab;
      return unhandled;
    }
  }
}

type FilesTabContentProps = {
  readonly active: boolean;
  readonly controller: PanelController;
  readonly onModelContextUpdated?: () => void;
  readonly onPrefillComposer?: (text: string) => void;
  readonly sessionId: string;
  readonly tab: Extract<PanelTab, { readonly view: "files" }>;
};

/** A files tab's content; the callbacks and state belong to that tab only. */
function FilesTabContent({
  active,
  controller,
  onModelContextUpdated,
  onPrefillComposer,
  sessionId,
  tab,
}: FilesTabContentProps) {
  const { id } = tab;
  const { files } = tab;
  const { selectFile: updateSelection, setRootName: updateRootName } =
    controller;
  const selectFile = React.useCallback(
    (path: string | null) => {
      updateSelection(id, path);
    },
    [id, updateSelection]
  );
  const setRootName = React.useCallback(
    (name: string) => {
      updateRootName(id, name);
    },
    [id, updateRootName]
  );

  return (
    <FilesView
      active={active}
      onActiveFileChange={selectFile}
      onModelContextUpdated={onModelContextUpdated}
      onPrefillComposer={onPrefillComposer}
      onRootNameChange={setRootName}
      openRequest={files.request}
      rootName={files.rootName}
      sessionId={sessionId}
      target={files.target}
    />
  );
}
