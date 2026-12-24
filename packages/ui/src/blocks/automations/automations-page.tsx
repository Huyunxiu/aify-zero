import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { Automation } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { BotAvatar } from "@workspace/ui/blocks/bot-avatar";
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
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  SidebarTriggerSlot,
  useSidebar,
} from "@workspace/ui/components/sidebar";
import { Switch } from "@workspace/ui/components/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { toast } from "@workspace/ui/components/toast";
import {
  CalendarClockIcon,
  EllipsisVerticalIcon,
  InfoIcon,
  LayoutGridIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  Table2Icon,
  TrashIcon,
} from "@workspace/ui/icons";
import { isDesktopShell } from "@workspace/ui/lib/desktop";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  AUTOMATION_POLL_MS,
  AUTOMATION_QUERY_KEYS,
} from "../../lib/automation-queries";
import { client } from "../../lib/orpc";
import {
  AUTOMATION_RUN_NOW_NOTICES,
  invalidateAutomationReads,
} from "./automation-actions";
import {
  automationName,
  describeNextRun,
  describeRule,
  weekdayLabel,
} from "./automation-format";
import type { RecurrenceWords } from "./automation-format";
import { WaitReviewBadge } from "./automation-wait-review";

type OverviewView = "all" | "review" | "paused";
type OverviewLayout = "cards" | "table";

const ITEM_INTERACTIVE =
  'a, button, input, select, textarea, [role="menu"], [role="menuitem"], [role="switch"], [data-part="menu"], [data-automation-controls]';

/** One Automation with the names and counts that the overview shows. */
type AutomationItem = {
  readonly automation: Automation;
  readonly botAvatarPath: string | null;
  readonly botName: string;
  readonly botVersion: number | undefined;
  readonly focused: boolean;
  readonly nextRun: string;
  readonly onDelete: () => void;
  readonly onEdit: () => void;
  readonly onOpen: () => void;
  readonly onOpenSource: (() => void) | null;
  readonly onRunNow: () => void;
  readonly onToggle: (enabled: boolean) => void;
  readonly pending: boolean;
  readonly projectName: string | null;
  readonly schedule: string;
  readonly sessionCount: number;
  readonly waitReview: number;
};

function useRecurrenceWords(): RecurrenceWords {
  const { t } = useTranslation();

  return {
    daily: t("automations.form.recurrenceDaily"),
    weekly: t("automations.form.recurrenceWeekly"),
    interval: t("automations.form.recurrenceInterval"),
    weekday: (day) => t(weekdayLabel(day)),
  };
}

