import { MEMORY_SCOPES } from "@workspace/agent-client";
import z from "zod";

/**
 * Maximum body size one HTTP Memory write accepts before schema validation
 * rejects it. Individual note byte limits are enforced in ScopedMemoryStore.
 */
export const MAX_MEMORY_FILE_BYTES = 1024 * 1024;

export const memoryScopeSchema = z.enum(MEMORY_SCOPES);

export const memoryScopeInputSchema = z.object({
  scope: memoryScopeSchema,
  scopeId: z.string().min(1).optional(),
});

export const memoryFileInputSchema = z.object({
  scope: memoryScopeSchema,
  scopeId: z.string().min(1).optional(),
  path: z.string().min(1),
});

export const memoryWriteInputSchema = z.object({
  scope: memoryScopeSchema,
  scopeId: z.string().min(1).optional(),
  path: z.string().min(1),
  content: z.string().max(MAX_MEMORY_FILE_BYTES),
  /** Refuse to replace an existing file when the settings UI creates a note. */
  createOnly: z.boolean().optional(),
});

export const memoryMoveInputSchema = z.object({
  fromScope: memoryScopeSchema,
  fromScopeId: z.string().min(1).optional(),
  fromPath: z.string().min(1),
  toScope: memoryScopeSchema,
  toScopeId: z.string().min(1).optional(),
  toPath: z.string().min(1).optional(),
});

export const memoryDreamInputSchema = z.object({
  scope: memoryScopeSchema.optional(),
  scopeId: z.string().min(1).optional(),
});

export const memoryRunsInputSchema = z.object({
  scope: memoryScopeSchema.optional(),
  scopeId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export const memoryExportInputSchema = z.object({
  scope: memoryScopeSchema.optional(),
  scopeId: z.string().min(1).optional(),
});
