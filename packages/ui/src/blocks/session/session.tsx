/**
 * A top-level session on screen: its header, the Composer's own controls, the
 * body it shares with a Side Session, and the panel beside it.
 *
 * The body — the record, the docks, and the Composer — lives in `Conversation`,
 * because a Side Session draws the same thing under the host's Model. This file
 * owns what is only true of a top-level session: the session row's
 * configuration, the panel controller, the conversation client, and the address
 * that names a subagent or a Side Session. See ADR 0075.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { DEFAULT_BOT_ID, generateSessionId } from "@workspace/agent-client";
import type { ForkSessionType } from "@workspace/server/routers/session/session.schema";
import { getErrorMessage } from "@workspace/shared/errors";
import { BotAvatar } from "@workspace/ui/blocks/bots/bot-avatar";
import {
  PanelRightIcon,
  ShieldQuestionIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { usePanelRef } from "react-resizable-panels";
import type { Layout, LayoutChangedMeta } from "react-resizable-panels";

import { Button } from "../../components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "../../components/dialog";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../../components/resizable";
import { toast } from "../../components/toast";
import { useSessionConfig } from "../../hooks/use-session-config";
import { flattenModels, sameModel } from "../../lib/models";
import { invalidateDeliverables } from "../../lib/session/deliverables-changed";
import { validateSessionSearch } from "../../lib/session/session-search";
import { client, queryClient } from "../../lib/transport/orpc";
import type { QuestionnairePlacement } from "../approval/questionnaire";
import { BackgroundActivityProvider } from "../background-activity/context";
import { useSessionActivityValue } from "../background-activity/use-session-activity";
import { PluginContextDiagnostics } from "../capabilities/plugins/plugin-context-diagnostics";
import { WorkspaceTrustDialog } from "../capabilities/plugins/workspace-trust-dialog";
import { SessionPanel } from "../session-panel/session-panel";
import { usePanelController } from "../session-panel/use-panel-controller";
import { Conversation } from "../transcript/conversation";
import type { ConversationConfiguration } from "../transcript/conversation";
import { useConversationClient } from "../transcript/conversation-stream";
import { SubagentOpenerProvider } from "./subagent-open";

export type SessionProps = React.ComponentProps<"div"> & {
  sessionId: string | undefined;
  /** Pre-selected Bot for an unsaved session; existing session row always wins. */
  initialBotId?: string;
  /**
   * The project pre-selected for a new session.
   *
   * It is only an initial value. Once the row exists, the row's project is the
   * only truth: it cannot change after the first save, or later turns would run
   * in another directory.
   */
  initialProjectId?: string;
  /**
   * Where a held questionnaire draws its form.
   *
   * `"composer"` — the default — puts it where the Composer stands, and the
   * Composer comes back once the questionnaire has been answered or declined.
   * `"inline"` leaves it in the transcript, beside the call that asked. Either
   * one can be chosen per surface without changing the form.
   */
  questionnairePlacement?: QuestionnairePlacement;
  /**
   * Whether an opaque layer stands between the reader and this session.
   *
   * A covered session keeps streaming and keeps its draft. It is only not read:
   * a turn that ends behind a covering route is still unseen, so its notice
   * still fires. See ADR 0020.
   */
  covered: boolean;
};

