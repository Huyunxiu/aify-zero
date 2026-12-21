import type {
  AgentAssistantTurn,
  AgentToolSet,
  TurnArtifactSummary,
  TurnSummary,
} from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { ChevronRightIcon, Maximize2Icon } from "@workspace/ui/icons";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import { useTranslation } from "react-i18next";

import { ArtifactKindIcon } from "./preview/artifact-kind-icon";
import { ARTIFACT_UI_FEATURES } from "./preview/artifact-ui-features";
import { useOpenArtifactPage } from "./preview/artifact-url";

/** Collect unique Artifact pointers from persisted `TurnSummary` and live streaming step parts. */
export function collectTurnArtifacts(
  turn: AgentAssistantTurn<AgentToolSet>,
  summary?: TurnSummary
): TurnArtifactSummary[] {
  const byRevision = new Map<string, TurnArtifactSummary>();

  for (const item of summary?.artifacts ?? []) {
    byRevision.set(`${item.artifactId}:${item.revisionNumber}`, item);
  }

  for (const step of turn.content) {
    if (step.type !== "assistant") {
      continue;
    }
    for (const part of step.content) {
      if (
        part.type !== "tool-present-artifact" ||
        part.state !== "output-available" ||
        part.output.code !== "ok"
      ) {
        continue;
      }
      const artifact = part.output.metadata?.artifact;
      if (artifact) {
        byRevision.set(
          `${artifact.artifactId}:${artifact.revisionNumber}`,
          artifact
        );
      }
    }
  }

  return [...byRevision.values()];
}

export type ArtifactStripProps = {
  readonly artifacts: readonly TurnArtifactSummary[];
  readonly sessionId?: string;
  readonly onOpenArtifact?: (target: {
    readonly artifactId: string;
    readonly revisionNumber?: number;
  }) => void;
};

/** Compact horizontal row of Artifact cards displayed at the bottom of an assistant turn. */
export function ArtifactStrip({
  artifacts,
  sessionId,
  onOpenArtifact,
}: ArtifactStripProps) {
  const { t } = useTranslation();
  const openArtifactPage = useOpenArtifactPage();
  const openPageLabel = hasDesktopBridge()
    ? t("artifacts.openFullScreen")
    : t("artifacts.openInNewTab");

  if (artifacts.length === 0) {
    return null;
  }

  return (
    <div
      aria-label={t("artifacts.stripLabel")}
      className="flex flex-wrap gap-2"
      data-part="artifact-strip"
    >
      {artifacts.map((item) => (
        <div
          className="inline-flex max-w-full items-center overflow-hidden rounded-lg border border-border bg-card transition-colors hover:bg-accent/60"
          key={`${item.artifactId}:${item.revisionNumber}`}
        >
          <button
            className="inline-flex min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:text-accent-foreground active:scale-[0.98]"
            onClick={() =>
              onOpenArtifact?.({
                artifactId: item.artifactId,
                revisionNumber: item.revisionNumber,
              })
            }
            type="button"
          >
            <ArtifactKindIcon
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
          {ARTIFACT_UI_FEATURES.fullscreenPage && sessionId ? (
            <button
              aria-label={openPageLabel}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center border-l border-border px-2 py-1.5 text-muted-foreground transition-colors hover:text-foreground"
              onClick={() =>
                openArtifactPage({
                  sessionId,
                  artifactId: item.artifactId,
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
