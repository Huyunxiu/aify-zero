/**
 * A top-level session on screen: its header, the Composer's own controls, the
 * body it shares with a Side Session, and the panel beside it.
 *
 * The body — the record, the docks, and the Composer — lives in `Conversation`,
 * because a Side Session draws the same thing under the host's Model. This file
 * owns what is only true of a top-level session: the session row's
 * configuration, the panel state, and the address that names a subagent or a
 * Side Session.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { DEFAULT_BOT_ID, generateSessionId } from "@workspace/agent-client";
import type { SubagentDelegateBot } from "@workspace/agent-client";
import type { ForkSessionType } from "@workspace/server/routers/session/session.schema";
import { getErrorMessage } from "@workspace/shared/errors";
import { BotAvatar } from "@workspace/ui/blocks/bot-avatar";
import { PanelRightIcon } from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { usePanelRef } from "react-resizable-panels";
import type { Layout, LayoutChangedMeta } from "react-resizable-panels";

import { Button } from "../components/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "../components/resizable";
import { toast } from "../components/toast";
import { useSessionConfig } from "../hooks/use-session-config";
import { useSideAddress } from "../hooks/use-side-address";
import { useSubagentAddress } from "../hooks/use-subagent-address";
import {
  backgroundActivityCounts,
  emptyBackgroundActivities,
  groupBackgroundActivitiesByKind,
} from "../lib/background-activity";
import { flattenModels, sameModel } from "../lib/models";
import { client, queryClient } from "../lib/orpc";
import { validateSessionSearch } from "../lib/session-search";
import { BackgroundActivityProvider } from "./background-activity/context";
import type { BackgroundActivityValue } from "./background-activity/context";
import { Conversation } from "./conversation";
import type { ConversationConfiguration } from "./conversation";
import type { FileOpenTarget } from "./markdown-link";
import type { QuestionnairePlacement } from "./questionnaire";
import type { ArtifactOpenRequest } from "./session-panel/artifacts-view";
import { SessionPanel } from "./session-panel/session-panel";
import type { SideTabState } from "./session-panel/tabs";
import { SubagentOpenerProvider } from "./subagent-open";

/** A placeholder for an action that nobody can take before the first report. */
const noAction = (): void => void 0;