export function Session({
  sessionId,
  initialBotId,
  initialProjectId,
  questionnairePlacement = "composer",
  covered,
}: SessionProps) {
  const navigate = useNavigate();
  const search: Record<string, unknown> = useSearch({ strict: false });
  const { t } = useTranslation();

  const getSettingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => await client.setting.get(),
  });

  // A turn outlives the page that asked for it, so a page entering a session
  // asks what that session is up to rather than assuming it is idle.
  const getSessionQuery = useQuery({
    queryKey: ["getSession", sessionId],
    queryFn: async () =>
      await client.session.getSession({ sessionId: sessionId ?? "" }),
    enabled: Boolean(sessionId),
  });

  const loadedSession = getSessionQuery.data?.session;
  // A Side Session has no page of its own: its host owns the address.
  const isSideUnderHost =
    loadedSession?.kind === "side" && loadedSession.parentSessionId !== null;

  // A Side Session has no page of its own. A notification click lands on its
  // address, and the host is where it belongs: send the reader there and name
  // the side session, so the panel opens on that tab (ADR 0059).
  React.useEffect(() => {
    if (!isSideUnderHost) {
      return;
    }

    void navigate({
      params: { sessionId: loadedSession.parentSessionId },
      replace: true,
      search: {
        ...validateSessionSearch(search),
        side: loadedSession.id,
      },
      to: "/sessions/$sessionId",
    });
  }, [isSideUnderHost, loadedSession, navigate, search]);

  const effectiveBotId = loadedSession?.botId ?? initialBotId ?? DEFAULT_BOT_ID;

  const getBotQuery = useQuery({
    queryKey: ["bot", effectiveBotId],
    queryFn: async () => await client.bot.get({ botId: effectiveBotId }),
  });
  const activeBot = getBotQuery.data?.bot;

  // Same query key as the sidebar, so creating a project there makes it
  // selectable here without another round trip.
  const listProjectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: () => client.project.list(),
  });

  const listComputersQuery = useQuery({
    queryKey: ["list_computers"],
    queryFn: async () => await client.computer.list(),
  });

  // The title: a top-level session has a generated one, and a subagent has the
  // brief its `task` call handed it. With the sidebar collapsed, the title bar
  // is the only place the title stays visible.
  const sessionTitle = loadedSession?.title;

  const forkSessionMutation = useMutation({
    mutationFn: async (options: ForkSessionType) =>
      await client.session.forkSession(options),
    // A refusal names its own reason: the turn is not an answer, it has not
    // finished, or the cut would strand work that reports to another session.
    onError: (error: unknown) => {
      toast({
        description: getErrorMessage(error),
        type: "error",
      });
    },
    onSuccess: async ({ sessionId: forkSessionId }) => {
      await queryClient.invalidateQueries({ queryKey: ["list_sessions"] });
      await navigate({ to: `/sessions/${forkSessionId}` });
    },
  });

  const models = React.useMemo(
    () => flattenModels(getSettingsQuery.data?.providers ?? []),
    [getSettingsQuery.data?.providers]
  );
  // The desktop home route renders the session with no id. `useChat` used to
  // mint one; keep doing that, and keep it stable across renders so the hook's
  // store is not rebuilt under the conversation.
  const sessionKey = React.useMemo(
    () => sessionId ?? generateSessionId(),
    [sessionId]
  );

  const projects = React.useMemo(
    () => listProjectsQuery.data?.projects ?? [],
    [listProjectsQuery.data?.projects]
  );

  const computers = React.useMemo(
    () => listComputersQuery.data?.computers ?? [],
    [listComputersQuery.data?.computers]
  );

  const {
    config,
    markRowSaved,
    pickComputer,
    pickEffort,
    pickModel,
    pickPolicy,
    pickProject,
  } = useSessionConfig({
    bot: activeBot,
    botId: effectiveBotId,
    defaultModel: getSettingsQuery.data?.defaultModel,
    initialProjectId,
    models,
    projects,
    rowReady: !sessionId || getSessionQuery.isFetched,
    session: loadedSession,
    sessionId,
    sessionKey,
    settingsReady: getSettingsQuery.isSuccess,
  });

  const selectedModelOption = React.useMemo(
    () => models.find((option) => sameModel(option.ref, config.model)),
    [config.model, models]
  );

  // The panel controller holds the tab state, the open state, and every
  // command that opens a view. It opens a tab for an address that names one
  // while the session mounts, and for an address that names one later.
  const panel = usePanelController(sessionId);
  const { open: panelOpen, openSide, setOpen: setPanelOpen } = panel;
  const panelRef = usePanelRef();

  const handleSettled = React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["list_sessions"] });

    if (sessionId) {
      void queryClient.invalidateQueries({
        queryKey: ["listSideSessions", sessionId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["traceOverview", sessionId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["traceSpans", sessionId],
      });
      void invalidateDeliverables(queryClient, { sessionId });
    }
  }, [sessionId]);

  // The conversation client is owned here, so the panel reads the same
  // activity and the same parent record as the body without a state copy.
  const onPanelPrefill = React.useRef<((text: string) => void) | undefined>(
    undefined
  );
  const setPanelPrefill = React.useCallback(
    (prefill: ((text: string) => void) | undefined) => {
      onPanelPrefill.current = prefill;
    },
    []
  );
  const conversationClient = useConversationClient({
    enabled: !isSideUnderHost,
    hydrate: sessionId !== undefined,
    onSettled: handleSettled,
    sessionId,
    sessionKey,
  });

  const activity = useSessionActivityValue({
    botId: effectiveBotId,
    client: conversationClient,
    openPanel: panel.openActivity,
    selectSubagent: panel.openSubagent,
    sessionId,
  });

  const subagentOpener = React.useMemo(
    () => ({
      select: panel.openSubagent,
      selectedSubagentSessionId: panel.selectedSubagentSessionId,
    }),
    [panel.openSubagent, panel.selectedSubagentSessionId]
  );

  // The panel's size and `panel.open` are one truth, read from both sides: the
  // state decides the size, and a drag of the separator decides the state.
  //
  // `isUserInteraction` is what tells the two apart. A drag or a key is the
  // person closing or opening the panel. Any other layout change — the first
  // measure, a constraint recompute — must not decide the state, so the state
  // applies itself again.
  const handlePanelLayoutChanged = React.useCallback(
    (layout: Layout, meta: LayoutChangedMeta) => {
      const size = layout["session-panel"];
      if (size === undefined) {
        return;
      }

      if (meta.isUserInteraction) {
        // A drag or a key that reaches the collapsed size is a close.
        setPanelOpen(size > 0);
        return;
      }

      const view = panelRef.current;
      if (view !== null) {
        if (panelOpen) {
          view.expand();
        } else {
          view.collapse();
        }
      }
    },
    [panelOpen, panelRef, setPanelOpen]
  );

  // `panel.open` decides the size, and the panel follows it: a layout effect
  // applies the change before paint, so a closed panel never shows for a frame.
  // `sessionId` runs it again when the panel first mounts.
  React.useLayoutEffect(() => {
    const view = panelRef.current;
    if (sessionId === undefined || view === null) {
      return;
    }

    if (panel.open) {
      view.expand();
    } else {
      view.collapse();
    }
  }, [panel.open, panelRef, sessionId]);

  const [trustDialogOpen, setTrustDialogOpen] = React.useState(false);
  const [diagnosticsDialogOpen, setDiagnosticsDialogOpen] =
    React.useState(false);

  const activeProject = React.useMemo(
    () => projects.find((item) => item.id === config.projectId),
    [projects, config.projectId]
  );

  const projectTrustQuery = useQuery({
    queryKey: ["project-trust", config.projectId ?? ""],
    enabled: Boolean(config.projectId),
    queryFn: async () =>
      await client.project.inspectTrust({ projectId: config.projectId! }),
  });

  const sessionDiagnosticsQuery = useQuery({
    queryKey: [
      "plugin-diagnostics-context",
      sessionId ?? "",
      effectiveBotId,
      config.projectId ?? "",
    ],
    // A new session has an id in the address before its first message saves
    // it. Ask for diagnostics only after the session exists; asking for the
    // draft returns SESSION_NOT_FOUND and its global error toast blocks the UI.
    enabled: Boolean(loadedSession),
    queryFn: async () =>
      await client.plugin.diagnosticsContext({
        ...(sessionId ? { sessionId } : {}),
        botId: effectiveBotId,
        ...(config.projectId ? { projectId: config.projectId } : {}),
      }),
  });

  const projectTrust = projectTrustQuery.data ?? null;
  const needsTrustAction =
    projectTrust !== null &&
    projectTrust.effectiveState !== "not-required" &&
    projectTrust.effectiveState !== "trusted";
  const sessionDiagCount = sessionDiagnosticsQuery.data?.summary.total ?? 0;

  // A project is fixed once the session exists: later turns have to keep
  // running in the directories its first turn was started with.
  const isProjectLocked = Boolean(loadedSession);

  const contextWindow =
    selectedModelOption?.context !== undefined &&
    selectedModelOption.context > 0
      ? selectedModelOption.context
      : 128_000;

  /**
   * Start a Side Session with the `/btw` prompt.
   *
   * The host is the page's own session, and the new Side Session opens in the
   * panel: the controller opens its tab and names it in the address, so the tab
   * and a reload agree.
   */
  const handleBtw = React.useCallback(
    async ({
      files,
      text,
    }: {
      files: readonly {
        filename?: string;
        mediaType: string;
        url: string;
      }[];
      text: string;
    }): Promise<void> => {
      if (!sessionId || !config.model) {
        return;
      }

      const { sessionId: created } = await client.session.createSideSession({
        sessionId,
        text,
        ...(files.length === 0
          ? {}
          : {
              files: files.map((file) => ({
                mediaType: file.mediaType,
                url: file.url,
                ...(file.filename === undefined
                  ? {}
                  : { filename: file.filename }),
              })),
            }),
        model: config.model,
        ...(config.modelEffort === undefined
          ? {}
          : { modelEffort: config.modelEffort }),
      });

      await queryClient.invalidateQueries({
        queryKey: ["listSideSessions", sessionId],
      });
      openSide(created);
    },
    [config.model, config.modelEffort, openSide, sessionId]
  );

  const header = (
    <>
      {activeBot ? (
        <button
          type="button"
          onClick={() => {
            void navigate({
              to: "/bots/$botId",
              params: { botId: activeBot.id },
            });
          }}
          className="[-webkit-app-region:no-drag] inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground active:scale-[0.97] transition-[transform,background-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none motion-reduce:transform-none"
        >
          <BotAvatar
            avatarPath={activeBot.avatarPath}
            botId={activeBot.id}
            name={activeBot.name}
            version={activeBot.updatedAt}
            size="sm"
          />
          <span className="max-w-32 truncate">{activeBot.name}</span>
        </button>
      ) : null}
      {sessionId && (
        <div className="min-w-0 truncate text-foreground text-sm max-w-md">
          {sessionTitle || t("sessions.untitled")}
        </div>
      )}
      {needsTrustAction ? (
        <Button
          className="[-webkit-app-region:no-drag] h-7 gap-1 border-warning/40 bg-warning/10 px-2 text-warning text-xs hover:bg-warning/20"
          onClick={() => {
            setTrustDialogOpen(true);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <ShieldQuestionIcon aria-hidden className="size-3.5" />
          <span>{t("capabilities.plugins.context.sessionTrustAction")}</span>
        </Button>
      ) : null}
      {sessionId && sessionDiagCount > 0 ? (
        <Button
          className="[-webkit-app-region:no-drag] h-7 gap-1 px-2 text-warning text-xs tabular-nums"
          onClick={() => {
            setDiagnosticsDialogOpen(true);
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          <TriangleAlertIcon aria-hidden className="size-3.5" />
          <span>
            {t("capabilities.plugins.context.sessionBadge", {
              count: sessionDiagCount,
            })}
          </span>
        </Button>
      ) : null}
    </>
  );

  const configuration: ConversationConfiguration = {
    allowRules: loadedSession?.allowRules ?? [],
    approvalPolicy: config.approvalPolicy,
    ...(config.botMissingModel === undefined
      ? {}
      : { missingModel: config.botMissingModel }),
    models,
    ...(sessionId === undefined
      ? {}
      : {
          onAllowRulesChange: (allowRules) => {
            void client.session
              .setAllowRules({ sessionId, allowRules })
              .then(() =>
                queryClient.invalidateQueries({
                  queryKey: ["getSession", sessionId],
                })
              );
          },
        }),
    onApprovalPolicyChange: pickPolicy,
    onConfigureModel: () => {
      void navigate({
        params: { botId: effectiveBotId },
        to: "/bots/$botId",
      });
    },
    onModelChange: pickModel,
    onModelEffortChange: pickEffort,
    onComputerChange: pickComputer,
    onProjectChange: pickProject,
    computerId: config.computerId,
    computerLocked: isProjectLocked || config.projectId !== undefined,
    computers,
    ...(config.projectId === undefined ? {} : { projectId: config.projectId }),
    projectLocked: isProjectLocked,
    projects,
  };

  // The session list screen shows a draft, and its row does not exist yet. The
  // effects below read a row that only a saved session has.
  if (sessionId && isSideUnderHost) {
    // The redirect above owns this address; nothing else may draw it.
    return null;
  }

  return (
    <SubagentOpenerProvider value={subagentOpener}>
      <BackgroundActivityProvider value={activity}>
        <div className="relative h-full">
          <ResizablePanelGroup
            className="overflow-hidden"
            data-panel-open={panel.open}
            onLayoutChanged={handlePanelLayoutChanged}
            orientation="horizontal"
          >
            <ResizablePanel>
              <Conversation
                acceptsImage={Boolean(selectedModelOption?.acceptsImage)}
                bot={activeBot}
                botId={effectiveBotId}
                client={conversationClient}
                configuration={configuration}
                contextWindow={contextWindow}
                covered={covered}
                empty={{
                  description: t("sessions.emptySession.description"),
                  title: t("sessions.emptySession.title"),
                }}
                header={header}
                mode="main"
                model={config.model}
                modelEffort={config.modelEffort}
                {...(sessionId === undefined
                  ? { btwBlocked: "no-host" as const }
                  : { onBtw: handleBtw })}
                onFirstSend={() => {
                  void queryClient.invalidateQueries({
                    queryKey: ["list_sessions"],
                  });
                }}
                onPrefillCallback={setPanelPrefill}
                {...(sessionId === undefined
                  ? {}
                  : {
                      onFork: (turnId: string) =>
                        forkSessionMutation.mutate({ sessionId, turnId }),
                    })}
                onOpenDeliverable={panel.openDeliverable}
                onDockPluginView={(uiRef) => {
                  panel.openPluginView({
                    canonicalId: uiRef.canonicalId,
                    viewId: uiRef.viewId,
                    viewKey: `${uiRef.canonicalId}:${uiRef.viewId}:${uiRef.snapshotId}`,
                    snapshotId: uiRef.snapshotId,
                    bindingId: uiRef.bindingId,
                    title: uiRef.title,
                    entry: uiRef.entry,
                    ...(uiRef.resourceUri === undefined
                      ? {}
                      : { resourceUri: uiRef.resourceUri }),
                    trust: uiRef.trust,
                    serverKey: uiRef.serverKey,
                    ...(uiRef.csp === undefined ? {} : { csp: uiRef.csp }),
                    ...(uiRef.permissions === undefined
                      ? {}
                      : { permissions: uiRef.permissions }),
                  });
                }}
                onOpenFile={panel.openFile}
                onOpenTrace={panel.openTrace}
                onRowSaved={markRowSaved}
                onSettled={handleSettled}
                projectId={
                  config.projectPicked || config.projectId !== undefined
                    ? (config.projectId ?? null)
                    : undefined
                }
                computerId={config.computerId}
                questionnairePlacement={questionnairePlacement}
                sessionId={sessionId}
              />
            </ResizablePanel>
            {sessionId && (
              <>
                <ResizableHandle
                  className={panel.open ? undefined : "hidden"}
                  variant="gutter"
                />
                <ResizablePanel
                  collapsedSize={0}
                  collapsible
                  // The default size must match the starting state: the group
                  // applies it again after its first measure, so an open default
                  // would undo a collapse, and a closed default would undo an
                  // expand.
                  defaultSize={panel.initiallyOpen ? "50%" : "0%"}
                  id="session-panel"
                  maxSize="80%"
                  minSize="50%"
                  panelRef={panelRef}
                >
                  {/* Collapse only; do not unmount. The state inside must
                  survive until the panel opens again. */}
                  <div className="h-full" inert={!panel.open}>
                    <SessionPanel
                      acceptsImage={Boolean(selectedModelOption?.acceptsImage)}
                      bot={activeBot}
                      botId={effectiveBotId}
                      client={conversationClient}
                      contextWindow={contextWindow}
                      controller={panel}
                      hostCovered={covered}
                      onPrefillComposer={(text) => {
                        // Prefill uses the conversation's Composer draft callback.
                        onPanelPrefill.current?.(text);
                      }}
                      onModelContextUpdated={() => {
                        if (!sessionId) {
                          return;
                        }
                        void queryClient.invalidateQueries({
                          queryKey: ["contextBreakdown", sessionId],
                        });
                      }}
                      hostModel={config.model}
                      hostModelEffort={config.modelEffort}
                      sessionId={sessionId}
                    />
                  </div>
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
          {/* The entry button stays at the top right of the session, outside the
      animating area: the chat column changes width when the panel opens and
      closes, so a button inside it would slide. This one keeps its place. */}
          {sessionId && !panel.open && (
            <div className="absolute top-0 right-4 z-10 flex h-12 items-center [-webkit-app-region:no-drag]">
              <Button
                aria-label={t("panel.tabs.files")}
                onClick={() => {
                  panel.setOpen(true);
                }}
                size="icon-sm"
                variant="ghost"
              >
                <PanelRightIcon className="size-4" />
              </Button>
            </div>
          )}

          {activeProject && projectTrust ? (
            <WorkspaceTrustDialog
              onOpenChange={setTrustDialogOpen}
              open={trustDialogOpen}
              projectName={activeProject.name}
              trust={projectTrust}
            />
          ) : null}

          {sessionId ? (
            <Dialog
              onOpenChange={setDiagnosticsDialogOpen}
              open={diagnosticsDialogOpen}
            >
              <DialogContent size="large">
                <DialogHeader>
                  <DialogTitle>
                    {t("capabilities.plugins.context.title")}
                  </DialogTitle>
                </DialogHeader>
                <div className="scroll-fade -mx-4 max-h-[60vh] overflow-y-auto px-4">
                  <PluginContextDiagnostics
                    botId={effectiveBotId}
                    compact
                    projectId={config.projectId}
                    sessionId={sessionId}
                  />
                </div>
              </DialogContent>
            </Dialog>
          ) : null}
        </div>
      </BackgroundActivityProvider>
    </SubagentOpenerProvider>
  );
}
