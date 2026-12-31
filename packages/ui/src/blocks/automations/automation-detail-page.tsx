import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { AutomationSessionSummary } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { AUTOMATION_QUERY_KEYS } from "@workspace/ui/blocks/automations/automation-queries";
import { Island, IslandGroup, IslandHandle } from "@workspace/ui/blocks/island";
import { Session } from "@workspace/ui/blocks/session/session";
import {
  STATUS_LABEL_KEYS,
  SessionStatus,
} from "@workspace/ui/blocks/session/session-status";
import { Button } from "@workspace/ui/components/button";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  PlayIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { PageLayout } from "../page/page-layout";
import {
  AUTOMATION_RUN_NOW_NOTICES,
  invalidateAutomationReads,
} from "./automation-actions";
import type {
  AutomationDetailSearch,
  AutomationDetailTab,
} from "./automation-detail-search";
import {
  automationDetailTab,
  validateAutomationDetailSearch,
} from "./automation-detail-search";
import { automationName, describeNextRun } from "./automation-format";
import {
  AutomationOverview,
  AutomationOverviewDraftProvider,
} from "./automation-overview";
import { AutomationPageHeader } from "./automation-page-header";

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
 * its draft while another view is open. The Run history view puts the selected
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
  const search: AutomationDetailSearch = validateAutomationDetailSearch(
    useSearch({ strict: false })
  );
  const tab: AutomationDetailTab = automationDetailTab(search);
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
        ...(nextTab === "overview" ? {} : { tab: nextTab }),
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
          <PageLayout
            header={
              <AutomationPageHeader title={t("automations.detail.notFound")} />
            }
            scroll={false}
          >
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
              <p className="font-medium text-sm">
                {t("automations.detail.notFound")}
              </p>
              <p className="text-muted-foreground text-xs">
                {t("automations.detail.notFoundHint")}
              </p>
            </div>
          </PageLayout>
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
    <PageLayout
      data-slot="automation-detail"
      header={<AutomationPageHeader title={name} />}
      scroll={false}
      toolbar={
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 px-3 py-2 sm:px-4">
          <SegmentedControl
            aria-label={name}
            onValueChange={(next) => {
              if (next !== null) {
                if (next === "overview") {
                  setNarrowSessionOpen(false);
                }
                setDetailSearch(next, selectedRunId);
              }
            }}
            value={tab}
          >
            <SegmentedControlItem value="overview">
              {t("automations.detail.overview")}
            </SegmentedControlItem>
            <SegmentedControlItem value="runs">
              {t("automations.detail.runs")}
            </SegmentedControlItem>
          </SegmentedControl>
          <Button
            loading={runNowMutation.isPending}
            onClick={() => {
              runNowMutation.mutate();
            }}
            size="sm"
            type="button"
            variant="default"
          >
            <PlayIcon />
            {t("automations.runNow")}
          </Button>
        </div>
      }
    >
      <section
        aria-label={t("automations.detail.overview")}
        className="min-h-0 flex-1 overflow-y-auto"
        hidden={tab !== "overview"}
      >
        <AutomationOverview
          automation={automation}
          key={automation.id}
          waiting={waiting}
        />
      </section>

      {tab === "runs" ? (
        <section
          aria-label={t("automations.detail.runs")}
          className="flex min-h-0 flex-1 flex-col"
        >
          {runBody}
        </section>
      ) : null}
    </PageLayout>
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
