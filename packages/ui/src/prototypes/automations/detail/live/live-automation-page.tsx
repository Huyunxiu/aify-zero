import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
/**
 * The live Automation subpage.
 *
 * The subpage owns the Settings and Run history tabs. On the Run history tab
 * the selected run opens in a separate Session Island beside it, so the real
 * Session keeps its own surface while the Automation page stays in place.
 */
import type {
  Automation,
  AutomationSessionSummary,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { automationName } from "@workspace/ui/blocks/automations/automation-format";
import { Island, IslandGroup, IslandHandle } from "@workspace/ui/blocks/island";
import { Session } from "@workspace/ui/blocks/session";
import {
  STATUS_LABEL_KEYS,
  SessionStatus,
} from "@workspace/ui/blocks/session-status";
import { Button } from "@workspace/ui/components/button";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  PlayIcon,
  PlusIcon,
} from "@workspace/ui/icons";
import { AUTOMATION_QUERY_KEYS } from "@workspace/ui/lib/automation-queries";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ReviewBadge } from "../../prototype-shared";
import { formatRunTime, formatSchedule, useDetailCopy } from "../copy";
import { LiveAutomationForm } from "./live-automation-form";

const WIDE_MIN_WIDTH = 1120;
const EDIT_FORM_ID = "live-automation-form";

const RUN_NOW_NOTICES = {
  "no-model": { description: "automations.runNoModel", type: "error" },
  "previous-run-active": {
    description: "automations.runSkipped",
    type: "info",
  },
  started: { description: "automations.runStarted", type: "success" },
} as const;

type Tab = "runs" | "settings";

function useIsWide(): boolean {
  const query = `(min-width: ${WIDE_MIN_WIDTH}px)`;
  const [wide, setWide] = React.useState(
    () => window.matchMedia(query).matches
  );

  React.useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = (): void => {
      setWide(media.matches);
    };

    setWide(media.matches);
    media.addEventListener("change", onChange);

    return () => {
      media.removeEventListener("change", onChange);
    };
  }, [query]);

  return wide;
}

function SinglePane({ children }: { readonly children: React.ReactNode }) {
  return (
    <IslandGroup orientation="horizontal">
      <Island className="overflow-hidden" defaultSize="100%">
        {children}
      </Island>
    </IslandGroup>
  );
}

function TabButton({
  active,
  children,
  onClick,
}: {
  readonly active: boolean;
  readonly children: React.ReactNode;
  readonly onClick: () => void;
}) {
  return (
    <button
      aria-selected={active}
      className={cn(
        "-mb-px flex items-center gap-1.5 border-b-2 px-0.5 py-2.5 font-medium text-sm transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
        active
          ? "border-foreground text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground"
      )}
      onClick={onClick}
      role="tab"
      type="button"
    >
      {children}
    </button>
  );
}

/**
 * The complete Session view of one run.
 *
 * The Session is mounted keyed by its id, so a new run gets a fresh stream
 * and Composer draft.
 */
function LiveSessionPane({ sessionId }: { readonly sessionId: string }) {
  return (
    <div className="relative min-h-0 flex-1">
      <div className="absolute inset-0">
        <Session covered={false} key={sessionId} sessionId={sessionId} />
      </div>
    </div>
  );
}

function LiveEmptyPane() {
  const copy = useDetailCopy();

  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 text-center">
      <span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
        <CalendarClockIcon className="size-4" />
      </span>
      <p className="font-medium text-sm">{copy.noRuns}</p>
      <p className="max-w-60 text-muted-foreground text-xs">
        {copy.noRunsHint}
      </p>
    </div>
  );
}

