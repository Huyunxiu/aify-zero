/**
 * The interactive body of a session: its record, what runs behind it, and the
 * Composer that writes the next turn.
 *
 * One body serves both a top-level session and a Side Session. They differ only
 * in what the page around them supplies: the host's Model and effort, the
 * selects the Composer carries, and which page opens when a file link is
 * clicked. Keeping one body keeps the two from drifting.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  generateStepId,
  generateTurnId,
  sessionMetricsOf,
} from "@workspace/agent-client";
import type {
  AgentToolSet,
  AgentStreamEvent,
  AgentUserPart,
  AgentUserTurn,
  ApprovalPolicy,
  BotSummary,
  SubagentDelegateBot,
} from "@workspace/agent-client";
import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import type { ModelEffort } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import type { ModelRef } from "@workspace/shared/model";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import type { ToolApprovalAnswer } from "../blocks/chain-of-turn";
import { ContextOccupancy } from "../blocks/token-context";
import { Button } from "../components/button";
import { ButtonGroup } from "../components/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/dropdown-menu";
import { toastManager } from "../components/toast";
import { useAgentSession } from "../hooks/use-agent-session";
import type { SubmitMode } from "../hooks/use-agent-session";
import { useReadMark } from "../hooks/use-read-mark";
import { DEFAULT_LANG, isLang } from "../i18n";
import {
  backgroundActivityCounts,
  emptyBackgroundActivities,
  groupBackgroundActivitiesByKind,
} from "../lib/background-activity";
import { client, queryClient } from "../lib/orpc";
import { takeComposerFocusRequest } from "../lib/composer-focus";
import { contextUsedTokens } from "../lib/context-used-tokens";
import {
  orpcSessionTransport,
  sessionTranscriptQueryKey,
} from "../lib/session-orpc-transport";
import { buildSessionOutline } from "../lib/session-outline";
import type { SessionOutlineSection } from "../lib/session-outline";
import { cn } from "../lib/utils";
import { ActivityDock } from "./background-activity/activity-dock";
import { BackgroundActivityProvider } from "./background-activity/context";
import type { BackgroundActivityValue } from "./background-activity/context";
import { useBackgroundActivityControls } from "./background-activity/use-activity-actions";
import {
  Composer,
  ComposerAddAttachments,
  ComposerAttachments,
  ComposerButton,
  ComposerEditor,
  ComposerFooter,
  ComposerStop,
  ComposerSubmit,
  ComposerTools,
  useComposerDraft,
} from "./composer";
import type { AgentCommand, ComposerQuestion } from "./composer";
import { findSubagentIdentity } from "../lib/subagent-call";
import { InboxDock } from "./inbox-dock";
import { FileLinkProvider } from "./markdown-link";
import type { FileOpenTarget } from "./markdown-link";
import { parseBtwPrompt, parseLeadingCommand } from "./prompt-tag";
import {
  findPendingQuestionnaire,
  QuestionnaireComposer,
} from "./questionnaire";
import type { QuestionnairePlacement } from "./questionnaire";
import { SESSION_COLUMN } from "./session-column";
import { TitleBar } from "./title-bar";
import { Transcript } from "./transcript/transcript";
import type { TranscriptEmpty } from "./transcript/transcript";

/** Which page owns the body around this conversation. */
export type ConversationMode = "main" | "side";

