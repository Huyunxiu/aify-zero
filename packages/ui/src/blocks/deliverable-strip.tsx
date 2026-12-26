import type {
  AgentAssistantTurn,
  AgentToolSet,
  TurnDeliverableSummary,
  TurnSummary,
} from "@workspace/agent-client";
import { normalizeDeliverableKind } from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { ChevronRightIcon, Maximize2Icon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import { DeliverableKindIcon } from "./preview/deliverable-kind-icon";
import { DELIVERABLE_UI_FEATURES } from "./preview/deliverable-ui-features";
import {
  useDeliverablePageActionLabel,
  useOpenDeliverablePage,
} from "./preview/deliverable-url";

/** Collect unique Deliverable pointers from persisted `TurnSummary` (including legacy rows) and live step parts. */
export function collectTurnDeliverables(
  turn: AgentAssistantTurn<AgentToolSet>,
  summary?: TurnSummary
): TurnDeliverableSummary[] {
  const byRevision = new Map<string, TurnDeliverableSummary>();

  for (const item of summary?.deliverables ?? []) {
    byRevision.set(`${item.deliverableId}:${item.revisionNumber}`, {
      ...item,
      kind: normalizeDeliverableKind(item.kind),
    });
  }
  for (const legacy of summary?.artifacts ?? []) {
    const id = legacy.deliverableId ?? legacy.artifactId;
    if (!id) {
      continue;
    }
    const key = `${id}:${legacy.revisionNumber}`;
    if (!byRevision.has(key)) {
      byRevision.set(key, {
        deliverableId: id,
        key: legacy.key,
        revisionNumber: legacy.revisionNumber,
        title: legacy.title,
        kind: normalizeDeliverableKind(legacy.kind),
        ...(legacy.thumbPath === undefined
          ? {}
          : { thumbPath: legacy.thumbPath }),
      });
    }
  }

  for (const step of turn.content) {
    if (step.type !== "assistant") {
      continue;
    }
    for (const part of step.content) {
      if (
        part.type !== "tool-present-deliverable" ||
        part.state !== "output-available" ||
        part.output.code !== "ok"
      ) {
        continue;
      }
      const deliverable = part.output.metadata?.deliverable;
      if (deliverable) {
        byRevision.set(
          `${deliverable.deliverableId}:${deliverable.revisionNumber}`,
          deliverable
        );
      }
    }
  }

  return [...byRevision.values()];
}

export type DeliverableStripProps = {
  readonly deliverables: readonly TurnDeliverableSummary[];
  readonly sessionId?: string;
  readonly onOpenDeliverable?: (target: {
    readonly deliverableId: string;
    readonly revisionNumber?: number;
  }) => void;
};

/** Compact horizontal row of Output cards displayed at the bottom of an assistant turn. */
export function DeliverableStrip({
  deliverables,
  sessionId,
  onOpenDeliverable,
}: DeliverableStripProps) {
  const { t } = useTranslation();
  const openDeliverablePage = useOpenDeliverablePage();
  const openPageLabel = useDeliverablePageActionLabel();

  if (deliverables.length === 0) {
    return null;
  }

  return (
    <div
      aria-label={t("outputs.stripLabel")}
      className="flex flex-wrap gap-2"
      data-part="deliverable-strip"
    >
      {deliverables.map((item) => (
        <div
          className="inline-flex max-w-full items-center overflow-hidden rounded-lg border border-border bg-card transition-colors hover:bg-accent/60"
          key={`${item.deliverableId}:${item.revisionNumber}`}
        >
          <button
            className="inline-flex min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:text-accent-foreground active:scale-[0.98]"
            onClick={() =>
              onOpenDeliverable?.({
                deliverableId: item.deliverableId,
                revisionNumber: item.revisionNumber,
              })
            }
            type="button"
          >
            <DeliverableKindIcon
              className="size-4 shrink-0 text-muted-foreground"
              kind={item.kind}
            />
            <span className="max-w-48 truncate font-medium text-foreground text-xs">
              {item.title}
            </span>
            <Badge className="h-4 px-1.5 text-xs" variant="secondary">
              v{item.revisionNumber}
            </Badge>
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
          {DELIVERABLE_UI_FEATURES.fullscreenPage && sessionId ? (
            <button
              aria-label={openPageLabel}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center border-l border-border px-2 py-1.5 text-muted-foreground transition-colors hover:text-foreground"
              onClick={() =>
                openDeliverablePage({
                  sessionId,
                  deliverableId: item.deliverableId,
                  revisionNumber: item.revisionNumber,
                })
              }
              title={openPageLabel}
              type="button"
            >
              <Maximize2Icon className="size-3.5" />
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