function LiveRunsList({
  now,
  onSelect,
  runs,
  selectedRunId,
}: {
  readonly now: number;
  readonly onSelect: (runId: string) => void;
  readonly runs: readonly AutomationSessionSummary[];
  readonly selectedRunId: string | null;
}) {
  const { i18n, t } = useTranslation();

  if (runs.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <LiveEmptyRuns />
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-0.5 px-2 pt-1 pb-3">
        {runs.map((run) => {
          const selected = run.id === selectedRunId;
          const attention = run.status === "wait_review";

          return (
            <button
              aria-current={selected ? "true" : undefined}
              className={cn(
                "flex w-full flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-accent focus-visible:outline-1 focus-visible:outline-primary",
                selected && "bg-accent"
              )}
              data-run-id={run.id}
              key={run.id}
              onClick={() => {
                onSelect(run.id);
              }}
              type="button"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs tabular-nums">
                  {formatRunTime(run.createdAt, now, i18n.language)}
                </span>
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 text-xs",
                    attention ? "text-warning" : "text-muted-foreground"
                  )}
                >
                  <SessionStatus status={run.status} />
                  {t(STATUS_LABEL_KEYS[run.status])}
                </span>
              </span>
              <span className="truncate font-medium text-sm">{run.title}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function LiveEmptyRuns() {
  const copy = useDetailCopy();

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-4 py-12 text-center">
      <span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
        <CalendarClockIcon className="size-4" />
      </span>
      <p className="font-medium text-sm">{copy.noRuns}</p>
      <p className="text-muted-foreground text-xs">{copy.noRunsHint}</p>
    </div>
  );
}

function LiveAutomationsList({
  automations,
  bots,
  onCreate,
  onOpen,
  projects,
}: {
  readonly automations: readonly Automation[];
  readonly bots: readonly { readonly id: string; readonly name: string }[];
  readonly onCreate: () => void;
  readonly onOpen: (automationId: string) => void;
  readonly projects: readonly {
    readonly id: string;
    readonly name: string;
  }[];
}) {
  const { i18n, t } = useTranslation();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <h1 className="font-semibold text-base">{t("automations.title")}</h1>
        <Button onClick={onCreate} size="sm" type="button">
          <PlusIcon />
          {t("automations.newAutomation")}
        </Button>
      </header>

      {automations.length === 0 ? (
        <p className="flex flex-1 items-center justify-center px-6 text-muted-foreground text-sm">
          {t("automations.empty")}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="hidden grid-cols-[minmax(0,1fr)_12rem] items-center gap-3 border-b border-border px-5 py-2 text-muted-foreground text-xs md:grid">
            <span>{t("automations.columnName")}</span>
            <span>{t("automations.columnSchedule")}</span>
          </div>
          {automations.map((automation) => {
            const botName =
              bots.find((bot) => bot.id === automation.botId)?.name ??
              automation.botId;
            const projectName =
              automation.projectId === null
                ? t("automations.noProject")
                : (projects.find(
                    (project) => project.id === automation.projectId
                  )?.name ?? automation.projectId);

            return (
              <button
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-5 py-3 text-left transition-colors duration-150 ease-out hover:bg-accent focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-primary md:grid-cols-[minmax(0,1fr)_12rem]"
                key={automation.id}
                onClick={() => {
                  onOpen(automation.id);
                }}
                type="button"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-medium text-sm">
                    {automationName(automation)}
                  </span>
                  <span className="truncate text-muted-foreground text-xs">
                    {botName} · {projectName}
                  </span>
                </span>
                <span className="hidden truncate text-muted-foreground text-xs md:block">
                  {formatSchedule(automation.recurrence, i18n.language)}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * The Automations prototype page. It reads Automations, their runs, and the
 * real Session of each run from the app's API.
 */
export function LiveAutomationPage() {
  const { i18n, t } = useTranslation();
  const copy = useDetailCopy();
  const queryClient = useQueryClient();
  const isWide = useIsWide();
  const [creating, setCreating] = React.useState(false);
  const [showList, setShowList] = React.useState(false);
  const [selectedAutomationId, setSelectedAutomationId] = React.useState<
    string | null
  >(null);
  const [tab, setTab] = React.useState<Tab>("runs");
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(null);
  const [narrowSessionOpen, setNarrowSessionOpen] = React.useState(false);

  const automationsQuery = useQuery({
    queryKey: AUTOMATION_QUERY_KEYS.list,
    queryFn: async () => await client.automation.list({}),
  });
  const botsQuery = useQuery({
    queryKey: ["list_bots"],
    queryFn: async () => await client.bot.list(),
  });
  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });
  const automations = automationsQuery.data?.automations ?? [];
  const bots = botsQuery.data?.bots ?? [];
  const projects = projectsQuery.data?.projects ?? [];
  const selectedAutomation =
    automations.find((automation) => automation.id === selectedAutomationId) ??
    (selectedAutomationId === null ? (automations[0] ?? null) : null);

  const sessionsQuery = useQuery({
    enabled: selectedAutomation !== null,
    queryFn: async () =>
      await client.automation.sessions({
        automationId: selectedAutomation?.id ?? "",
      }),
    queryKey: AUTOMATION_QUERY_KEYS.sessions(selectedAutomation?.id ?? ""),
    refetchInterval: 5000,
  });
  const sessions = sessionsQuery.data?.sessions ?? [];

  const runNowMutation = useMutation({
    mutationFn: async (automationId: string) =>
      await client.automation.runNow({ automationId }),
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
    onSuccess: async (fired, automationId) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: AUTOMATION_QUERY_KEYS.sessions(automationId),
        }),
        queryClient.invalidateQueries({
          queryKey: AUTOMATION_QUERY_KEYS.folders,
        }),
        queryClient.invalidateQueries({
          queryKey: AUTOMATION_QUERY_KEYS.badge,
        }),
      ]);
      const notice = RUN_NOW_NOTICES[fired.skipped ?? "started"];

      toast({ description: t(notice.description), type: notice.type });

      if (fired.sessionId !== null) {
        setSelectedRunId(fired.sessionId);
        setTab("runs");
        setNarrowSessionOpen(true);
      }
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async (input: {
      readonly automationId: string;
      readonly enabled: boolean;
    }) => await client.automation.update(input),
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: AUTOMATION_QUERY_KEYS.list,
        }),
        queryClient.invalidateQueries({
          queryKey: AUTOMATION_QUERY_KEYS.folders,
        }),
        queryClient.invalidateQueries({
          queryKey: AUTOMATION_QUERY_KEYS.badge,
        }),
      ]);
    },
  });

  const openAutomation = (automationId: string): void => {
    setSelectedAutomationId(automationId);
    setTab("runs");
    setSelectedRunId(null);
    setNarrowSessionOpen(false);
    setShowList(false);
    setCreating(false);
  };

  const afterSaved = (automation: Automation): void => {
    openAutomation(automation.id);
  };

  const now = Date.now();
  const waiting =
    selectedAutomation === null
      ? 0
      : sessions.filter((session) => session.status === "wait_review").length;
  const activeRunId = selectedRunId ?? sessions[0]?.id ?? null;

  if (automationsQuery.isPending) {
    return (
      <SinglePane>
        <p className="flex h-full items-center justify-center text-muted-foreground text-sm">
          {t("automations.loading")}
        </p>
      </SinglePane>
    );
  }

  if (creating) {
    return (
      <SinglePane>
        <LiveAutomationForm
          automation={null}
          bots={bots}
          formId={EDIT_FORM_ID}
          onCancel={() => {
            setCreating(false);
          }}
          onSaved={afterSaved}
          projects={projects}
        />
      </SinglePane>
    );
  }

  if (showList || automations.length === 0 || selectedAutomation === null) {
    return (
      <SinglePane>
        <LiveAutomationsList
          automations={automations}
          bots={bots}
          onCreate={() => {
            setCreating(true);
          }}
          onOpen={openAutomation}
          projects={projects}
        />
      </SinglePane>
    );
  }

  const botName =
    bots.find((bot) => bot.id === selectedAutomation.botId)?.name ??
    selectedAutomation.botId;
  const projectName =
    selectedAutomation.projectId === null
      ? t("automations.noProject")
      : (projects.find((project) => project.id === selectedAutomation.projectId)
          ?.name ?? selectedAutomation.projectId);
  const outputLabel =
    selectedAutomation.outputMode === "isolated"
      ? t("automations.form.outputIsolated")
      : t("automations.form.outputMerged");
  const nextRunLabel = selectedAutomation.enabled
    ? `${copy.nextRun} · ${formatRunTime(
        selectedAutomation.dueAt,
        now,
        i18n.language
      )}`
    : t("automations.noNextRun");
  const meta = [
    formatSchedule(selectedAutomation.recurrence, i18n.language),
    nextRunLabel,
    botName,
    projectName,
    outputLabel,
  ];

  const runsPanel =
    sessions.length === 0 ? (
      <LiveEmptyPane />
    ) : (
      <LiveRunsList
        now={now}
        onSelect={(runId) => {
          setSelectedRunId(runId);
          setNarrowSessionOpen(true);
        }}
        runs={sessions}
        selectedRunId={activeRunId}
      />
    );

  const split = isWide && tab === "runs" && activeRunId !== null;
  const runsBody =
    !isWide && narrowSessionOpen && activeRunId !== null ? (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center px-3 py-1.5">
          <Button
            aria-label={copy.backToRuns}
            onClick={() => {
              setNarrowSessionOpen(false);
            }}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <ArrowLeftIcon />
          </Button>
        </div>
        <LiveSessionPane sessionId={activeRunId} />
      </div>
    ) : (
      runsPanel
    );

  return (
    <IslandGroup key={split ? "split" : "single"} orientation="horizontal">
      <Island
        className="flex min-h-0 flex-col overflow-hidden"
        defaultSize={split ? "40" : "100%"}
        maxSize={split ? "48" : undefined}
        minSize={split ? 360 : undefined}
      >
        <div
          className="flex h-full min-h-0 flex-col"
          data-slot="prototype-automation-page"
        >
          <header className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-3 border-b border-border px-4 py-3.5 sm:px-5">
            <Button
              aria-label={copy.backToAutomations}
              className="shrink-0"
              onClick={() => {
                setShowList(true);
              }}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <ArrowLeftIcon />
            </Button>

            <div className="min-w-0 flex-1 basis-56">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="truncate font-semibold text-base">
                  {automationName(selectedAutomation)}
                </h1>
                {waiting > 0 ? <ReviewBadge count={waiting} /> : null}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
                {meta.map((part, index) => (
                  <React.Fragment key={`${part}-${index}`}>
                    {index > 0 ? (
                      <span aria-hidden className="text-muted-foreground/40">
                        ·
                      </span>
                    ) : null}
                    <span>{part}</span>
                  </React.Fragment>
                ))}
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                loading={runNowMutation.isPending}
                onClick={() => {
                  runNowMutation.mutate(selectedAutomation.id);
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <PlayIcon />
                {t("automations.runNow")}
              </Button>
              <div className="flex items-center gap-1.5 pl-1">
                <Switch
                  aria-label={t("automations.enabled")}
                  checked={selectedAutomation.enabled}
                  onCheckedChange={(enabled) => {
                    toggleMutation.mutate({
                      automationId: selectedAutomation.id,
                      enabled,
                    });
                  }}
                />
                <span className="text-muted-foreground text-xs">
                  {selectedAutomation.enabled
                    ? t("automations.enabled")
                    : t("automations.paused")}
                </span>
              </div>
            </div>
          </header>

          <div className="flex shrink-0 items-center justify-between gap-5 border-b border-border px-5">
            <div
              aria-label={automationName(selectedAutomation)}
              className="flex items-center gap-5"
              role="tablist"
            >
              <TabButton
                active={tab === "runs"}
                onClick={() => {
                  setTab("runs");
                }}
              >
                {copy.runs}
                <span className="font-normal text-muted-foreground text-xs tabular-nums">
                  {sessions.length}
                </span>
              </TabButton>
              <TabButton
                active={tab === "settings"}
                onClick={() => {
                  setTab("settings");
                }}
              >
                {copy.settings}
              </TabButton>
            </div>
            {tab === "settings" ? (
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  onClick={() => {
                    setTab("runs");
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("automations.cancel")}
                </Button>
                <Button form={EDIT_FORM_ID} size="sm" type="submit">
                  {t("automations.save")}
                </Button>
              </div>
            ) : null}
          </div>

          <div className="flex min-h-0 flex-1 flex-col" hidden={tab !== "runs"}>
            {runsBody}
          </div>

          <div
            className="flex min-h-0 flex-1 flex-col"
            hidden={tab !== "settings"}
          >
            <LiveAutomationForm
              automation={selectedAutomation}
              bots={bots}
              formId={EDIT_FORM_ID}
              header={false}
              key={selectedAutomation.id}
              onCancel={() => {
                setTab("runs");
              }}
              onSaved={afterSaved}
              projects={projects}
            />
          </div>
        </div>
      </Island>

      {split ? (
        <>
          <IslandHandle className="w-2 bg-transparent" />
          <Island
            className="flex min-h-0 flex-col overflow-hidden"
            defaultSize="60"
            minSize={420}
          >
            {activeRunId === null ? (
              <LiveEmptyPane />
            ) : (
              <LiveSessionPane sessionId={activeRunId} />
            )}
          </Island>
        </>
      ) : null}
    </IslandGroup>
  );
}
