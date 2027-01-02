import { isolationTierSchema } from "@workspace/agent-client";
import z from "zod";

const envKeySchema = z.string().trim().min(1);

export const computerIdInputSchema = z.object({
  computerId: z.string().trim().min(1),
});

export const updateComputerInputSchema = z.object({
  computerId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(100).optional(),
  defaultIsolationTier: isolationTierSchema.optional(),
  /** Key updates: string writes/overwrites the value; null deletes the key. */
  envPatch: z.record(envKeySchema, z.string().nullable()).optional(),
});

export const createPairingCodeInputSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
  })
  .default({});

export type CreatePairingCodeInput = z.infer<
  typeof createPairingCodeInputSchema
>;

export type UpdateComputerInput = z.infer<typeof updateComputerInputSchema>;
