/**
 * The interactive body of a session: its record, what runs behind it, and the
 * Composer that writes the next turn.
 *
 * One body serves both a top-level session and a Side Session. They differ only
 * in what the page around them supplies: the host's Model and effort, the
 * selects the Composer carries, and which page opens when a file link is
 * clicked. Keeping one body keeps the two from drifting.
 */
import { useQuery } from "@tanstack/react-query";
import {
  generateStepId,
  generateTurnId,
  sessionMetricsOf,
  TITLE_PART_KIND,
  TITLE_PLUGIN_ID,
} from "@workspace/agent-client";
import type {
  AgentToolSet,
  AgentStreamEvent,
  AgentUserPart,
  AgentUserTurn,
  AllowRule,
  AllowRuleScope,
  ApprovalPolicy,
  BotSummary,
  SubagentDelegateBot,
  SubagentApprovalOutcome,
} from "@workspace/agent-client";
import { LOCAL_STORAGE_KEYS } from "@workspace/shared/constants";
import type { ModelEffort } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import type { ModelRef } from "@workspace/shared/model";
import * as React from "react";
import { useTranslation } from "react-i18next";

import type { ToolApprovalAnswer } from "../blocks/chain-of-turn";
import { SidebarTriggerSlot, useSidebar } from "../components/sidebar";
import { toast } from "../components/toast";
import type { SubagentApprovalRequest } from "../lib/session-client";
import { useAgentSession } from "../hooks/use-agent-session";
import type { SubmitMode } from "../hooks/use-agent-session";
import { useReadMark } from "../hooks/use-read-mark";
import { useSubagentOpener } from "./subagent-open";
import { DEFAULT_LANG, isLang } from "../i18n";
import {
  backgroundActivityCounts,
  emptyBackgroundActivities,
  groupBackgroundActivitiesByKind,
} from "../lib/background-activity";
import { client, queryClient } from "../lib/orpc";
import { takeComposerFocusRequest } from "../lib/composer-focus";
import { contextUsedTokens } from "../lib/context-used-tokens";
import { isDesktopShell } from "../lib/desktop";
import {
  orpcSessionTransport,
  sessionTranscriptQueryKey,
} from "../lib/session-orpc-transport";
import { buildSessionOutline } from "../lib/session-outline";
import type { SessionOutlineSection } from "../lib/session-outline";
import type { ModelOption } from "../lib/models";
import { cn } from "../lib/utils";
import type { ProjectSummary } from "./project-dialog";
import type { BackgroundActivityValue } from "./background-activity/context";
import { useBackgroundActivityControls } from "./background-activity/use-activity-actions";
import { useComposerDraft } from "./composer";
import type { AgentCommand, ComposerQuestion } from "./composer";
import { findSubagentIdentity } from "../lib/subagent-call";
import { FileLinkProvider } from "./markdown-link";
import type { FileOpenTarget } from "./markdown-link";
import { parseBtwPrompt, parseLeadingCommand } from "./prompt-tag";
import { findPendingQuestionnaire } from "./questionnaire";
import type { QuestionnairePlacement } from "./questionnaire";
import { SessionComposer } from "./session-composer";
import { TitleBar } from "./title-bar";
import { Transcript } from "./transcript/transcript";
import type { TranscriptEmpty } from "./transcript/transcript";

/** Which page owns the body around this conversation. */
export type ConversationMode = "main" | "side";

/** The Composer controls that only a top-level session carries. */
export type ConversationConfiguration = {
  /** Active Allow Rules on this session. */
  readonly allowRules?: readonly AllowRule[];
  /** The Approval Policy a new turn runs with. */
  readonly approvalPolicy: ApprovalPolicy;
  /** The Bot's Model that settings no longer resolve, when there is one. */
  readonly missingModel?: ModelRef;
  /** Every Model the reader can pick. */
  readonly models: ModelOption[];
  readonly onAllowRulesChange?: (rules: AllowRule[]) => void;
  readonly onApprovalPolicyChange: (policy: ApprovalPolicy) => void;
  readonly onConfigureModel: () => void;
  readonly onModelChange: (model: ModelRef) => void;
  readonly onModelEffortChange: (effort: ModelEffort) => void;
  readonly onProjectChange: (projectId: string | undefined) => void;
  /** The project a new turn writes to. */
  readonly projectId?: string;
  /** A session keeps the project it was created in. */
  readonly projectLocked: boolean;
  /** Every project the reader can pick. */
  readonly projects: ProjectSummary[];
};

