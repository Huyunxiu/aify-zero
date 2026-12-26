import type {
  DeliverableDetail,
  DeliverableRevision,
} from "@workspace/agent-client";

export type DeliverableRevisionPin = {
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
};

export type ResolveDeliverableRevisionInput = DeliverableRevisionPin & {
  readonly detail: DeliverableDetail | undefined;
  readonly expectedSessionId?: string;
  readonly selectedRevisionId?: string | null;
};

export type ResolvedDeliverableRevision = {
  readonly activeRevision: DeliverableRevision | undefined;
  readonly latestRevision: DeliverableRevision | undefined;
  readonly pinnedRevision: DeliverableRevision | undefined;
};

/** Identify one pinned revision so a caller can report it missing once. */
export function deliverableRevisionPinKey(
  pin: DeliverableRevisionPin
): string | null {
  if (pin.pinnedRevisionNumber !== undefined) {
    return `number:${pin.pinnedRevisionNumber}`;
  }
  if (pin.pinnedRevisionId !== undefined) {
    return `id:${pin.pinnedRevisionId}`;
  }
  return null;
}

/**
 * Resolve the Deliverable Revision that a detail view shows. A selected revision
 * wins over the pin, and the pin wins over the latest revision. A missing pin
 * falls back to the latest revision; the caller reports the miss.
 */
export function resolveDeliverableRevision(
  input: ResolveDeliverableRevisionInput
): ResolvedDeliverableRevision {
  const { detail, expectedSessionId, selectedRevisionId } = input;
  if (
    detail === undefined ||
    (expectedSessionId !== undefined && detail.sessionId !== expectedSessionId)
  ) {
    return {
      activeRevision: undefined,
      latestRevision: undefined,
      pinnedRevision: undefined,
    };
  }

  const { revisions } = detail;
  const latestRevision = revisions.at(-1) ?? detail.currentRevision;
  const pinnedRevision =
    input.pinnedRevisionNumber !== undefined
      ? revisions.find(
          (revision) => revision.revisionNumber === input.pinnedRevisionNumber
        )
      : input.pinnedRevisionId !== undefined
        ? revisions.find((revision) => revision.id === input.pinnedRevisionId)
        : undefined;
  const selectedRevision =
    selectedRevisionId === undefined || selectedRevisionId === null
      ? undefined
      : revisions.find((revision) => revision.id === selectedRevisionId);

  return {
    activeRevision: selectedRevision ?? pinnedRevision ?? latestRevision,
    latestRevision,
    pinnedRevision,
  };
}
