import { APPROVAL_POLICIES } from "@workspace/agent-client";
import z from "zod";

import {
  MAX_TRANSCRIPT_PAGE_SIZE,
  MAX_TURN_STEP_PAGE_SIZE,
} from "../../storage/sqlite-store";

export const listSessionTurnsSchema = z.object({
  sessionId: z.string(),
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

/** The values of the Approval Policy. The database column is text, so this check guards it. */
export const approvalPolicySchema = z.enum(APPROVAL_POLICIES);

export const inboxItemIdSchema = z.object({
  sessionId: z.string(),
  itemId: z.string(),
});
