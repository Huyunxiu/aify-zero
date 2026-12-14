import type {
  AgentAssistantTurn,
  AgentToolSet,
  TurnArtifactSummary,
  TurnSummary,
} from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ArtifactKindIcon } from "./preview/artifact-kind-icon";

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
  readonly onOpenArtifact?: (target: {
    readonly artifactId: string;
    readonly revisionNumber?: number;
  }) => void;
};

/** Compact horizontal row of Artifact cards displayed at the bottom of an assistant turn. */
export function ArtifactStrip({
  artifacts,
  onOpenArtifact,
}: ArtifactStripProps) {
  const { t } = useTranslation();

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
        <button
          className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-left transition-colors hover:bg-accent hover:text-accent-foreground active:scale-[0.98]"
          key={`${item.artifactId}:${item.revisionNumber}`}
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
          <Badge className="h-4 px-1.5 text-[10px]" variant="secondary">
            v{item.revisionNumber}
          </Badge>
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </div>
  );
}