/**
 * What a Side Session's Composer carries: no selections, because it follows its
 * host.
 */
const SIDE_CONFIGURATION: ConversationConfiguration = {
  approvalPolicy: "edit",
  models: [],
  onApprovalPolicyChange: () => undefined,
  onConfigureModel: () => undefined,
  onModelChange: () => undefined,
  onModelEffortChange: () => undefined,
  onProjectChange: () => undefined,
  projectLocked: true,
  projects: [],
};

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
  /**
   * The Composer controls the page supplies.
   *
   * Absent means a Side Session, which follows its host and has nothing to
   * pick.
   */
  configuration?: ConversationConfiguration;
  /**
   * The project a new turn writes to; absent means the row's own value, and
   * `null` detaches it.
   */
  projectId?: string | null;
  /** Whether an opaque layer stands between the reader and this record. */
  covered: boolean;
  mode: ConversationMode;
  /** What the record says before its first turn lands. */
  empty: TranscriptEmpty;
  /** The title bar of the page that owns this body. */
  header: React.ReactNode;
  /** The context window of the chosen model, for the occupancy meter. */
  contextWindow: number;
  /** Whether the chosen Model takes an image. */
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
  /** Opens a presented Artifact in the session workbench panel. */
  onOpenArtifact?: (target: {
    readonly artifactId: string;
    readonly revisionNumber?: number;
  }) => void;
  /** Opens the background activity view of the page. */
  onOpenActivity?: () => void;
  /**
   * Reports the background activity this body holds.
   *
   * A page that draws the panel keeps one provider around both surfaces, and
   * the panel is outside this body; the report is what lets it read the same
   * snapshot.
   */
  onActivity?: (value: BackgroundActivityValue) => void;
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
  bot,
  botId,
  btwBlocked,
  commands = [],
  configuration: suppliedConfiguration,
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
  onActivity,
  onFirstSend,
  onFork,
  onOpenActivity,
  onOpenArtifact,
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
  const { state: sidebarState } = useSidebar();
  const isMainConversation = mode === "main";
  const sidebarCollapsed = sidebarState === "collapsed";
  const clearsWindowControls =
    isMainConversation && isDesktopShell && sidebarCollapsed;
  const showsSidebarTrigger =
    isMainConversation && (!isDesktopShell || sidebarCollapsed);
  const lang = isLang(i18n.language) ? i18n.language : DEFAULT_LANG;
  const configuration = suppliedConfiguration ?? SIDE_CONFIGURATION;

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
      const isTitleEnd =
        event.type === "session.title.end" ||
        (event.type === "extension.part.end" &&
          event.pluginId === TITLE_PLUGIN_ID &&
          event.kind === TITLE_PART_KIND);
      if (isTitleEnd && sessionId) {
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
    respondSubagentApproval,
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

  const invalidateRuleTargets = React.useCallback(
    (scope?: AllowRuleScope) => {
      if (!scope) {
        return;
      }
      if (sessionId) {
        void queryClient.invalidateQueries({
          queryKey: ["getSession", sessionId],
        });
      }
      if (scope === "project") {
        void queryClient.invalidateQueries({ queryKey: ["list_projects"] });
      }
      if (scope === "bot") {
        void queryClient.invalidateQueries({ queryKey: ["list_bots"] });
        void queryClient.invalidateQueries({ queryKey: ["bot", botId] });
      }
    },
    [botId, sessionId]
  );

  const subagentOpener = useSubagentOpener();
  /*
   * This identity must not change on every render. `useBackgroundActivityControls`
   * memoizes its controls against the ports it receives, the value memoizes
   * against those controls, and an effect reports the value up on every change.
   * A fresh function here makes the report fire on each render, the caller sets
   * state, and the tree re-renders without end.
   */
  const handleRespondSubagentApproval = React.useCallback(
    async (input: SubagentApprovalRequest): Promise<SubagentApprovalOutcome> => {
      const outcome = await respondSubagentApproval(input);
      invalidateRuleTargets(input.allowRuleScope);

      return outcome;
    },
    [invalidateRuleTargets, respondSubagentApproval]
  );
  const activityControls = useBackgroundActivityControls({
    cancelTimer,
    killJob,
    respondSubagentApproval: handleRespondSubagentApproval,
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
      selectSubagent: subagentOpener.select,
    }),
    [
      activities,
      activityControls,
      activitySnapshot,
      hasLoadedActivities,
      onOpenActivity,
      openJobOutput,
      refreshActivity,
      subagentOpener.select,
    ]
  );

  React.useEffect(() => {
    onActivity?.(activityValue);
  }, [activityValue, onActivity]);

  const artifactCount = React.useMemo(() => {
    let count = 0;
    for (const turn of turns) {
      if (turn.type !== "assistant") {
        continue;
      }
      for (const step of turn.content) {
        if (step.type !== "assistant") {
          continue;
        }
        for (const part of step.content) {
          if (
            part.type === "tool-present-artifact" &&
            part.state === "output-available" &&
            part.output.code === "ok"
          ) {
            count += 1;
          }
        }
      }
    }
    return count;
  }, [turns]);

  React.useEffect(() => {
    if (sessionId && artifactCount > 0) {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["artifacts", sessionId] }),
        queryClient.invalidateQueries({ queryKey: ["artifact-detail"] }),
      ]);
    }
  }, [artifactCount, sessionId]);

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
      toast.error(t("compaction.failed"), {
        description: t("compaction.noSession"),
      });
      return;
    }

    try {
      await client.session.compactSession({
        model: compactModel,
        sessionId,
      });
    } catch (error) {
      toast.error(t("compaction.failed"), {
        description: getErrorMessage(error),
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

  const handleSubmit = async (
    question: ComposerQuestion,
    mode?: SubmitMode
  ) => {
    if (!model) {
      return;
    }

    const command = parseLeadingCommand(question.text);
    if (command?.id === "compact") {
      const rest = question.text
        .replace(/^\[@[^\]]+\]\(command:\/\/[^)]+\)/u, "")
        .trim();
      if (rest.length > 0 || question.files.length > 0) {
        toast.error(t("compaction.failed"), {
          description: t("compaction.commandOnly"),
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
      toast.error(t("sideSession.failed"), {
        description: t(
          btwBlocked === "no-host"
            ? "sideSession.command.blocked.noHost"
            : "sideSession.command.blocked.nested"
        ),
      });
      return;
    }

    if (btwText !== undefined && onBtw !== undefined) {
      if (btwText.length === 0 && question.files.length === 0) {
        toast.error(t("sideSession.failed"), {
          description: t("sideSession.command.empty"),
        });
        return;
      }

      try {
        await onBtw({ files: question.files, text: btwText });
      } catch (error) {
        toast.error(t("sideSession.failed"), {
          description: getErrorMessage(error),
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
        mode: mode ?? (isGenerating ? busyMode : undefined),
        payload: {
          model,
          modelEffort,
          botId,
          projectId,
          approvalPolicy: configuration.approvalPolicy,
        },
      });
      onRowSaved?.();
      if (isFirstTurn) {
        onFirstSend?.();
      }
    } catch (error) {
      toast.error(t("requestFailed"), {
        description: getErrorMessage(error),
      });
      throw error;
    }
  };

  const reportQueueError = (error: unknown) => {
    toast.error(t("requestFailed"), {
      description: getErrorMessage(error),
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
        ...(answer?.allowRuleScope === undefined
          ? {}
          : { allowRuleScope: answer.allowRuleScope }),
        data: answer?.data,
        payload: {
          model,
          modelEffort,
          projectId,
        },
      }).then(() => {
        invalidateRuleTargets(answer?.allowRuleScope);
      });
    },
    [
      addToolApprovalResponse,
      invalidateRuleTargets,
      model,
      modelEffort,
      projectId,
    ]
  );

  const handleLoadOlderTurns = React.useCallback(() => {
    void loadOlderTurns().catch((error: unknown) => {
      toast.error(t("requestFailed"), {
        description: getErrorMessage(error),
      });
    });
  }, [loadOlderTurns, t]);

  if (!hydrated) {
    return null;
  }

  return (
    <FileLinkProvider openFile={onOpenFile ?? (() => undefined)}>
      <div className="relative h-full">
          <div className="@container flex h-full min-w-0 flex-col">
            <TitleBar
              className={cn(
                "sticky top-0 flex h-12 items-center gap-2 px-4 motion-safe:transition-[padding-left] motion-safe:ease-[cubic-bezier(0.23,1,0.32,1)]",
                clearsWindowControls
                  ? "pl-20 motion-safe:duration-[200ms]"
                  : "motion-safe:duration-[250ms]"
              )}
            >
              <SidebarTriggerSlot shown={showsSidebarTrigger} />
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
                  {...(onOpenArtifact === undefined ? {} : { onOpenArtifact })}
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
                  {...(sessionId === undefined ? {} : { sessionId })}
                  subagentStatuses={subagentStatuses}
                  turnSteps={turnSteps}
                  turnSummaries={turnSummaries}
                  turns={turns}
                />
              </div>

              <div className="sticky bottom-0 z-1 w-full">
                <SessionComposer
                  acceptsImage={acceptsImage}
                  activity={activityValue}
                  allowRules={configuration.allowRules}
                  approvalPolicy={configuration.approvalPolicy}
                  commands={promptCommands}
                  compactDisabled={
                    isGenerating || sessionId === undefined || turns.length === 0
                  }
                  draft={composerDraft}
                  focusRequest={focusRequest ?? fallbackFocusRequest}
                  maxTokens={contextWindow}
                  metrics={sessionMetrics}
                  missingModel={configuration.missingModel}
                  model={model}
                  modelEffort={modelEffort}
                  models={configuration.models}
                  onAllowRulesChange={configuration.onAllowRulesChange}
                  onApprovalPolicyChange={configuration.onApprovalPolicyChange}
                  onBusyModeChange={setBusyMode}
                  {...(model === undefined
                    ? {}
                    : {
                        onCompact: () => {
                          void handleCompact(model);
                        },
                      })}
                  onConfigureModel={configuration.onConfigureModel}
                  onModelChange={configuration.onModelChange}
                  onModelEffortChange={configuration.onModelEffortChange}
                  onProjectChange={configuration.onProjectChange}
                  onQueueCancel={handleQueueCancel}
                  onQueueClear={handleQueueClear}
                  onQueueSend={handleQueueSend}
                  onRespond={handleRespondToolApproval}
                  onSubmit={handleSubmit}
                  onStop={() => void stop()}
                  onStopReplyOnly={() => void stop({ keepSubagents: true })}
                  pendingMessages={pendingMessages}
                  pendingQuestionnaire={pendingQuestionnaire}
                  projectId={configuration.projectId}
                  projectLocked={configuration.projectLocked}
                  projects={configuration.projects}
                  revisionKey={breakdownRevision}
                  sessionId={sessionId}
                  showConfiguration={mode === "main"}
                  skills={
                    listSessionResourcesQuery.data?.skills.map((entry) => ({
                      ...entry,
                      type: "skill" as const,
                    })) ?? []
                  }
                  status={status}
                  turns={turns}
                  unloadedTurnCount={unloadedMetrics?.turnCount ?? 0}
                  usedTokens={contextTokens}
                />
              </div>
            </div>
          </div>
        </div>
    </FileLinkProvider>
  );
}
