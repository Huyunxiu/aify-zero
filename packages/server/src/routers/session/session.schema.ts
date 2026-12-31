import {
  ACTION_CATEGORY_BITS,
  APPROVAL_POLICIES,
  MAX_STEP_LIMIT_PER_TURN,
  STEP_FACET_BITS,
} from "@workspace/agent-client";
import type { ActionCategory, StepFacet } from "@workspace/agent-client";
import z from "zod";

import {
  MAX_TRANSCRIPT_PAGE_SIZE,
  MAX_TURN_STEP_PAGE_SIZE,
} from "../../storage/sqlite-store";
import { modelRefSchema } from "../settings/settings.schema";

export const listSessionTurnsSchema = z.object({
  sessionId: z.string(),
});

const STEP_FACET_KEYS = Object.keys(STEP_FACET_BITS) as [
  StepFacet,
  ...StepFacet[],
];
const ACTION_CATEGORY_KEYS = Object.keys(ACTION_CATEGORY_BITS) as [
  ActionCategory,
  ...ActionCategory[],
];

export const viewProjectionSchema = z.object({
  preset: z.enum(["concise", "standard", "detailed"]).optional(),
  includeFacets: z.array(z.enum(STEP_FACET_KEYS)).optional(),
  includeActionCategories: z.array(z.enum(ACTION_CATEGORY_KEYS)).optional(),
  includeTags: z.array(z.string().min(1).max(160)).max(32).optional(),
  stepLimitPerTurn: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_STEP_LIMIT_PER_TURN)
    .optional(),
});

export const listSessionTranscriptSchema = z.object({
  sessionId: z.string(),
  beforeTurnId: z.string().optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_TRANSCRIPT_PAGE_SIZE)
    .optional(),
  projection: viewProjectionSchema.optional(),
});

export const listTurnStepsSchema = z
  .object({
    sessionId: z.string(),
    turnId: z.string(),
    beforeStepSeq: z.coerce.number().int().min(0).optional(),
    afterStepSeq: z.coerce.number().int().min(0).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_TURN_STEP_PAGE_SIZE)
      .optional(),
  })
  .refine(
    (value) =>
      value.beforeStepSeq === undefined || value.afterStepSeq === undefined,
    { message: "Pass either beforeStepSeq or afterStepSeq, not both." }
  );

export const forkSessionSchema = z.object({
  sessionId: z.string(),
  turnId: z.string().optional(),
});

export type ForkSessionType = z.infer<typeof forkSessionSchema>;

/** The file a first Side Session prompt carries, in the shape a Composer sends. */
export const sideSessionFileSchema = z.object({
  filename: z.string().optional(),
  mediaType: z.string().min(1),
  url: z.string().min(1),
});

/**
 * Create a Side Session under `{sessionId}`, with its first prompt when present.
 *
 * A prompt needs a model, because the run that answers it starts at once. The
 * host may be busy: a Side Session does not wait on the host's run lock.
 */
export const createSideSessionSchema = z
  .object({
    /** The host session. */
    sessionId: z.string(),
    text: z.string().optional(),
    files: z.array(sideSessionFileSchema).optional(),
    model: modelRefSchema.optional(),
    modelEffort: z.string().optional(),
  })
  .refine(
    (value) =>
      (value.text ?? "").length === 0 && (value.files ?? []).length === 0
        ? true
        : value.model !== undefined,
    { message: "A first prompt needs a model." }
  );

export type CreateSideSessionType = z.infer<typeof createSideSessionSchema>;

export const sideSessionHostSchema = z.object({
  sessionId: z.string(),
});

/** The values of the Approval Policy. The database column is text, so this check guards it. */
export const approvalPolicySchema = z.enum(APPROVAL_POLICIES);

export const inboxItemIdSchema = z.object({
  sessionId: z.string(),
  itemId: z.string(),
});
