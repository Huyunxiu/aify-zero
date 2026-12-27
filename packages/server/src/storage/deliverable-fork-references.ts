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

/** Source Deliverable id to the Fork's own Deliverable id. */
export type ForkDeliverableReferences = ReadonlyMap<string, string>;

function mappedDeliverableId(
  deliverableId: string,
  forkReferences: ForkDeliverableReferences
): string | undefined {
  const mapped = forkReferences.get(deliverableId);
  return mapped === undefined || mapped === deliverableId ? undefined : mapped;
}

/** Rewrite Deliverable ids inside one settled `tool-present-deliverable` step. */
function mapAgentStepDeliverableReferences<T extends AgentStep<AgentToolSet>>(
  step: T,
  forkReferences: ForkDeliverableReferences
): T {
  if (step.type !== "assistant" || forkReferences.size === 0) {
    return step;
  }

  let changed = false;
  const content = step.content.map((part) => {
    if (
      part.type !== "tool-present-deliverable" ||
      part.state !== "output-available"
    ) {
      return part;
    }
    const deliverable = part.output.metadata?.deliverable;
    if (deliverable === undefined) {
      return part;
    }
    const deliverableId = mappedDeliverableId(
      deliverable.deliverableId,
      forkReferences
    );
    if (deliverableId === undefined) {
      return part;
    }

    changed = true;
    return {
      ...part,
      output: {
        ...part.output,
        metadata: {
          ...part.output.metadata,
          deliverable: { ...deliverable, deliverableId },
        },
      },
    };
  });

  return changed ? ({ ...step, content } as T) : step;
}

/** Rewrite Deliverable ids in every assistant step of one turn. */
function mapAgentTurnDeliverableReferences(
  turn: AgentTurn<AgentToolSet>,
  forkReferences: ForkDeliverableReferences
): AgentTurn<AgentToolSet> {
  if (turn.type !== "assistant" || forkReferences.size === 0) {
    return turn;
  }

  let changed = false;
  const content = turn.content.map((step) => {
    const mapped = mapAgentStepDeliverableReferences(step, forkReferences);
    if (mapped !== step) {
      changed = true;
    }
    return mapped;
  });

  return changed ? { ...turn, content } : turn;
}

/** Rewrite Deliverable pointers inside one Turn Summary. */
function mapTurnSummaryDeliverableReferences<T extends TurnSummary | null>(
  summary: T,
  forkReferences: ForkDeliverableReferences
): T {
  if (
    summary === null ||
    forkReferences.size === 0 ||
    summary.deliverables === undefined
  ) {
    return summary;
  }

  let changed = false;
  const deliverables = summary.deliverables.map((deliverable) => {
    const deliverableId = mappedDeliverableId(
      deliverable.deliverableId,
      forkReferences
    );
    if (deliverableId === undefined) {
      return deliverable;
    }
    changed = true;
    return { ...deliverable, deliverableId };
  });

  return changed ? ({ ...summary, deliverables } as T) : summary;
}

/** Rewrite every Deliverable pointer in one stored turn. */
export function mapTurnRecordDeliverableReferences(
  turn: TurnRecord,
  forkReferences: ForkDeliverableReferences
): TurnRecord {
  if (forkReferences.size === 0) {
    return turn;
  }

  const summary = mapTurnSummaryDeliverableReferences(
    turn.summary,
    forkReferences
  );
  const content = mapAgentTurnDeliverableReferences(
    turn.content,
    forkReferences
  );
  if (summary === turn.summary && content === turn.content) {
    return turn;
  }
  return { ...turn, summary, content };
}

function mapNumberedStepDeliverableReferences(
  step: NumberedStep,
  forkReferences: ForkDeliverableReferences
): NumberedStep {
  const mapped = mapAgentStepDeliverableReferences(step.step, forkReferences);
  return mapped === step.step ? step : { ...step, step: mapped };
}

/** Rewrite Deliverable pointers in one transcript page. */
export function mapTranscriptPageDeliverableReferences(
  page: TranscriptPage,
  forkReferences: ForkDeliverableReferences
): TranscriptPage {
  if (forkReferences.size === 0) {
    return page;
  }

  let changed = false;
  const items = page.items.map((item) => {
    const summary = mapTurnSummaryDeliverableReferences(
      item.summary,
      forkReferences
    );
    const surfacedSteps = item.surfacedSteps.map((step) =>
      mapNumberedStepDeliverableReferences(step, forkReferences)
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

/** Rewrite Deliverable pointers in one Turn Summary row. */
export function mapTurnSummaryEntryDeliverableReferences(
  entry: TurnSummaryEntry,
  forkReferences: ForkDeliverableReferences
): TurnSummaryEntry {
  const summary = mapTurnSummaryDeliverableReferences(
    entry.summary,
    forkReferences
  );
  return summary === entry.summary ? entry : { ...entry, summary };
}

/** Rewrite Deliverable pointers in a page of one turn's steps. */
export function mapTurnStepPageDeliverableReferences(
  page: TurnStepPage,
  forkReferences: ForkDeliverableReferences
): TurnStepPage {
  if (forkReferences.size === 0) {
    return page;
  }

  let changed = false;
  const steps = page.steps.map((step) => {
    const mapped = mapNumberedStepDeliverableReferences(step, forkReferences);
    if (mapped !== step) {
      changed = true;
    }
    return mapped;
  });

  return changed ? { ...page, steps } : page;
}
