import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type { AutomationSessionSummary } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { Island, IslandGroup, IslandHandle } from "@workspace/ui/blocks/island";
import { Session } from "@workspace/ui/blocks/session";
import {
  STATUS_LABEL_KEYS,
  SessionStatus,
} from "@workspace/ui/blocks/session-status";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@workspace/ui/components/breadcrumb";
import { Button } from "@workspace/ui/components/button";
import {
  SidebarTriggerSlot,
  useSidebar,
} from "@workspace/ui/components/sidebar";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  PlayIcon,
} from "@workspace/ui/icons";
import { AUTOMATION_QUERY_KEYS } from "@workspace/ui/lib/automation-queries";
import { isDesktopShell } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  AUTOMATION_RUN_NOW_NOTICES,
  invalidateAutomationReads,
} from "./automation-actions";
import type {
  AutomationDetailSearch,
  AutomationDetailTab,
} from "./automation-detail-search";
import { validateAutomationDetailSearch } from "./automation-detail-search";
import { automationName, describeNextRun } from "./automation-format";
import {
  AutomationOverview,
  AutomationOverviewDraftProvider,
} from "./automation-overview";

const WIDE_MIN_WIDTH = 1120;
const RUN_POLL_MS = 5000;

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
        "flex items-center gap-1.5 rounded-full px-3 py-1.5 font-medium text-sm transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
        active
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:bg-accent hover:text-foreground"
      )}
      onClick={onClick}
      role="tab"
      type="button"
    >
      {children}
    </button>
  );
}

function SessionPane({ sessionId }: { readonly sessionId: string }) {
  return (
    <div className="relative min-h-0 flex-1">
      <div className="absolute inset-0">
        <Session covered={false} key={sessionId} sessionId={sessionId} />
      </div>
    </div>
  );
}

function RunHistoryList({
  loading,
  now,
  onSelect,
  runs,
  selectedRunId,
}: {
  readonly loading: boolean;
  readonly now: number;
  readonly onSelect: (runId: string) => void;
  readonly runs: readonly AutomationSessionSummary[];
  readonly selectedRunId: string | null;
}) {
  const { i18n, t } = useTranslation();

  if (loading) {
    return (
      <p className="flex min-h-0 flex-1 items-center justify-center px-4 text-muted-foreground text-sm">
        {t("automations.detail.loadingRuns")}
      </p>
    );
  }

  if (runs.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-4 py-12 text-center">
        <span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
          <CalendarClockIcon className="size-4" />
        </span>
        <p className="font-medium text-sm">{t("automations.detail.noRuns")}</p>
        <p className="text-muted-foreground text-xs">
          {t("automations.detail.noRunsHint")}
        </p>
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
              key={run.id}
              onClick={() => {
                onSelect(run.id);
              }}
              type="button"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs tabular-nums">
                  {describeNextRun(run.createdAt, now, i18n.language, {
                    today: t("automations.today"),
                    tomorrow: t("automations.tomorrow"),
                  })}
                </span>
                <span
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 text-xs",
                    attention ? "text-warning" : "text-muted-foreground"
                  )}
                >
                  <SessionStatus aria-hidden status={run.status} />
                  {t(STATUS_LABEL_KEYS[run.status])}
                </span>
              </span>
              <span className="truncate font-medium text-sm">
                {run.title || t("sessions.untitled")}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function LoadingPane({ message }: { readonly message: string }) {
  return (
    <p className="flex h-full items-center justify-center px-6 text-muted-foreground text-sm">
      {message}
    </p>
  );
}

/**
 * One Automation: its editable overview and its run history on one page.
 *
 * The Overview is a narrow reading column. Its form saves in place and keeps
 * its draft while another tab is open. The Run history tab puts the selected
 * run in a separate Session Island, so the Session keeps its own surface.
 */
