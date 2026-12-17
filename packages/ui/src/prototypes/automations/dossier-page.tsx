import { OUTPUT_MODE_KEYS } from "@workspace/ui/blocks/automations/automation-format";
import { Button } from "@workspace/ui/components/button";
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import { cn } from "@workspace/ui/lib/utils";
import {
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { orderAutomations } from "./prototype-data";
import {
  dayLabel,
  formatClock,
  formatLastActivity,
  formatLongDate,
} from "./prototype-format";
import {
  EmptyAutomations,
  IconAction,
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "./prototype-shared";

function Fact({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

function DossierListItem({
  automation,
  language,
  now,
  onSelect,
  selected,
}: {
  readonly automation: PrototypeAutomation;
  readonly language: string;
  readonly now: number;
  readonly onSelect: () => void;
  readonly selected: boolean;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);

  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        aria-label={`${automation.name}, ${schedule.primary}`}
        className={cn(
          "flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors duration-150 hover:bg-accent",
          selected && "bg-accent"
        )}
        onClick={onSelect}
        type="button"
      >
        <span
          aria-hidden
          className={cn(
            "mt-1.5 size-1.5 shrink-0 rounded-full",
            automation.enabled ? "bg-primary" : "bg-muted-foreground/35"
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate font-medium text-sm">
              {automation.name}
            </span>
            <ReviewBadge compact count={automation.waitReview} />
          </span>
          <span className="mt-0.5 block truncate text-muted-foreground text-xs">
            {schedule.primary}
          </span>
          <span className="mt-0.5 block text-muted-foreground text-xs tabular-nums">
            {automation.enabled
              ? `${dayLabel(automation.dueAt, now, language, copy)} · ${formatClock(
                  automation.dueAt,
                  language
                )}`
              : t("automations.paused")}
          </span>
        </span>
      </button>
    </li>
  );
}

function DossierDetail({
  automation,
  language,
  model,
}: {
  readonly automation: PrototypeAutomation;
  readonly language: string;
  readonly model: PrototypeModel;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const running = model.runningIds.has(automation.id);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex flex-wrap items-start justify-between gap-4 border-border border-b px-6 py-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold text-lg">{automation.name}</h2>
            <ReviewBadge count={automation.waitReview} />
          </div>
          <p className="mt-1 text-muted-foreground text-xs">
            {automation.botName}
            {" · "}
            {automation.projectName ?? t("automations.noProject")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-muted-foreground text-xs">
            <span className="max-sm:sr-only">{t("automations.enabled")}</span>
            <Switch
              aria-label={t("automations.enabled")}
              checked={automation.enabled}
              onCheckedChange={(checked) => {
                model.onToggle(automation.id, checked);
              }}
            />
          </label>

          <Button
            disabled={running}
            onClick={() => {
              model.onRunNow(automation);
            }}
            size="sm"
            type="button"
            variant="secondary"
          >
            {running ? <Spinner className="size-3.5" /> : <PlayIcon />}
            {t("automations.runNow")}
          </Button>

          <Button
            onClick={() => {
              model.onEdit(automation);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <PencilIcon />
            {copy.edit}
          </Button>

          <IconAction
            destructive
            label={t("automations.delete")}
            onClick={() => {
              model.onDelete(automation);
            }}
          >
            <TrashIcon />
          </IconAction>
        </div>
      </header>

      <div
        className="scroll-fade min-h-0 flex-1 overflow-y-auto px-6 pb-24"
        key={automation.id}
      >
        <section className="py-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-medium text-muted-foreground text-xs">
              {t("automations.columnNext")}
            </h3>
            <span className="text-muted-foreground text-xs">
              {schedule.primary}
              {schedule.secondary === null ? null : ` · ${schedule.secondary}`}
            </span>
          </div>

          {automation.enabled ? (
            <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-semibold text-2xl tabular-nums">
                {formatLongDate(automation.dueAt, language)}
              </span>
              <span className="text-muted-foreground text-sm tabular-nums">
                · {formatClock(automation.dueAt, language)}
              </span>
            </div>
          ) : (
            <div className="mt-2 flex items-center gap-2 text-muted-foreground">
              <PauseIcon aria-hidden className="size-4" />
              <span className="font-medium text-base">
                {t("automations.paused")}
              </span>
            </div>
          )}
        </section>

        <section className="border-border border-t py-5">
          <h3 className="font-medium text-muted-foreground text-xs">
            {t("automations.form.prompt")}
          </h3>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">
            {automation.prompt}
          </p>
        </section>

        <section className="border-border border-t py-5">
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-6 gap-y-3">
            <Fact label={t("automations.form.bot")}>{automation.botName}</Fact>
            <Fact label={t("automations.columnProject")}>
              {automation.projectName ?? t("automations.noProject")}
            </Fact>
            <Fact label={t("automations.form.outputMode")}>
              {t(OUTPUT_MODE_KEYS[automation.outputMode])}
            </Fact>
            <Fact label={copy.runs}>
              {automation.sessionCount > 0 ? (
                <span className="tabular-nums">{automation.sessionCount}</span>
              ) : (
                copy.noRuns
              )}
            </Fact>
            <Fact label={copy.lastActivity}>
              {automation.sessionCount > 0
                ? formatLastActivity(automation.lastActivity, language)
                : copy.noRuns}
            </Fact>
          </dl>

          {automation.sourceSessionId === null ? null : (
            <a
              className="mt-5 inline-flex items-center gap-1.5 text-muted-foreground text-xs hover:text-foreground"
              href={`/sessions/${automation.sourceSessionId}`}
            >
              <MessageSquareIcon aria-hidden className="size-3.5" />
              {t("automations.columnSource")}
            </a>
          )}
        </section>
      </div>
    </section>
  );
}

export function DossierPage({ model }: { readonly model: PrototypeModel }) {
  const { t, i18n } = useTranslation();
  const ordered = orderAutomations(model.automations);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const preferred =
    ordered.find((automation) => automation.waitReview > 0) ??
    ordered[0] ??
    null;
  const selected =
    ordered.find((automation) => automation.id === selectedId) ?? preferred;
  const activeId = selected?.id;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between gap-4 border-border border-b px-6 py-4">
        <h1 className="font-semibold text-lg">{t("automations.title")}</h1>
        <Button onClick={model.onCreate} size="sm" type="button">
          <PlusIcon />
          {t("automations.newAutomation")}
        </Button>
      </header>

      {model.automations.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyAutomations onCreate={model.onCreate} />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-56 shrink-0 flex-col border-border border-r sm:flex lg:w-72">
            <ul className="scroll-fade min-h-0 flex-1 overflow-y-auto p-2">
              {ordered.map((automation) => (
                <DossierListItem
                  automation={automation}
                  key={automation.id}
                  language={i18n.language}
                  now={model.now}
                  onSelect={() => {
                    setSelectedId(automation.id);
                  }}
                  selected={automation.id === activeId}
                />
              ))}
            </ul>
          </aside>

          {selected === null ? null : (
            <DossierDetail
              automation={selected}
              language={i18n.language}
              model={model}
            />
          )}
        </div>
      )}
    </div>
  );
}
