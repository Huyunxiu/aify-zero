import z from "zod";

export const listSessionDeliverablesInput = z.object({
  sessionId: z.string().min(1),
  includeArchived: z.boolean().optional(),
});

export const getDeliverableInput = z.object({
  deliverableId: z.string().min(1),
});

export const archiveDeliverableInput = z.object({
  deliverableId: z.string().min(1),
  archived: z.boolean(),
});

export const deleteDeliverableRevisionInput = z.object({
  deliverableId: z.string().min(1),
  revisionId: z.string().min(1),
});

export const deleteDeliverableInput = z.object({
  deliverableId: z.string().min(1),
});

export const restoreDeliverableInput = z.object({
  deliverableId: z.string().min(1),
  revisionId: z.string().min(1),
  targetPath: z.string().min(1).optional(),
});

export const prepareLocalOpenDeliverableInput = z.object({
  deliverableId: z.string().min(1),
  revisionId: z.string().min(1),
});

export const createStaticHtmlPreviewTicketInput = z.discriminatedUnion(
  "source",
  [
    z.object({
      source: z.literal("deliverable"),
      sessionId: z.string().min(1),
      revisionId: z.string().min(1),
      entryPath: z.string().min(1),
    }),
    z.object({
      source: z.literal("workspace"),
      sessionId: z.string().min(1),
      path: z.string().min(1),
    }),
  ]
);
