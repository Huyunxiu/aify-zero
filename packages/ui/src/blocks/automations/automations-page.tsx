import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { Automation } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import { Switch } from "@workspace/ui/components/switch";
import { toastManager } from "@workspace/ui/components/toast";
import {
  AlertTriangleIcon,
  CalendarClockIcon,
  MessageSquareIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  AUTOMATION_POLL_MS,
  AUTOMATION_QUERY_KEYS,
} from "../../lib/automation-queries";
import { client } from "../../lib/orpc";
import { AutomationDialog } from "./automation-dialog";
import {
  automationName,
  describeRecurrence,
  OUTPUT_MODE_KEYS,
  weekdayLabel,
} from "./automation-format";
import type { RecurrenceWords } from "./automation-format";

/**
 * What `Run now` says, keyed by the answer it brings back.
 *
 * Three answers, one line each: a run that started, an Automation with no Model to
 * run on, and a run that is still going.
 */
const RUN_NOW_NOTICES = {
  started: { description: "automations.runStarted", type: "success" },
  "no-model": { description: "automations.runNoModel", type: "error" },
  "previous-run-active": {
    description: "automations.runSkipped",
    type: "info",
  },
} as const;

/**
 * The count of Sessions that await review, for one Automation.
 */
export function WaitReviewBadge({ count }: { count: number }) {
  const { t } = useTranslation();

  if (count <= 0) {
    return null;
  }

  return (
    <Badge
      className="border-warning/40 bg-warning/10 text-warning"
      variant="outline"
    >
      <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
      <span>{t("automations.waitReviewCount", { count })}</span>
    </Badge>
  );
}

/** One row of the overview. */
function AutomationRow({
  automation,
  botName,
  focused,
  projectName,
  waitReview,
  onEdit,
  onDelete,
  onToggle,
  onRunNow,
  pending,
}: {
  automation: Automation;
  botName: string;
  /** The folder menu named this Automation; the row says which one. */
  focused: boolean;
  projectName: string | null;
  waitReview: number;
  onEdit: () => void;
  onDelete: () => void;
  onToggle: (enabled: boolean) => void;
  onRunNow: () => void;
  pending: boolean;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const words: RecurrenceWords = {
    daily: t("automations.form.recurrenceDaily"),
    weekly: t("automations.form.recurrenceWeekly"),
    interval: t("automations.form.recurrenceInterval"),
    weekday: (day) => t(weekdayLabel(day)),
  };
  const nextRun = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(automation.dueAt));

  return (
    <li
      className="group/row flex scroll-mt-4 flex-col gap-2 border-border border-b px-4 py-3 last:border-b-0 hover:bg-accent"
      aria-current={focused ? "true" : undefined}
      id={`automation-row-${automation.id}`}
    >
      <div className="flex items-center gap-3">
        <Switch
          aria-label={t("automations.enabled")}
          checked={automation.enabled}
          onCheckedChange={onToggle}
        />
        <span
          className={
            focused
              ? "min-w-0 flex-1 truncate font-medium text-primary"
              : "min-w-0 flex-1 truncate font-medium"
          }
        >
          {automationName(automation)}
        </span>
        <span className="hidden shrink-0 text-muted-foreground text-xs sm:block">
          {botName}
        </span>
        <span className="hidden shrink-0 text-muted-foreground text-xs md:block">
          {projectName ?? t("automations.noProject")}
        </span>
        <Badge variant="outline">
          {t(OUTPUT_MODE_KEYS[automation.outputMode])}
        </Badge>
        <WaitReviewBadge count={waitReview} />
      </div>

      <p className="line-clamp-2 text-muted-foreground text-sm">
        {automation.prompt}
      </p>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
        <span className="tabular-nums">
          {describeRecurrence(automation.recurrence, words)}
        </span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">
          {automation.enabled ? nextRun : t("automations.paused")}
        </span>
        {automation.sourceSessionId === null ? null : (
          <button
            className="flex items-center gap-1 hover:text-foreground"
            onClick={() => {
              void navigate({ to: `/sessions/${automation.sourceSessionId}` });
            }}
            type="button"
          >
            <MessageSquareIcon className="size-3" />
            {t("automations.columnSource")}
          </button>
        )}
        <span className="ml-auto flex items-center gap-1">
          <Button
            aria-label={t("automations.runNow")}
            disabled={pending}
            onClick={onRunNow}
            size="xs"
            variant="ghost"
          >
            <PlayIcon />
            {t("automations.runNow")}
          </Button>
          <Button
            aria-label={t("automations.edit")}
            onClick={onEdit}
            size="xs"
            variant="ghost"
          >
            <PencilIcon />
            {t("automations.edit")}
          </Button>
          <Button
            aria-label={t("automations.delete")}
            onClick={onDelete}
            size="xs"
            variant="ghost"
          >
            <TrashIcon />
          </Button>
        </span>
      </div>
    </li>
  );
}

/**
 * The `/automations` screen.
 *
 * It takes the main pane and leaves the sidebar in place, so a reader can open
 * any session from the list beside it. It is a screen, not an overlay: the
 * session stays mounted behind it, and coming back keeps the stream.
 */
