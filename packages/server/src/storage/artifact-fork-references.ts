import type {
  AgentStep,
  AgentToolSet,
  AgentTurn,
  NumberedStep,
  TurnSummary,
} from "@workspace/agent-client";
import type {
  TranscriptPage,
  TurnRecord,
  TurnStepPage,
  TurnSummaryEntry,
} from "@workspace/agent/store";

/** Source Artifact id to the Fork's own Artifact id. */
export type ForkArtifactReferences = ReadonlyMap<string, string>;

function mappedArtifactId(
  artifactId: string,
  forkReferences: ForkArtifactReferences
): string | undefined {
  const mapped = forkReferences.get(artifactId);
  return mapped === undefined || mapped === artifactId ? undefined : mapped;
}

/**
 * Rewrite the Artifact ids in one assistant step from source ids to Fork ids.
 *
 * Only a settled `tool-present-artifact` output holds an Artifact reference.
 * Every other step and part returns unchanged.
 */
function mapAgentStepArtifactReferences<T extends AgentStep<AgentToolSet>>(
  step: T,
  forkReferences: ForkArtifactReferences
): T {
  if (step.type !== "assistant" || forkReferences.size === 0) {
    return step;
  }

  let changed = false;
  const content = step.content.map((part) => {
    if (
      part.type !== "tool-present-artifact" ||
      part.state !== "output-available"
    ) {
      return part;
    }
    const artifact = part.output.metadata?.artifact;
    if (artifact === undefined) {
      return part;
    }
    const artifactId = mappedArtifactId(artifact.artifactId, forkReferences);
    if (artifactId === undefined) {
      return part;
    }

    changed = true;
    return {
      ...part,
      output: {
        ...part.output,
        metadata: {
          ...part.output.metadata,
          artifact: { ...artifact, artifactId },
        },
      },
    };
  });

  return changed ? ({ ...step, content } as T) : step;
}

/** Rewrite the Artifact ids in every assistant step of one turn. */
function mapAgentTurnArtifactReferences(
  turn: AgentTurn<AgentToolSet>,
  forkReferences: ForkArtifactReferences
): AgentTurn<AgentToolSet> {
  if (turn.type !== "assistant" || forkReferences.size === 0) {
    return turn;
  }

  let changed = false;
  const content = turn.content.map((step) => {
    const mapped = mapAgentStepArtifactReferences(step, forkReferences);
    if (mapped !== step) {
      changed = true;
    }
    return mapped;
  });

  return changed ? { ...turn, content } : turn;
}

/** Rewrite the Artifact pointers in one Turn Summary. */
function mapTurnSummaryArtifactReferences<T extends TurnSummary | null>(
  summary: T,
  forkReferences: ForkArtifactReferences
): T {
  if (
    summary === null ||
    forkReferences.size === 0 ||
    summary.artifacts === undefined
  ) {
    return summary;
  }

  let changed = false;
  const artifacts = summary.artifacts.map((artifact) => {
    const artifactId = mappedArtifactId(artifact.artifactId, forkReferences);
    if (artifactId === undefined) {
      return artifact;
    }
    changed = true;
    return { ...artifact, artifactId };
  });

  return changed ? ({ ...summary, artifacts } as T) : summary;
}

/** Rewrite every Artifact pointer in one stored turn. */
export function mapTurnRecordArtifactReferences(
  turn: TurnRecord,
  forkReferences: ForkArtifactReferences
): TurnRecord {
  if (forkReferences.size === 0) {
    return turn;
  }

  const summary = mapTurnSummaryArtifactReferences(
    turn.summary,
    forkReferences
  );
  const content = mapAgentTurnArtifactReferences(turn.content, forkReferences);
  if (summary === turn.summary && content === turn.content) {
    return turn;
  }
  return { ...turn, summary, content };
}

function mapNumberedStepArtifactReferences(
  step: NumberedStep,
  forkReferences: ForkArtifactReferences
): NumberedStep {
  const mapped = mapAgentStepArtifactReferences(step.step, forkReferences);
  return mapped === step.step ? step : { ...step, step: mapped };
}

/** Rewrite the Artifact pointers in one transcript row. */
export function mapTranscriptPageArtifactReferences(
  page: TranscriptPage,
  forkReferences: ForkArtifactReferences
): TranscriptPage {
  if (forkReferences.size === 0) {
    return page;
  }

  let changed = false;
  const items = page.items.map((item) => {
    const summary = mapTurnSummaryArtifactReferences(
      item.summary,
      forkReferences
    );
    const surfacedSteps = item.surfacedSteps.map((step) =>
      mapNumberedStepArtifactReferences(step, forkReferences)
    );
    const rowChanged =
      summary !== item.summary ||
      surfacedSteps.some((step, index) => step !== item.surfacedSteps[index]);
    if (!rowChanged) {
      return item;
    }
    changed = true;
    return { ...item, summary, surfacedSteps };
  });

  return changed ? { ...page, items } : page;
}

/** Rewrite the Artifact pointers in one Turn Summary row. */
export function mapTurnSummaryEntryArtifactReferences(
  entry: TurnSummaryEntry,
  forkReferences: ForkArtifactReferences
): TurnSummaryEntry {
  const summary = mapTurnSummaryArtifactReferences(
    entry.summary,
    forkReferences
  );
  return summary === entry.summary ? entry : { ...entry, summary };
}

/** Rewrite the Artifact pointers in a page of one turn's steps. */
export function mapTurnStepPageArtifactReferences(
  page: TurnStepPage,
  forkReferences: ForkArtifactReferences
): TurnStepPage {
  if (forkReferences.size === 0) {
    return page;
  }

  let changed = false;
  const steps = page.steps.map((step) => {
    const mapped = mapNumberedStepArtifactReferences(step, forkReferences);
    if (mapped !== step) {
      changed = true;
    }
    return mapped;
  });

  return changed ? { ...page, steps } : page;
}