export function AutomationDetailPage({
  automationId,
}: {
  readonly automationId: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isWide = useIsWide();
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === "collapsed";
  const clearsWindowControls = isDesktopShell && sidebarCollapsed;
  const showsSidebarTrigger = !isDesktopShell || sidebarCollapsed;
  const search: AutomationDetailSearch = validateAutomationDetailSearch(
    useSearch({ strict: false })
  );
  const tab: AutomationDetailTab = search.tab ?? "runs";
  const selectedRunId = search.run ?? null;
  const [narrowSessionOpen, setNarrowSessionOpen] = React.useState(false);

  const listQuery = useQuery({
    queryKey: AUTOMATION_QUERY_KEYS.list,
    queryFn: async () => await client.automation.list({}),
  });

  const automation =
    listQuery.data?.automations.find((item) => item.id === automationId) ??
    null;

  const sessionsQuery = useQuery({
    enabled: automation !== null,
    queryFn: async () => await client.automation.sessions({ automationId }),
    queryKey: AUTOMATION_QUERY_KEYS.sessions(automationId),
    refetchInterval: RUN_POLL_MS,
  });
  const sessions = sessionsQuery.data?.sessions ?? [];
  const activeRunId =
    selectedRunId !== null &&
    sessions.some((session) => session.id === selectedRunId)
      ? selectedRunId
      : null;

  const runNowMutation = useMutation({
    mutationFn: async () => await client.automation.runNow({ automationId }),
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
    onSuccess: async (fired) => {
      await invalidateAutomationReads(queryClient, automationId);
      const notice = AUTOMATION_RUN_NOW_NOTICES[fired.skipped ?? "started"];

      toast({ description: t(notice.description), type: notice.type });

      if (fired.sessionId !== null) {
        setNarrowSessionOpen(true);
        openRun(fired.sessionId);
      }
    },
  });

  function openRun(runId: string): void {
    setDetailSearch("runs", runId);
  }

  function setDetailSearch(
    nextTab: AutomationDetailTab,
    nextRun: string | null
  ): void {
    void navigate({
      params: { automationId },
      replace: true,
      search: {
        ...(nextTab === "runs" ? {} : { tab: nextTab }),
        ...(nextRun === null ? {} : { run: nextRun }),
      },
      to: "/automations/$automationId",
    });
  }

  if (listQuery.isPending) {
    return (
      <IslandGroup orientation="horizontal">
        <Island className="overflow-hidden" defaultSize="100%">
          <LoadingPane message={t("automations.loading")} />
        </Island>
      </IslandGroup>
    );
  }

  if (automation === null) {
    return (
      <IslandGroup orientation="horizontal">
        <Island className="overflow-hidden" defaultSize="100%">
          <div className="flex h-full flex-col">
            <header className="flex items-start gap-2 border-b border-border px-4 py-3.5 sm:px-5">
              <Button
                aria-label={t("automations.detail.back")}
                onClick={() => {
                  void navigate({ to: "/automations" });
                }}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <ArrowLeftIcon />
              </Button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
              <span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
                <CalendarClockIcon className="size-4" />
              </span>
              <h1 className="font-medium text-sm">
                {t("automations.detail.notFound")}
              </h1>
              <p className="text-muted-foreground text-xs">
                {t("automations.detail.notFoundHint")}
              </p>
            </div>
          </div>
        </Island>
      </IslandGroup>
    );
  }

  const name = automationName(automation);
  const waiting = sessions.filter(
    (session) => session.status === "wait_review"
  ).length;
  const now = Date.now();
  const split = isWide && tab === "runs" && activeRunId !== null;
  const narrowRun =
    !isWide && narrowSessionOpen && activeRunId !== null ? activeRunId : null;

  const runBody =
    narrowRun === null ? (
      <RunHistoryList
        loading={sessionsQuery.isPending}
        now={now}
        onSelect={(runId) => {
          setNarrowSessionOpen(true);
          openRun(runId);
        }}
        runs={sessions}
        selectedRunId={activeRunId}
      />
    ) : (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center px-3 py-1.5">
          <Button
            aria-label={t("automations.detail.backToRuns")}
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
        <SessionPane sessionId={narrowRun} />
      </div>
    );

  const automationPane = (
    <div className="flex h-full min-h-0 flex-col" data-slot="automation-detail">
      <header
        className={cn(
          "flex h-14 shrink-0 items-center gap-2 border-b border-border px-4 sm:px-5",
          clearsWindowControls ? "pl-20" : undefined
        )}
      >
        <SidebarTriggerSlot shown={showsSidebarTrigger} />
        <Breadcrumb className="min-w-0 flex-1">
          <BreadcrumbList className="flex-nowrap gap-1">
            <BreadcrumbItem className="shrink-0">
              <Link
                className="transition-colors hover:text-foreground"
                search={{}}
                to="/automations"
              >
                {t("automations.myAutomations")}
              </Link>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem className="min-w-0">
              <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
              <BreadcrumbPage className="truncate font-medium">
                {name}
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <h1 className="sr-only">{name}</h1>
      </header>

      <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2 sm:px-5">
        <div
          aria-label={name}
          className="flex items-center gap-1"
          role="tablist"
        >
          <TabButton
            active={tab === "overview"}
            onClick={() => {
              setNarrowSessionOpen(false);
              setDetailSearch("overview", selectedRunId);
            }}
          >
            {t("automations.detail.overview")}
          </TabButton>
          <TabButton
            active={tab === "runs"}
            onClick={() => {
              setDetailSearch("runs", selectedRunId);
            }}
          >
            {t("automations.detail.runs")}
          </TabButton>
        </div>
        <Button
          loading={runNowMutation.isPending}
          onClick={() => {
            runNowMutation.mutate();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <PlayIcon />
          {t("automations.runNow")}
        </Button>
      </div>

      <div
        aria-label={t("automations.detail.overview")}
        className="min-h-0 flex-1 overflow-y-auto"
        hidden={tab !== "overview"}
        role="tabpanel"
      >
        <AutomationOverview
          automation={automation}
          key={automation.id}
          waiting={waiting}
        />
      </div>

      {tab === "runs" ? (
        <div
          aria-label={t("automations.detail.runs")}
          className="flex min-h-0 flex-1 flex-col"
          role="tabpanel"
        >
          {runBody}
        </div>
      ) : null}
    </div>
  );

  return (
    <AutomationOverviewDraftProvider
      automation={automation}
      key={automation.id}
    >
      <IslandGroup key={split ? "split" : "single"} orientation="horizontal">
        <Island
          className="flex min-h-0 flex-col overflow-hidden"
          defaultSize={split ? "40" : "100%"}
          maxSize={split ? "48" : undefined}
          minSize={split ? 360 : undefined}
        >
          {automationPane}
        </Island>

        {split && activeRunId !== null ? (
          <>
            <IslandHandle className="w-2 bg-transparent" />
            <Island
              className="flex min-h-0 flex-col overflow-hidden"
              defaultSize="60"
              minSize={420}
            >
              <SessionPane sessionId={activeRunId} />
            </Island>
          </>
        ) : null}
      </IslandGroup>
    </AutomationOverviewDraftProvider>
  );
}