export type ConversationProps = {
  /** The persisted session; absent while the session list shows a draft. */
  sessionId: string | undefined;
  /**
   * The id the client keys on.
   *
   * A draft has no row yet, so the page mints one and keeps it for the life of
   * the screen. Every other conversation uses its session id.
   */
  sessionKey: string;
  bot?: BotSummary | null;
  botId: string;
  /** The model a new turn uses; absent until one is chosen. */
  model: ModelRef | undefined;
  modelEffort?: ModelEffort | undefined;
  /** The project a new turn writes to; absent means the row's own value. */
  projectId?: string | null;
  /**
   * The Approval Policy a first turn creates the row with.
   *
   * An existing row keeps its own policy; this matters only for a draft, where
   * the choice has not reached a row yet.
   */
  approvalPolicy?: ApprovalPolicy;
  /** Whether an opaque layer stands between the reader and this record. */
  covered: boolean;
  mode: ConversationMode;
  /** What the record says before its first turn lands. */
  empty: TranscriptEmpty;
  /** The title bar of the page that owns this body. */
  header: React.ReactNode;
  /** The Composer tools the page supplies, such as the model and project selects. */
  composerTools?: React.ReactNode;
  /** The context window of the chosen model, for the occupancy meter. */
  contextWindow: number;
  /** Whether the chosen model takes an image. */
  acceptsImage: boolean;
  /** Extra prompt commands; `/compact` is always one of them. */
  commands?: readonly AgentCommand[];
  questionnairePlacement?: QuestionnairePlacement;
  /** A request for the Composer's focus; every new number is one request. */
  focusRequest?: number;
  /** Forks at one answer. Left out when the page cannot fork. */
  onFork?: (turnId: string) => void;
  /**
   * The subagent the page's address names.
   *
   * The record holds the name and face of the `task` call that started it, so
   * the panel's tab can show them without another request.
   */
  namedSubagentSessionId?: string;
  /** Reports what the record says about the named subagent. */
  onNamedSubagent?: (identity: {
    sessionId: string;
    title?: string;
    delegateBot?: SubagentDelegateBot;
  }) => void;
  /** Starts a Side Session with this prompt. Left out where `/btw` is not allowed. */
  onBtw?: (prompt: { files: ComposerQuestion["files"]; text: string }) => Promise<void>;
  /** Why `/btw` is not available here, when it is not. */
  btwBlocked?: "nested" | "no-host";
  /** Opens a file the record links to. */
  onOpenFile?: (target: FileOpenTarget) => void;
  /** Opens the background activity view of the page. */
  onOpenActivity?: () => void;
  /** Called when a run settles, so lists outside this body can refresh. */
  onSettled?: () => void;
  /** Called the first time a turn is written, so the page can refresh a list. */
  onFirstSend?: () => void;
  /** Refreshes the page's own list after a read mark lands. */
  readMarkRefresh?: () => Promise<unknown>;
  /** Called once the row behind this draft exists on the server. */
  onRowSaved?: () => void;
};

