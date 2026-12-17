import { Button } from "@workspace/ui/components/button";
import { Switch } from "@workspace/ui/components/switch";
import { cn } from "@workspace/ui/lib/utils";
import {
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Repeat2Icon,
  TrashIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { dayLabel, formatClock } from "./prototype-format";
import {
  EmptyAutomations,
  IconAction,
  OutputBadge,
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "./prototype-shared";

type AgendaGroup = {
  readonly key: string;
  readonly label: string;
  readonly items: PrototypeAutomation[];
  readonly paused: boolean;
};

const groupAgenda = (
  automations: readonly PrototypeAutomation[],
  now: number,
  language: string,
  copy: ReturnType<typeof usePrototypeCopy>,
  pausedLabel: string
): AgendaGroup[] => {
  const groups = new Map<string, AgendaGroup>();

  for (const automation of automations) {
    if (!automation.enabled) {
      continue;
    }

    const date = new Date(automation.dueAt);
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    const current = groups.get(key);

    if (current === undefined) {
      groups.set(key, {
        items: [automation],
        key,
        label: dayLabel(automation.dueAt, now, language, copy),
        paused: false,
      });
    } else {
      current.items.push(automation);
    }
  }

  const ordered = [...groups.values()].toSorted(
    (left, right) => (left.items[0]?.dueAt ?? 0) - (right.items[0]?.dueAt ?? 0)
  );
  const paused = automations
    .filter((automation) => !automation.enabled)
    .toSorted((left, right) => left.dueAt - right.dueAt);

  if (paused.length > 0) {
    ordered.push({
      items: paused,
      key: "paused",
      label: pausedLabel,
      paused: true,
    });
  }

  return ordered;
};

function AgendaRow({
  automation,
  model,
}: {
  readonly automation: PrototypeAutomation;
  readonly model: PrototypeModel;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const running = model.runningIds.has(automation.id);

  return (
    <li className="grid grid-cols-[4.25rem_1.25rem_minmax(0,1fr)] gap-x-3 py-4">
      <div className="text-right text-muted-foreground text-xs tabular-nums">
        {automation.enabled ? (
          <time
            className="block pt-0.5 font-medium text-sm text-foreground"
            dateTime={new Date(automation.dueAt).toISOString()}
          >
            {formatClock(automation.dueAt, i18n.language)}
          </time>
        ) : (
          <PauseIcon
            aria-hidden
            className="ml-auto mt-1 size-3.5 text-muted-foreground/60"
          />
        )}
      </div>

      <div
        className={cn(
          "relative border-border border-l",
          !automation.enabled && "border-dashed"
        )}
      >
        <span
          aria-hidden
          className={cn(
            "absolute top-1 left-0 size-2.5 -translate-x-1/2 rounded-full border-2 border-background",
            automation.enabled ? "bg-primary" : "bg-muted-foreground/35"
          )}
        />
      </div>

      <div className="min-w-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-medium text-sm">{automation.name}</h3>
              <ReviewBadge count={automation.waitReview} />
            </div>
            <p className="mt-1 line-clamp-2 text-muted-foreground text-sm">
              {automation.prompt}
            </p>
          </div>

          <Switch
            aria-label={t("automations.enabled")}
            checked={automation.enabled}
            onCheckedChange={(checked) => {
              model.onToggle(automation.id, checked);
            }}
          />
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
          <span className="inline-flex items-center gap-1">
            <Repeat2Icon aria-hidden className="size-3.5" />
            <span>
              {schedule.primary}
              {schedule.secondary === null ? null : ` · ${schedule.secondary}`}
            </span>
          </span>
          <span>{automation.botName}</span>
          <span>{automation.projectName ?? t("automations.noProject")}</span>
          <OutputBadge mode={automation.outputMode} />

          <span className="ml-auto flex items-center">
            <IconAction
              disabled={running}
              label={t("automations.runNow")}
              loading={running}
              onClick={() => {
                model.onRunNow(automation);
              }}
            >
              <PlayIcon />
            </IconAction>
            <IconAction
              label={copy.edit}
              onClick={() => {
                model.onEdit(automation);
              }}
            >
              <PencilIcon />
            </IconAction>
            <IconAction
              destructive
              label={t("automations.delete")}
              onClick={() => {
                model.onDelete(automation);
              }}
            >
              <TrashIcon />
            </IconAction>
          </span>
        </div>
      </div>
    </li>
  );
}

export function AgendaPage({ model }: { readonly model: PrototypeModel }) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const groups = groupAgenda(
    model.automations,
    model.now,
    i18n.language,
    copy,
    t("automations.paused")
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="px-6 pt-5 pb-3">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4">
          <h1 className="font-semibold text-lg">{t("automations.title")}</h1>
          <Button onClick={model.onCreate} size="sm" type="button">
            <PlusIcon />
            {t("automations.newAutomation")}
          </Button>
        </div>
      </header>

      <div className="scroll-fade min-h-0 flex-1 overflow-y-auto">
        {model.automations.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <EmptyAutomations onCreate={model.onCreate} />
          </div>
        ) : (
          <div className="mx-auto w-full max-w-5xl px-6 pb-24">
            {groups.map((group) => (
              <section aria-label={group.label} key={group.key}>
                <div className="flex items-center gap-2 px-2 pt-4 pb-1.5">
                  <h2 className="font-medium text-muted-foreground text-xs">
                    {group.label}
                  </h2>
                  <span className="text-muted-foreground/60 text-xs tabular-nums">
                    {group.items.length}
                  </span>
                </div>

                <ol className="border-border border-t">
                  {group.items.map((automation) => (
                    <AgendaRow
                      automation={automation}
                      key={automation.id}
                      model={model}
                    />
                  ))}
                </ol>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
