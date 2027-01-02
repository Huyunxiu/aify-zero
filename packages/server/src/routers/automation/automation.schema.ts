import { recurrenceDraftSchema } from "@workspace/agent";
import {
  AUTOMATION_NAME_MAX_LENGTH,
  AUTOMATION_OUTPUT_MODES,
  AUTOMATION_PROMPT_MAX_LENGTH,
  APPROVAL_POLICIES,
  automationRunGuardOverrideSchema,
  botEffortSchema,
  botModelRefSchema,
} from "@workspace/agent-client";
import z from "zod";

/**
 * The rule a person writes.
 *
 * The time zone is optional here: the store freezes the user's setting into the
 * rule at write time, so the calendar arithmetic never reads the setting again
 * (ADR 0031).
 */
export const automationRecurrenceSchema = recurrenceDraftSchema;

export const automationPromptSchema = z
  .string()
  .trim()
  .min(1)
  .max(AUTOMATION_PROMPT_MAX_LENGTH);

export const automationNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(AUTOMATION_NAME_MAX_LENGTH);

/** The fields every create sends. */
export const automationCreateSchema = z
  .object({
    prompt: automationPromptSchema,
    name: automationNameSchema.nullable().optional(),
    botId: z.string().min(1),
    projectId: z.string().min(1).nullable().optional(),
    computerId: z.string().min(1).nullable().optional(),
    model: botModelRefSchema.nullable().optional(),
    modelEffort: botEffortSchema.nullable().optional(),
    approvalPolicy: z.enum(APPROVAL_POLICIES).optional(),
    outputMode: z.enum(AUTOMATION_OUTPUT_MODES).optional(),
    recurrence: automationRecurrenceSchema,
    startsAt: z.number().int().nullable().optional(),
    endsAt: z.number().int().nullable().optional(),
    runGuard: automationRunGuardOverrideSchema.nullable().optional(),
  })
  .strict();

/**
 * The fields a change may carry.
 *
 * An absent field keeps its value; a `null` clears a nullable one. The id is in
 * the path, so the body does not repeat it.
 */
export const automationUpdateSchema = z
  .object({
    prompt: automationPromptSchema.optional(),
    botId: z.string().min(1).optional(),
    name: automationNameSchema.nullable().optional(),
    projectId: z.string().min(1).nullable().optional(),
    computerId: z.string().min(1).nullable().optional(),
    model: botModelRefSchema.nullable().optional(),
    modelEffort: botEffortSchema.nullable().optional(),
    approvalPolicy: z.enum(APPROVAL_POLICIES).optional(),
    outputMode: z.enum(AUTOMATION_OUTPUT_MODES).optional(),
    recurrence: automationRecurrenceSchema.optional(),
    startsAt: z.number().int().nullable().optional(),
    endsAt: z.number().int().nullable().optional(),
    enabled: z.boolean().optional(),
    runGuard: automationRunGuardOverrideSchema.nullable().optional(),
  })
  .strict();

export type AutomationCreateBody = z.infer<typeof automationCreateSchema>;
export type AutomationUpdateBody = z.infer<typeof automationUpdateSchema>;