export function Conversation({
  acceptsImage,
  approvalPolicy,
  bot,
  botId,
  btwBlocked,
  commands = [],
  composerTools,
  contextWindow,
  covered,
  empty,
  focusRequest,
  header,
  mode,
  model,
  modelEffort,
  namedSubagentSessionId,
  onBtw,
  onNamedSubagent,
  onFirstSend,
  onFork,
  onOpenActivity,
  onOpenFile,
  onRowSaved,
  onSettled,
  projectId,
  readMarkRefresh,
  questionnairePlacement = "composer",
  sessionId,
  sessionKey,
}: ConversationProps) {
  const { t, i18n } = useTranslation();
  const lang = isLang(i18n.language) ? i18n.language : DEFAULT_LANG;

  const listSessionResourcesQuery = useQuery({
    queryKey: ["listSessionResources", sessionId, botId, projectId],
    queryFn: async () =>
      await client.session.listSessionResources({
        sessionId: sessionId ?? "",
        botId,
        ...(projectId ? { projectId } : {}),
      }),
  });

  // The Draft outlives the Composer: a held questionnaire takes the Composer's
  // place, and the reader's text and Attachments come back when it leaves.
  const composerDraft = useComposerDraft({
    accept: "image/png,image/jpeg,image/webp",
    maxFileSize: 5 * 1024 * 1024,
    onError: console.error,
  });

  // Enter during a run either steers the run or queues the next turn. The
  // choice belongs to the window, so a Side Session reads it and never writes
  // it: its own page owns the setting.
  const [busyMode, setBusyModeState] = React.useState<SubmitMode>(() =>
    localStorage.getItem(LOCAL_STORAGE_KEYS.COMPOSER_BUSY_MODE) === "followup"
      ? "followup"
      : "steering"
  );
  const setBusyMode = React.useCallback(
    (next: SubmitMode) => {
      if (mode === "main") {
        localStorage.setItem(LOCAL_STORAGE_KEYS.COMPOSER_BUSY_MODE, next);
      }
      setBusyModeState(next);
    },
    [mode]
  );

  const [fallbackFocusRequest, setFallbackFocusRequest] = React.useState(0);
  React.useEffect(() => {
    if (covered || !takeComposerFocusRequest()) {
      return;
    }

    setFallbackFocusRequest((request) => request + 1);
  }, [covered]);

  const onEvent = React.useCallback(
    (event: AgentStreamEvent<AgentToolSet>) => {
      if (event.type === "session.title.end" && sessionId) {
        // The generated title replaces the placeholder in every list that names
        // this session, and the header reads the same row.
        void queryClient.invalidateQueries({ queryKey: ["getSession", sessionId] });
        onSettled?.();
      }
    },
    [onSettled, sessionId]
  );

  const {
    turns,
    turnSummaries,
    unloadedMetrics,
    subagentStatuses,
    turnSteps,
    hasMoreTurns,
    loadingOlderTurns,
    pendingMessages,
    activities,
    hasLoadedActivities,
    hydrated,
    loadOlderTurns,
    loadTurnSteps,
    refreshActivities,
    stopSubagent,
    killJob,
    cancelTimer,
    openJobOutput,
    submit,
    sendPending,
    cancelPending,
    clearPending,
    error: sessionError,
    status,
    stop,
    addToolApprovalResponse,
  } = useAgentSession({
    id: sessionKey,
    transport: orpcSessionTransport,
    hydrate: sessionId !== undefined,
    onEvent,
  });

  const activityControls = useBackgroundActivityControls({
    cancelTimer,
    killJob,
    stopSubagent,
  });
  const activitySnapshot = React.useMemo(
    () => activities ?? emptyBackgroundActivities(),
    [activities]
  );
  const refreshActivity = React.useCallback(() => {
    void refreshActivities();
  }, [refreshActivities]);
  const activityValue = React.useMemo<BackgroundActivityValue>(
    () => ({
      activities,
      controls: activityControls,
      counts: backgroundActivityCounts(activitySnapshot),
      groups: groupBackgroundActivitiesByKind(activitySnapshot),
      loaded: hasLoadedActivities,
      openJobOutput,
      openPanel: onOpenActivity ?? (() => undefined),
      refresh: refreshActivity,
    }),
    [
      activities,
      activityControls,
      activitySnapshot,
      hasLoadedActivities,
      onOpenActivity,
      openJobOutput,
      refreshActivity,
    ]
  );

  // A held questionnaire whose form belongs in the Composer's slot. Reading it
  // from the transcript rather than from the last event keeps the placement
  // honest across reloads and resumptions.
  const pendingQuestionnaire = React.useMemo(
    () =>
      questionnairePlacement !== "composer"
        ? undefined
        : findPendingQuestionnaire(turns),
    [turns, questionnairePlacement]
  );

  useReadMark({
    covered,
    hydrated,
    ...(readMarkRefresh === undefined ? {} : { refresh: readMarkRefresh }),
    sessionId,
    status,
  });

  // Invalidate the transcript and let the page refresh its lists when a run
  // settles, so a later mount hydrates from fresh persisted turns.
  const previousStatus = React.useRef(status);

  React.useEffect(() => {
    const previous = previousStatus.current;
    previousStatus.current = status;

    const wasRunning = previous === "submitted" || previous === "streaming";

    // Only a settle counts: `submitted → streaming` is the start of a run.
    if (!wasRunning || status === "streaming") {
      return;
    }

    if (sessionId) {
      void queryClient.invalidateQueries({
        queryKey: sessionTranscriptQueryKey(sessionId),
      });
    }

    onSettled?.();
  }, [onSettled, sessionId, status]);

  const finalError =
    sessionError ?? turns.findLast((turn) => turn.status === "error")?.error;

  // The outline compresses the record into one section per question. The answer
  // text changes while it streams, so the cache is keyed by turn ids, statuses,
  // and language, and it rebuilds once an answer settles.
  const outlineCacheRef = React.useRef<{
    key: string;
    sections: SessionOutlineSection[];
  }>({ key: "", sections: [] });

  const outlineSections = React.useMemo(() => {
    const key = `${lang}|${turns
      .map((turn) => `${turn.id}:${turn.type}:${turn.status}`)
      .join("|")}`;

    if (outlineCacheRef.current.key === key) {
      return outlineCacheRef.current.sections;
    }

    const sections = buildSessionOutline(turns, Date.now(), lang);

    outlineCacheRef.current = { key, sections };
    return sections;
  }, [turns, lang]);

  // Every user turn is a scroll anchor; a section is a subset of them.
  const outlineAnchors = React.useMemo(
    () => turns.filter((turn) => turn.type === "user").map((turn) => turn.id),
    [turns]
  );

  const hasOutline = outlineSections.length > 0;

  // The record names any subagent the address points at. The tab label and face
  // change only when that name does, so the page is not rebuilt on every token.
  const namedSubagentIdentity = React.useMemo(
    () =>
      namedSubagentSessionId === undefined
        ? undefined
        : findSubagentIdentity(turns, namedSubagentSessionId),
    [namedSubagentSessionId, turns]
  );
  const namedSubagentKey = [
    namedSubagentSessionId ?? "",
    namedSubagentIdentity?.title ?? "",
    namedSubagentIdentity?.delegateBot?.id ?? "",
  ].join("|");
  const onNamedSubagentRef = React.useRef(onNamedSubagent);
  onNamedSubagentRef.current = onNamedSubagent;

  React.useEffect(() => {
    if (namedSubagentSessionId === undefined) {
      return;
    }

    onNamedSubagentRef.current?.({
      sessionId: namedSubagentSessionId,
      ...(namedSubagentIdentity?.title === undefined
        ? {}
        : { title: namedSubagentIdentity.title }),
      ...(namedSubagentIdentity?.delegateBot === undefined
        ? {}
        : { delegateBot: namedSubagentIdentity.delegateBot }),
    });
    // The key holds every fact the identity can change, so an identical record
    // does not rebuild the page's tab state.
  }, [namedSubagentKey, namedSubagentSessionId, namedSubagentIdentity]);

  const contextTokens = React.useMemo(() => contextUsedTokens(turns), [turns]);

  // The breakdown is derived from the record, so it is refetched when the last
  // turn settles rather than on every streamed part.
  const breakdownRevision = React.useMemo(() => {
    const last = turns.at(-1);
    if (last === undefined) {
      return "empty";
    }

    return `${last.id}:${last.status}:${last.content.length}`;
  }, [turns]);

  const sessionMetrics = React.useMemo(
    () => sessionMetricsOf(unloadedMetrics, turns),
    [turns, unloadedMetrics]
  );

  const isGenerating = status === "submitted" || status === "streaming";
  const submitLabel = isGenerating
    ? busyMode === "steering"
      ? t("composer.send.steering")
      : t("composer.send.followup")
    : t("composer.send.default");

  const promptCommands: AgentCommand[] = [
    {
      description: t("compaction.command.description"),
      id: "compact",
      name: "compact",
      type: "command",
    },
    ...(onBtw === undefined
      ? []
      : [
          {
            description: t("sideSession.command.description"),
            id: "btw",
            name: "btw",
            type: "command" as const,
          },
        ]),
    ...commands,
  ];

  /**
   * Trigger one compaction.
   *
   * The server only starts it: the summary runs behind the page that already
   * holds the event stream, and the compaction turn lands in the record.
   */
  const handleCompact = async (compactModel: ModelRef): Promise<void> => {
    if (!sessionId) {
      toastManager.add({
        description: t("compaction.noSession"),
        title: t("compaction.failed"),
        type: "error",
      });
      return;
    }

    try {
      await client.session.compactSession({
        model: compactModel,
        sessionId,
      });
    } catch (error) {
      toastManager.add({
        description: getErrorMessage(error),
        title: t("compaction.failed"),
        type: "error",
      });
      return;
    }

    void queryClient.invalidateQueries({
      queryKey: sessionTranscriptQueryKey(sessionId),
    });
    void queryClient.invalidateQueries({
      queryKey: ["getSession", sessionId],
    });
  };

  const handleSubmit = async (question: ComposerQuestion) => {
    if (!model) {
      return;
    }

    const command = parseLeadingCommand(question.text);
    if (command?.id === "compact") {
      const rest = question.text
        .replace(/^\[@[^\]]+\]\(command:\/\/[^)]+\)/u, "")
        .trim();
      if (rest.length > 0 || question.files.length > 0) {
        toastManager.add({
          description: t("compaction.commandOnly"),
          title: t("compaction.failed"),
          type: "error",
        });
        return;
      }

      void handleCompact(model);
      return;
    }

    // `/btw` starts a Side Session and sends the rest as its first prompt. The
    // prompt may come from the command menu or from raw leading text.
    const btwText = parseBtwPrompt(question.text);
    if (btwText !== undefined && onBtw === undefined) {
      // A Side Session is already one level beside a real session, and a draft
      // has no session to sit beside. The command is not available here, and
      // sending it as text would only give the model an instruction nobody
      // wrote.
      toastManager.add({
        description: t(
          btwBlocked === "no-host"
            ? "sideSession.command.blocked.noHost"
            : "sideSession.command.blocked.nested"
        ),
        title: t("sideSession.failed"),
        type: "error",
      });
      return;
    }

    if (btwText !== undefined && onBtw !== undefined) {
      if (btwText.length === 0 && question.files.length === 0) {
        toastManager.add({
          description: t("sideSession.command.empty"),
          title: t("sideSession.failed"),
          type: "error",
        });
        return;
      }

      try {
        await onBtw({ files: question.files, text: btwText });
      } catch (error) {
        toastManager.add({
          description: getErrorMessage(error),
          title: t("sideSession.failed"),
          type: "error",
        });
        throw error;
      }
      return;
    }

    const parts: AgentUserPart[] = [];
    if (question.files.length) {
      parts.push(
        ...question.files.map((file) => ({
          filename: file.filename,
          mediaType: file.mediaType,
          type: "file" as const,
          url: file.url,
        }))
      );
    }
    parts.push({
      type: "text",
      text: question.text,
      createdAt: Date.now(),
    });

    // A user turn wraps exactly one user step, and the two are separate levels
    // with separate ids.
    const turn: AgentUserTurn = {
      id: generateTurnId(),
      type: "user",
      createdAt: Date.now(),
      status: "done",
      content: [
        {
          id: generateStepId(),
          type: "user",
          createdAt: Date.now(),
          status: "done",
          content: parts,
        },
      ],
    };

    const isFirstTurn = turns.length === 0;

    try {
      await submit({
        turn,
        mode: isGenerating ? busyMode : undefined,
        payload: {
          model,
          modelEffort,
          botId,
          projectId,
          approvalPolicy,
        },
      });
      onRowSaved?.();
      if (isFirstTurn) {
        onFirstSend?.();
      }
    } catch (error) {
      toastManager.add({
        description: getErrorMessage(error),
        title: t("requestFailed"),
        type: "error",
      });
      throw error;
    }
  };

  const reportQueueError = (error: unknown) => {
    toastManager.add({
      description: getErrorMessage(error),
      title: t("requestFailed"),
      type: "error",
    });
  };

  const handleQueueSend = () => {
    void sendPending().catch(reportQueueError);
  };

  const handleQueueCancel = (itemId: string) => {
    void cancelPending(itemId).catch(reportQueueError);
  };

  const handleQueueClear = () => {
    void clearPending().catch(reportQueueError);
  };

  const handleRespondToolApproval = React.useCallback(
    (approvalId: string, approved: boolean, answer?: ToolApprovalAnswer) => {
      if (!model) {
        return;
      }

      void addToolApprovalResponse({
        approvalId,
        approved,
        reason: answer?.reason,
        data: answer?.data,
        payload: {
          model,
          modelEffort,
          projectId,
        },
      });
    },
    [addToolApprovalResponse, model, modelEffort, projectId]
  );

  const handleLoadOlderTurns = React.useCallback(() => {
    void loadOlderTurns().catch((error: unknown) => {
      toastManager.add({
        description: getErrorMessage(error),
        title: t("requestFailed"),
        type: "error",
      });
    });
  }, [loadOlderTurns, t]);

  if (!hydrated) {
    return null;
  }

  return (
    <FileLinkProvider openFile={onOpenFile ?? (() => undefined)}>
      <BackgroundActivityProvider value={activityValue}>
        <div className="relative h-full">
          <div className="@container flex h-full min-w-0 flex-col">
            <TitleBar className="sticky top-0 flex h-12 items-center gap-2 px-4">
              {header}
            </TitleBar>
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
              <div className="min-h-0 flex-1">
                <Transcript
                  bot={bot}
                  empty={empty}
                  error={finalError}
                  hasMoreTurns={hasMoreTurns}
                  loadingOlderTurns={loadingOlderTurns}
                  {...(onFork === undefined ? {} : { onFork })}
                  onLoadOlderTurns={
                    sessionId === undefined ? undefined : handleLoadOlderTurns
                  }
                  onLoadTurnSteps={loadTurnSteps}
                  onRespondToolApproval={handleRespondToolApproval}
                  outline={
                    hasOutline
                      ? {
                          anchors: outlineAnchors,
                          sections: outlineSections,
                        }
                      : undefined
                  }
                  questionnairePlacement={questionnairePlacement}
                  subagentStatuses={subagentStatuses}
                  turnSteps={turnSteps}
                  turnSummaries={turnSummaries}
                  turns={turns}
                />
              </div>

              <div className="sticky bottom-0 z-1 w-full">
                <div className="px-[var(--scrollbar-size)]">
                  <div
                    className={cn(SESSION_COLUMN, "gap-2 border-t-0 pt-1 pb-4")}
                  >
                    <InboxDock
                      busy={isGenerating}
                      messages={pendingMessages}
                      onCancel={handleQueueCancel}
                      onClear={handleQueueClear}
                      onSend={handleQueueSend}
                    />
                    <ActivityDock />
                    {pendingQuestionnaire ? (
                      <QuestionnaireComposer
                        onRespond={handleRespondToolApproval}
                        part={pendingQuestionnaire}
                      />
                    ) : (
                      <Composer
                        canSubmit={Boolean(model)}
                        draft={composerDraft}
                        multiple
                        onSubmit={handleSubmit}
                      >
                        <ComposerAttachments />
                        <ComposerEditor
                          commands={promptCommands}
                          focusRequest={focusRequest ?? fallbackFocusRequest}
                          skills={
                            listSessionResourcesQuery.data?.skills.map((e) => ({
                              ...e,
                              type: "skill",
                            })) || []
                          }
                        />
                        <ComposerFooter>
                          <ComposerTools className="flex-wrap gap-0">
                            <DropdownMenu>
                              <DropdownMenuTrigger render={<ComposerButton />}>
                                <PlusIcon className="size-4" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent
                                align="start"
                                className="min-w-max"
                              >
                                <ComposerAddAttachments
                                  disabled={!acceptsImage}
                                />
                              </DropdownMenuContent>
                            </DropdownMenu>
                            {composerTools}
                          </ComposerTools>
                          <div className="flex items-center gap-2">
                            {isGenerating && (
                              <ButtonGroup>
                                <Button
                                  onClick={() => setBusyMode("steering")}
                                  size="xs"
                                  type="button"
                                  variant={
                                    busyMode === "steering"
                                      ? "secondary"
                                      : "ghost"
                                  }
                                >
                                  {t("composer.mode.steering")}
                                </Button>
                                <Button
                                  onClick={() => setBusyMode("followup")}
                                  size="xs"
                                  type="button"
                                  variant={
                                    busyMode === "followup"
                                      ? "secondary"
                                      : "ghost"
                                  }
                                >
                                  {t("composer.mode.followup")}
                                </Button>
                              </ButtonGroup>
                            )}
                            <ContextOccupancy
                              compactDisabled={
                                isGenerating ||
                                sessionId === undefined ||
                                turns.length === 0
                              }
                              maxTokens={contextWindow}
                              metrics={sessionMetrics}
                              {...(model === undefined
                                ? {}
                                : {
                                    onCompact: () => {
                                      void handleCompact(model);
                                    },
                                  })}
                              revisionKey={breakdownRevision}
                              sessionId={sessionId}
                              turns={turns}
                              unloadedTurnCount={
                                unloadedMetrics?.turnCount ?? 0
                              }
                              usedTokens={contextTokens}
                            />
                            {isGenerating && (
                              <div className="flex items-center">
                                <ComposerStop onStop={() => void stop()} />
                                <DropdownMenu>
                                  <DropdownMenuTrigger
                                    render={
                                      <Button
                                        aria-label={t("composer.stop.options")}
                                        className="-ml-px rounded-l-none"
                                        size="icon-sm"
                                        type="button"
                                        variant="outline"
                                      />
                                    }
                                  >
                                    <ChevronDownIcon className="size-4" />
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    <DropdownMenuItem
                                      onClick={() => void stop()}
                                    >
                                      {t("composer.stop.everything")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onClick={() =>
                                        void stop({ keepSubagents: true })
                                      }
                                    >
                                      {t("composer.stop.replyOnly")}
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            )}
                            <ComposerSubmit
                              label={submitLabel}
                              status={status}
                            />
                          </div>
                        </ComposerFooter>
                      </Composer>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </BackgroundActivityProvider>
    </FileLinkProvider>
  );
}