function AutomationMenu({ item }: { readonly item: AutomationItem }) {
  const { t } = useTranslation();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("automations.actions")}
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        <DropdownMenuItem disabled={item.pending} onClick={item.onRunNow}>
          <PlayIcon />
          {t("automations.runNow")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={item.onEdit}>
          <PencilIcon />
          {t("automations.edit")}
        </DropdownMenuItem>
        {item.onOpenSource === null ? null : (
          <DropdownMenuItem onClick={item.onOpenSource}>
            <MessageSquareIcon />
            {t("automations.columnSource")}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={item.onDelete} variant="destructive">
          <TrashIcon />
          {t("automations.delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AutomationControls({ item }: { readonly item: AutomationItem }) {
  const { t } = useTranslation();

  return (
    <div
      className="relative z-10 flex shrink-0 items-center gap-1"
      data-automation-controls=""
    >
      <Switch
        aria-label={t("automations.enabled")}
        checked={item.automation.enabled}
        disabled={item.pending}
        onCheckedChange={item.onToggle}
      />
      <AutomationMenu item={item} />
    </div>
  );
}

function AutomationCard({ item }: { readonly item: AutomationItem }) {
  const { t } = useTranslation();
  const { automation, botName, projectName, waitReview } = item;
  const scheduleText = `${item.schedule} → ${
    automation.enabled ? item.nextRun : t("automations.paused")
  }`;

  return (
    <article className="relative flex h-full cursor-pointer flex-col rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 flex-1 break-words">
          <button
            className={cn(
              "text-left font-medium text-sm after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-1 focus-visible:outline-primary",
              item.focused && "text-primary"
            )}
            onClick={item.onOpen}
            type="button"
          >
            {automationName(automation)}
          </button>
        </h2>
        <AutomationControls item={item} />
      </div>

      {waitReview > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <WaitReviewBadge count={waitReview} />
        </div>
      ) : null}

      <p className="mt-1 line-clamp-2 break-words text-muted-foreground text-xs leading-5">
        {automation.prompt}
      </p>

      <div className="mt-auto flex flex-col gap-1.5 pt-4 text-xs">
        <div className="flex items-center gap-1.5 text-muted-foreground">
          {automation.enabled ? (
            <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <PauseIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 truncate" title={scheduleText}>
            {item.schedule}
            <span aria-hidden className="mx-1 text-muted-foreground/50">
              →
            </span>
            {automation.enabled ? item.nextRun : t("automations.paused")}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <BotAvatar
            avatarPath={item.botAvatarPath}
            botId={automation.botId}
            name={botName}
            size="xs"
            version={item.botVersion}
          />
          <span className="min-w-0 truncate text-muted-foreground">
            {botName}
            <span className="text-muted-foreground/60">
              {" · "}
              {projectName ?? t("automations.noProject")}
            </span>
          </span>
        </div>
      </div>
    </article>
  );
}

function AutomationTableRow({ item }: { readonly item: AutomationItem }) {
  const { t } = useTranslation();
  const { automation, botName, projectName, waitReview } = item;

  return (
    <TableRow
      aria-current={item.focused ? "true" : undefined}
      className="cursor-pointer"
      data-automation-id={automation.id}
      id={`automation-row-${automation.id}`}
    >
      <TableHead
        className="h-auto min-w-56 whitespace-normal py-2.5 font-normal text-foreground"
        scope="row"
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            className={cn(
              "text-left font-medium text-sm hover:underline focus-visible:outline-1 focus-visible:outline-primary",
              item.focused && "text-primary"
            )}
            onClick={item.onOpen}
            type="button"
          >
            {automationName(automation)}
          </button>
          <WaitReviewBadge count={waitReview} />
          {automation.enabled ? null : (
            <span className="text-muted-foreground text-xs">
              {t("automations.paused")}
            </span>
          )}
        </div>
        <p className="mt-0.5 line-clamp-2 max-w-md break-words text-muted-foreground text-xs font-normal leading-5">
          {automation.prompt}
        </p>
      </TableHead>
      <TableCell
        className="hidden py-2.5 text-muted-foreground text-xs md:table-cell"
        title={`${item.schedule} → ${
          automation.enabled ? item.nextRun : t("automations.paused")
        }`}
      >
        {item.schedule}
      </TableCell>
      <TableCell className="hidden py-2.5 sm:table-cell">
        <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <BotAvatar
            avatarPath={item.botAvatarPath}
            botId={automation.botId}
            name={botName}
            size="xs"
            version={item.botVersion}
          />
          <span className="truncate">{botName}</span>
        </span>
      </TableCell>
      <TableCell className="hidden py-2.5 text-muted-foreground text-xs lg:table-cell">
        {projectName ?? t("automations.noProject")}
      </TableCell>
      <TableCell className="hidden py-2.5 text-muted-foreground text-xs tabular-nums sm:table-cell">
        {item.sessionCount}
      </TableCell>
      <TableCell className="hidden py-2.5 text-muted-foreground text-xs lg:table-cell">
        {automation.enabled ? item.nextRun : t("automations.paused")}
      </TableCell>
      <TableCell className="py-2.5">
        <div className="flex justify-end">
          <AutomationControls item={item} />
        </div>
      </TableCell>
    </TableRow>
  );
}

function AutomationTable({ items }: { readonly items: AutomationItem[] }) {
  const { t } = useTranslation();
  const openRow = (event: React.MouseEvent<HTMLTableElement>): void => {
    if (
      !(event.target instanceof Element) ||
      event.target.closest(ITEM_INTERACTIVE) !== null
    ) {
      return;
    }

    const row = event.target.closest<HTMLTableRowElement>(
      "tr[data-automation-id]"
    );
    if (row === null) {
      return;
    }

    items
      .find((item) => item.automation.id === row.dataset.automationId)
      ?.onOpen();
  };

  return (
    <Table
      className="text-left [&_td]:border-r-0 [&_th]:border-r-0"
      containerClassName="rounded-xl bg-card"
      onClick={openRow}
    >
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{t("automations.columnName")}</TableHead>
          <TableHead className="hidden md:table-cell" scope="col">
            {t("automations.columnSchedule")}
          </TableHead>
          <TableHead className="hidden sm:table-cell" scope="col">
            {t("automations.columnBot")}
          </TableHead>
          <TableHead className="hidden lg:table-cell" scope="col">
            {t("automations.columnProject")}
          </TableHead>
          <TableHead className="hidden sm:table-cell" scope="col">
            {t("automations.columnRuns")}
          </TableHead>
          <TableHead className="hidden lg:table-cell" scope="col">
            {t("automations.columnNext")}
          </TableHead>
          <TableHead scope="col">
            <span className="sr-only">{t("automations.actions")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <AutomationTableRow item={item} key={item.automation.id} />
        ))}
      </TableBody>
    </Table>
  );
}

function EmptyAutomations({ onCreate }: { readonly onCreate: () => void }) {
  const { t } = useTranslation();

  return (
    <Empty className="border-0 py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CalendarClockIcon />
        </EmptyMedia>
        <EmptyTitle>{t("automations.empty")}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onCreate} size="sm" type="button" variant="secondary">
          <PlusIcon />
          {t("automations.newAutomation")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function EmptyNoMatches({ onClear }: { readonly onClear: () => void }) {
  const { t } = useTranslation();

  return (
    <Empty className="border-0 py-16">
      <EmptyHeader>
        <EmptyTitle>{t("automations.noMatches")}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onClear} size="sm" type="button" variant="outline">
          {t("automations.clearFilters")}
        </Button>
      </EmptyContent>
    </Empty>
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
  const { t, i18n } = useTranslation();
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === "collapsed";
  const clearsWindowControls = isDesktopShell && sidebarCollapsed;
  const showsSidebarTrigger = !isDesktopShell || sidebarCollapsed;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search: Record<string, unknown> = useSearch({ strict: false });
  const focusedId =
    typeof search.automationId === "string" ? search.automationId : undefined;
  const words = useRecurrenceWords();
  const [pendingId, setPendingId] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<Automation | null>(null);
  const [view, setView] = React.useState<OverviewView>("all");
  const [layout, setLayout] = React.useState<OverviewLayout>("table");
  const [query, setQuery] = React.useState("");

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

  const toggleMutation = useMutation({
    mutationFn: async (input: { automationId: string; enabled: boolean }) =>
      await client.automation.update(input),
    onSuccess: async (_, input) => {
      await invalidateAutomationReads(queryClient, input.automationId);
    },
    onError: (error: unknown) => {
      toast({
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (automationId: string) =>
      await client.automation.remove({ automationId }),
    onSuccess: async (_, automationId) => {
      setDeleting(null);
      await invalidateAutomationReads(queryClient, automationId);
    },
    onError: (error: unknown) => {
      toast({
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const runNowMutation = useMutation({
    mutationFn: async (automationId: string) =>
      await client.automation.runNow({ automationId }),
    onSuccess: async (fired, automationId) => {
      await invalidateAutomationReads(queryClient, automationId);
      const notice = AUTOMATION_RUN_NOW_NOTICES[fired.skipped ?? "started"];
      toast({
        description: t(notice.description),
        type: notice.type,
      });
    },
    onError: (error: unknown) => {
      toast({
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const automations = listQuery.data?.automations ?? [];
  const folders = foldersQuery.data?.folders ?? [];
  const folderByAutomationId = new Map(
    folders.map((folder) => [folder.automation.id, folder])
  );
  const botsById = new Map(
    (botsQuery.data?.bots ?? []).map((bot) => [bot.id, bot])
  );
  const projectNames = new Map(
    (projectsQuery.data?.projects ?? []).map((project) => [
      project.id,
      project.name,
    ])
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

  const openCreate = (): void => {
    void navigate({ to: "/automations/new" });
  };

  const openAutomation = (automation: Automation): void => {
    void navigate({
      params: { automationId: automation.id },
      search: {},
      to: "/automations/$automationId",
    });
  };

  const requestDelete = (automation: Automation): void => {
    setDeleting(automation);
  };

  const openEdit = (automation: Automation): void => {
    void navigate({
      params: { automationId: automation.id },
      search: { tab: "overview" },
      to: "/automations/$automationId",
    });
  };

  const startRunNow = (automation: Automation): void => {
    setPendingId(automation.id);
    runNowMutation.mutate(automation.id, {
      onSettled: () => {
        setPendingId(null);
      },
    });
  };

  const startToggle = (automation: Automation, enabled: boolean): void => {
    setPendingId(automation.id);
    toggleMutation.mutate(
      { automationId: automation.id, enabled },
      {
        onSettled: () => {
          setPendingId(null);
        },
      }
    );
  };

  const now = Date.now();
  const items: AutomationItem[] = automations.map((automation) => {
    const bot = botsById.get(automation.botId);
    const folder = folderByAutomationId.get(automation.id);
    const botName = bot?.name ?? automation.botId;
    const projectName =
      automation.projectId === null
        ? null
        : (projectNames.get(automation.projectId) ?? null);

    return {
      automation,
      botAvatarPath: bot?.avatarPath ?? null,
      botName,
      botVersion: bot?.updatedAt,
      focused: automation.id === focusedId,
      nextRun: describeNextRun(automation.dueAt, now, i18n.language, {
        today: t("automations.today"),
        tomorrow: t("automations.tomorrow"),
      }),
      onDelete: () => {
        requestDelete(automation);
      },
      onEdit: () => {
        openEdit(automation);
      },
      onOpen: () => {
        openAutomation(automation);
      },
      onOpenSource:
        automation.sourceSessionId === null
          ? null
          : () => {
              void navigate({
                to: `/sessions/${automation.sourceSessionId}`,
              });
            },
      onRunNow: () => {
        startRunNow(automation);
      },
      onToggle: (enabled) => {
        startToggle(automation, enabled);
      },
      pending: pendingId === automation.id,
      projectName,
      schedule: describeRule(automation.recurrence, words, (hours) =>
        t("automations.everyHours", { count: hours })
      ),
      sessionCount: folder?.sessionCount ?? 0,
      waitReview: folder?.waitReview ?? 0,
    };
  });

  const waitingRuns = items.reduce((total, item) => total + item.waitReview, 0);
  const waitingAutomations = items.filter((item) => item.waitReview > 0).length;
  const pausedCount = items.filter((item) => !item.automation.enabled).length;
  const needle = query.trim().toLocaleLowerCase();
  const visibleFor = (nextView: OverviewView): AutomationItem[] => {
    const visible = items.filter((item) => {
      if (nextView === "review" && item.waitReview === 0) {
        return false;
      }

      if (nextView === "paused" && item.automation.enabled) {
        return false;
      }

      if (needle === "") {
        return true;
      }

      return `${automationName(item.automation)} ${item.automation.prompt} ${
        item.botName
      } ${item.projectName ?? ""}`
        .toLocaleLowerCase()
        .includes(needle);
    });

    return visible.toSorted(
      (left, right) =>
        Number(right.automation.enabled) - Number(left.automation.enabled) ||
        left.automation.dueAt - right.automation.dueAt
    );
  };

  const clearFilters = (): void => {
    setView("all");
    setQuery("");
  };

  const showReview = (): void => {
    setView("review");
    setQuery("");
  };

  const visibleItems = visibleFor(view);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scroll-fade h-full min-h-0 overflow-y-auto">
        <header
          className={cn(
            "flex flex-col px-4 pt-4 pb-3 motion-safe:transition-[padding-left] motion-safe:ease-[cubic-bezier(0.23,1,0.32,1)] sm:flex-row sm:items-center sm:justify-between sm:gap-3",
            clearsWindowControls
              ? "pl-20 motion-safe:duration-[200ms]"
              : "motion-safe:duration-[250ms]"
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <SidebarTriggerSlot shown={showsSidebarTrigger} />
            <h1 className="font-semibold text-base">
              {t("automations.title")}
            </h1>
          </div>

          <div className="mt-3 ml-auto flex shrink-0 items-center gap-2 sm:mt-0">
            <Button onClick={openCreate} size="sm" type="button">
              <PlusIcon />
              {t("automations.newAutomation")}
            </Button>
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-6xl flex-col px-[clamp(0.75rem,3vw,2.5rem)] pt-5 pb-10">
          {listQuery.isLoading ? (
            <p className="p-6 text-muted-foreground text-sm">
              {t("automations.loading")}
            </p>
          ) : automations.length === 0 ? (
            <EmptyAutomations onCreate={openCreate} />
          ) : (
            <>
              {waitingRuns > 0 ? (
                <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-info/20 bg-info/10 px-4 py-3 text-info">
                  <InfoIcon aria-hidden className="size-4 shrink-0" />
                  <p className="min-w-0 flex-1 text-sm">
                    {t("automations.badgeWaitReview", {
                      count: waitingRuns,
                    })}
                  </p>
                  {view === "review" ? null : (
                    <Button
                      className="text-info hover:bg-info/10 hover:text-info"
                      onClick={showReview}
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      {t("automations.show")}
                    </Button>
                  )}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-x-3 gap-y-3 py-2">
                <div className="mr-auto min-w-0 max-w-full overflow-x-auto">
                  <SegmentedControl>
                    <SegmentedControlItem
                      aria-pressed={view === "all"}
                      className="h-7 font-normal sm:h-7"
                      data-checked={view === "all" ? "" : undefined}
                      onClick={() => {
                        setView("all");
                      }}
                      type="button"
                    >
                      {t("automations.title")}
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {automations.length}
                      </span>
                    </SegmentedControlItem>
                    <SegmentedControlItem
                      aria-pressed={view === "review"}
                      className="h-7 font-normal sm:h-7"
                      data-checked={view === "review" ? "" : undefined}
                      onClick={() => {
                        setView("review");
                      }}
                      type="button"
                    >
                      {t("automations.reviewTab")}
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {waitingAutomations}
                      </span>
                    </SegmentedControlItem>
                    <SegmentedControlItem
                      aria-pressed={view === "paused"}
                      className="h-7 font-normal sm:h-7"
                      data-checked={view === "paused" ? "" : undefined}
                      onClick={() => {
                        setView("paused");
                      }}
                      type="button"
                    >
                      {t("automations.paused")}
                      <span className="text-muted-foreground text-xs tabular-nums">
                        {pausedCount}
                      </span>
                    </SegmentedControlItem>
                  </SegmentedControl>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative w-48 lg:w-56">
                    <SearchIcon
                      aria-hidden
                      className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      aria-label={t("automations.search")}
                      className="h-8 pl-8 text-sm"
                      onChange={(event) => {
                        setQuery(event.target.value);
                      }}
                      placeholder={t("automations.search")}
                      value={query}
                    />
                  </div>

                  <SegmentedControl>
                    <SegmentedControlItem
                      aria-label={t("automations.gridView")}
                      aria-pressed={layout === "cards"}
                      className="h-7 sm:h-7"
                      data-checked={layout === "cards" ? "" : undefined}
                      onClick={() => {
                        setLayout("cards");
                      }}
                      title={t("automations.gridView")}
                      type="button"
                    >
                      <LayoutGridIcon aria-hidden className="size-4" />
                    </SegmentedControlItem>
                    <SegmentedControlItem
                      aria-label={t("automations.tableView")}
                      aria-pressed={layout === "table"}
                      className="h-7 sm:h-7"
                      data-checked={layout === "table" ? "" : undefined}
                      onClick={() => {
                        setLayout("table");
                      }}
                      title={t("automations.tableView")}
                      type="button"
                    >
                      <Table2Icon aria-hidden className="size-4" />
                    </SegmentedControlItem>
                  </SegmentedControl>
                </div>
              </div>

              <div className="pt-2">
                {visibleItems.length === 0 ? (
                  <EmptyNoMatches onClear={clearFilters} />
                ) : layout === "cards" ? (
                  <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    {visibleItems.map((item) => (
                      <li
                        aria-current={item.focused ? "true" : undefined}
                        className="min-w-0"
                        id={`automation-row-${item.automation.id}`}
                        key={item.automation.id}
                      >
                        <AutomationCard item={item} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <AutomationTable items={visibleItems} />
                )}
              </div>
            </>
          )}
        </div>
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
    </div>
  );
}