export function AutomationsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search: Record<string, unknown> = useSearch({ strict: false });
  const focusedId =
    typeof search.automationId === "string" ? search.automationId : undefined;
  const [editing, setEditing] = React.useState<Automation | null>(null);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [dialogKey, setDialogKey] = React.useState(0);
  const [pendingId, setPendingId] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<Automation | null>(null);

  const listQuery = useQuery({
    queryKey: AUTOMATION_QUERY_KEYS.list,
    queryFn: async () => await client.automation.list({}),
  });
  const foldersQuery = useQuery({
    queryKey: AUTOMATION_QUERY_KEYS.folders,
    queryFn: async () => await client.automation.folders(),
    refetchInterval: AUTOMATION_POLL_MS,
  });

  // The Bot and Project names are read once for the whole list: a row needs a
  // name, and a second read per row would be the same answer many times.
  const botsQuery = useQuery({
    queryKey: ["list_bots"],
    queryFn: async () => await client.bot.list(),
  });
  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });

  const invalidate = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: AUTOMATION_QUERY_KEYS.list }),
      queryClient.invalidateQueries({
        queryKey: AUTOMATION_QUERY_KEYS.folders,
      }),
      queryClient.invalidateQueries({ queryKey: AUTOMATION_QUERY_KEYS.badge }),
    ]);
  };

  const toggleMutation = useMutation({
    mutationFn: async (input: { automationId: string; enabled: boolean }) =>
      await client.automation.update(input),
    onSuccess: async () => await invalidate(),
    onError: (error: unknown) => {
      toastManager.add({
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (automationId: string) =>
      await client.automation.remove({ automationId }),
    onSuccess: async () => {
      setDeleting(null);
      await invalidate();
    },
    onError: (error: unknown) => {
      toastManager.add({
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const runNowMutation = useMutation({
    mutationFn: async (automationId: string) =>
      await client.automation.runNow({ automationId }),
    onSuccess: async (fired) => {
      await invalidate();
      const notice = RUN_NOW_NOTICES[fired.skipped ?? "started"];
      toastManager.add({
        description: t(notice.description),
        type: notice.type,
      });
    },
    onError: (error: unknown) => {
      toastManager.add({
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const automations = listQuery.data?.automations ?? [];
  const folders = foldersQuery.data?.folders ?? [];
  const waitReviewCounts = new Map(
    folders.map((folder) => [folder.automation.id, folder.waitReview])
  );

  // The folder menu sends an id; the list may be long, so the row is brought
  // into view once it is on screen.
  React.useEffect(() => {
    if (focusedId === undefined) {
      return;
    }

    document
      .querySelector(`#automation-row-${CSS.escape(focusedId)}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [focusedId, automations.length]);
  const botNames = new Map(
    (botsQuery.data?.bots ?? []).map((bot) => [bot.id, bot.name])
  );
  const projectNames = new Map(
    (projectsQuery.data?.projects ?? []).map((project) => [
      project.id,
      project.name,
    ])
  );

  const openCreate = (): void => {
    setEditing(null);
    setDialogKey((key) => key + 1);
    setDialogOpen(true);
  };

  const requestDelete = (automation: Automation): void => {
    setDeleting(automation);
  };

  const openEdit = (automation: Automation): void => {
    setEditing(automation);
    setDialogKey((key) => key + 1);
    setDialogOpen(true);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between gap-4 border-border border-b px-6 py-4">
        <div className="min-w-0">
          <h1 className="font-semibold text-lg">{t("automations.title")}</h1>
        </div>
        <Button onClick={openCreate}>
          <PlusIcon />
          {t("automations.newAutomation")}
        </Button>
      </header>

      <div className="scroll-fade min-h-0 flex-1 overflow-y-auto">
        {listQuery.isLoading ? (
          <p className="p-6 text-muted-foreground text-sm">
            {t("automations.loading")}
          </p>
        ) : automations.length === 0 ? (
          <Empty className="border-0 py-24">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CalendarClockIcon />
              </EmptyMedia>
              <EmptyTitle>{t("automations.empty")}</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul>
            {automations.map((automation) => (
              <AutomationRow
                automation={automation}
                botName={botNames.get(automation.botId) ?? automation.botId}
                focused={automation.id === focusedId}
                key={automation.id}
                onDelete={() => {
                  requestDelete(automation);
                }}
                onEdit={() => {
                  openEdit(automation);
                }}
                onRunNow={() => {
                  setPendingId(automation.id);
                  runNowMutation.mutate(automation.id, {
                    onSettled: () => {
                      setPendingId(null);
                    },
                  });
                }}
                onToggle={(enabled) => {
                  setPendingId(automation.id);
                  toggleMutation.mutate(
                    { automationId: automation.id, enabled },
                    {
                      onSettled: () => {
                        setPendingId(null);
                      },
                    }
                  );
                }}
                pending={pendingId === automation.id}
                projectName={
                  automation.projectId === null
                    ? null
                    : (projectNames.get(automation.projectId) ?? null)
                }
                waitReview={waitReviewCounts.get(automation.id) ?? 0}
              />
            ))}
          </ul>
        )}
      </div>

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
          }
        }}
        open={deleting !== null}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("automations.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("automations.deleteBody", {
                count:
                  folders.find(
                    (folder) => folder.automation.id === deleting?.id
                  )?.sessionCount ?? 0,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteMutation.isPending}>
              {t("automations.deleteCancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMutation.isPending}
              loading={deleteMutation.isPending}
              onClick={() => {
                if (deleting !== null) {
                  deleteMutation.mutate(deleting.id);
                }
              }}
              variant="destructive"
            >
              {t("automations.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AutomationDialog
        automation={editing}
        key={dialogKey}
        onOpenChange={setDialogOpen}
        onSaved={() => {
          // The folder list follows the new run, so a fresh Automation appears
          // there after its first firing, not before.
          void invalidate();
          void navigate({ to: "/automations" });
        }}
        open={dialogOpen}
      />
    </div>
  );
}