/** The activity a page holds until the conversation reports its own. */
const EMPTY_ACTIVITY: BackgroundActivityValue = {
  activities: undefined,
  counts: backgroundActivityCounts(emptyBackgroundActivities()),
  controls: {
    cancelTimer: noAction,
    killJob: noAction,
    pending: new Set(),
    respondSubagentApproval: () => Promise.resolve(false),
    stopSubagent: noAction,
  },
  groups: groupBackgroundActivitiesByKind(emptyBackgroundActivities()),
  loaded: false,
  // A page asks for a job output only from a row of the real snapshot, so this
  // placeholder is never the one that answers.
  openJobOutput: () =>
    Promise.reject(new Error("the background activity has not loaded yet")),
  openPanel: noAction,
  refresh: noAction,
  selectSubagent: noAction,
};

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

  const {
    config,
    markRowSaved,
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

  // The panel starts collapsed: it is an auxiliary view, and it must not take
  // width from the conversation all the time. An address that names a Side
  // Session or a subagent is the exception: that record is what the reader came
  // for, so its panel starts open.
  //
  // The library reads `defaultSize` once, when the panel mounts, and the group
  // applies it again after its first measure. The default must therefore match
  // the starting state; an imperative collapse alone loses that race.
  const [startsOpen] = React.useState(() => {
    const selection = validateSessionSearch(search);
    return selection.side !== undefined || selection.subagent !== undefined;
  });
  const [panelOpen, setPanelOpen] = React.useState(startsOpen);
  // The panel draws the background activity too, and it sits outside the
  // conversation's body. One provider around both surfaces keeps them on one
  // snapshot; the body reports the value it holds.
  const [activity, setActivity] =
    React.useState<BackgroundActivityValue>(EMPTY_ACTIVITY);

  const [activityRequest, setActivityRequest] = React.useState<number>();

  /** Ask the panel for the background activity view, and show the panel. */
  const openActivityPanel = React.useCallback(() => {
    setActivityRequest((current) => (current ?? 0) + 1);
    setPanelOpen(true);
  }, []);

  // The target a file link in the chat opens. Every click makes a new object, so
  // clicking the same file again replays the request too.
  const [fileOpenRequest, setFileOpenRequest] =
    React.useState<FileOpenTarget>();
  const [artifactOpenRequest, setArtifactOpenRequest] = React.useState<
    ArtifactOpenRequest | undefined
  >();
  const panelRef = usePanelRef();

  // The panel's size and `panelOpen` are one truth, read from both sides: the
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

      const panel = panelRef.current;
      if (panel !== null) {
        if (panelOpen) {
          panel.expand();
        } else {
          panel.collapse();
        }
      }
    },
    [panelOpen, panelRef]
  );

  // `panelOpen` decides the size, and the panel follows it: a layout effect
  // applies the change before paint, so a closed panel never shows for a frame.
  // `sessionId` runs it again when the panel first mounts.
  React.useLayoutEffect(() => {
    const panel = panelRef.current;
    if (sessionId === undefined || panel === null) {
      return;
    }

    if (panelOpen) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [panelOpen, panelRef, sessionId]);

  // A file link expands the panel and hands the request to it. A session with no
  // id has no panel, so the link does nothing.
  const openFileInPanel = React.useCallback(
    (target: FileOpenTarget) => {
      if (!sessionId) {
        return;
      }

      setFileOpenRequest(target);
      setPanelOpen(true);
    },
    [sessionId]
  );

  const openArtifactInPanel = React.useCallback(
    (target: {
      readonly artifactId: string;
      readonly revisionNumber?: number;
    }) => {
      if (!sessionId) {
        return;
      }

      setArtifactOpenRequest((current) => ({
        artifactId: target.artifactId,
        ...(target.revisionNumber === undefined
          ? {}
          : { revisionNumber: target.revisionNumber }),
        nonce: (current?.nonce ?? 0) + 1,
      }));
      setPanelOpen(true);
    },
    [sessionId]
  );

  const projects = React.useMemo(
    () => listProjectsQuery.data?.projects ?? [],
    [listProjectsQuery.data?.projects]
  );

  // The subagent the address names. It is the reader's standing choice, not the
  // active tab, so the panel builds that tab when it mounts.
  const subagentAddress = useSubagentAddress();
  const namedSubagentSessionId = subagentAddress.selectedSubagentSessionId;

  const sideAddress = useSideAddress();
  const namedSideSessionId = sideAddress.selectedSideSessionId;

  // The description that the `task` call wrote is also the title of that
  // session, and its Bot's face is the one the tab shows. The record supplies
  // both, so the panel does not make a second request for them.
  const [namedSubagentIdentity, setNamedSubagentIdentity] = React.useState<
    { title?: string; delegateBot?: SubagentDelegateBot } | undefined
  >();

  const handleNamedSubagent = React.useCallback(
    (identity: {
      sessionId: string;
      title?: string;
      delegateBot?: SubagentDelegateBot;
    }) => {
      setNamedSubagentIdentity({
        ...(identity.title === undefined ? {} : { title: identity.title }),
        ...(identity.delegateBot === undefined
          ? {}
          : { delegateBot: identity.delegateBot }),
      });
    },
    []
  );

  const namedSubagent = React.useMemo(
    () =>
      namedSubagentSessionId === undefined
        ? undefined
        : {
            sessionId: namedSubagentSessionId,
            ...(namedSubagentIdentity?.title === undefined
              ? {}
              : { title: namedSubagentIdentity.title }),
            ...(namedSubagentIdentity?.delegateBot === undefined
              ? {}
              : { delegateBot: namedSubagentIdentity.delegateBot }),
          },
    [namedSubagentIdentity, namedSubagentSessionId]
  );

  // A selection the panel cannot show is a dead one: the address names a
  // subagent or a Side Session, so the panel opens. Closing that tab is what
  // takes the choice back.
  React.useEffect(() => {
    if (namedSubagent !== undefined || namedSideSessionId !== undefined) {
      setPanelOpen(true);
    }
  }, [namedSideSessionId, namedSubagent]);

  const sideRequest = React.useMemo<SideTabState | undefined>(
    () =>
      namedSideSessionId === undefined
        ? undefined
        : { sessionId: namedSideSessionId },
    [namedSideSessionId]
  );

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
   * panel: the address names it, so the tab and a reload agree.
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
      sideAddress.select(created);
    },
    [config.model, config.modelEffort, sessionId, sideAddress]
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
    onProjectChange: pickProject,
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
    <SubagentOpenerProvider value={subagentAddress}>
      <BackgroundActivityProvider value={activity}>
        <div className="relative h-full">
          <ResizablePanelGroup
            className="overflow-hidden"
            data-panel-open={panelOpen}
            onLayoutChanged={handlePanelLayoutChanged}
            orientation="horizontal"
          >
            <ResizablePanel>
              <Conversation
                acceptsImage={Boolean(selectedModelOption?.acceptsImage)}
                bot={activeBot}
                botId={effectiveBotId}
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
                namedSubagentSessionId={namedSubagentSessionId}
                {...(sessionId === undefined
                  ? { btwBlocked: "no-host" as const }
                  : { onBtw: handleBtw })}
                onFirstSend={() => {
                  void queryClient.invalidateQueries({
                    queryKey: ["list_sessions"],
                  });
                }}
                {...(sessionId === undefined
                  ? {}
                  : {
                      onFork: (turnId: string) =>
                        forkSessionMutation.mutate({ sessionId, turnId }),
                    })}
                onNamedSubagent={handleNamedSubagent}
                onActivity={setActivity}
                onOpenActivity={openActivityPanel}
                onOpenArtifact={openArtifactInPanel}
                onOpenFile={openFileInPanel}
                onRowSaved={markRowSaved}
                onSettled={() => {
                  void queryClient.invalidateQueries({
                    queryKey: ["list_sessions"],
                  });
                  if (sessionId) {
                    void queryClient.invalidateQueries({
                      queryKey: ["listSideSessions", sessionId],
                    });
                    void queryClient.invalidateQueries({
                      queryKey: ["artifacts", sessionId],
                    });
                    void queryClient.invalidateQueries({
                      queryKey: ["artifact-detail"],
                    });
                  }
                }}
                projectId={
                  config.projectPicked || config.projectId !== undefined
                    ? (config.projectId ?? null)
                    : undefined
                }
                questionnairePlacement={questionnairePlacement}
                sessionId={sessionId}
                sessionKey={sessionKey}
              />
            </ResizablePanel>
            {sessionId && (
              <>
                <ResizableHandle
                  className={panelOpen ? undefined : "hidden"}
                  variant="gutter"
                />
                <ResizablePanel
                  collapsedSize={0}
                  collapsible
                  // The default size must match the starting state: the group
                  // applies it again after its first measure, so an open default
                  // would undo a collapse, and a closed default would undo an
                  // expand.
                  defaultSize={startsOpen ? "50%" : "0%"}
                  id="session-panel"
                  maxSize="80%"
                  minSize="50%"
                  panelRef={panelRef}
                >
                  {/* Collapse only; do not unmount. The state inside must
                  survive until the panel opens again. */}
                  <div className="h-full" inert={!panelOpen}>
                    <SessionPanel
                      acceptsImage={Boolean(selectedModelOption?.acceptsImage)}
                      activityRequest={activityRequest}
                      artifactRequest={artifactOpenRequest}
                      bot={activeBot}
                      botId={effectiveBotId}
                      contextWindow={contextWindow}
                      hostCovered={covered}
                      hostModel={config.model}
                      hostModelEffort={config.modelEffort}
                      key={sessionId}
                      onClose={() => setPanelOpen(false)}
                      onSideDropped={(droppedSessionId) => {
                        if (droppedSessionId === namedSideSessionId) {
                          sideAddress.clear();
                        }
                      }}
                      onSubagentDropped={(droppedSessionId) => {
                        // The tab is gone, so the address must stop naming it;
                        // otherwise a reload brings back a tab just closed.
                        if (droppedSessionId === namedSubagentSessionId) {
                          subagentAddress.clear();
                        }
                      }}
                      open={panelOpen}
                      openRequest={fileOpenRequest}
                      sessionId={sessionId}
                      sideRequest={sideRequest}
                      subagentRequest={namedSubagent}
                    />
                  </div>
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
          {/* The entry button stays at the top right of the session, outside the
      animating area: the chat column changes width when the panel opens and
      closes, so a button inside it would slide. This one keeps its place. */}
          {sessionId && !panelOpen && (
            <div className="absolute top-0 right-4 z-10 flex h-12 items-center [-webkit-app-region:no-drag]">
              <Button
                aria-label={t("panel.tabs.files")}
                onClick={() => setPanelOpen(true)}
                size="icon-sm"
                variant="ghost"
              >
                <PanelRightIcon className="size-4" />
              </Button>
            </div>
          )}
        </div>
      </BackgroundActivityProvider>
    </SubagentOpenerProvider>
  );
}
