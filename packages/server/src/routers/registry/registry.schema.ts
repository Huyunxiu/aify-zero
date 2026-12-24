import {
  discoverQuerySchema,
  registryAdapterKindSchema,
  registryItemRefSchema,
  registryNamespaceSchema,
  registrySourceConfigSchema,
  requestedPinSchema,
} from "@workspace/shared/plugin";
import z from "zod";

export const registrySourceIdInputSchema = z.object({
  sourceId: z.string().trim().min(1),
});

export const createRegistrySourceInputSchema = z.object({
  namespace: registryNamespaceSchema,
  displayName: z.string().trim().min(1),
  adapterKind: registryAdapterKindSchema,
  url: z.string().trim().min(1),
  enabled: z.boolean().optional(),
  authHeaders: z.record(z.string(), z.string()).optional(),
  config: registrySourceConfigSchema.optional(),
});

export const updateRegistrySourceInputSchema = z.object({
  sourceId: z.string().trim().min(1),
  displayName: z.string().trim().min(1).optional(),
  url: z.string().trim().min(1).optional(),
  enabled: z.boolean().optional(),
  authHeaders: z.record(z.string(), z.string()).optional(),
  config: registrySourceConfigSchema.optional(),
});

export const discoverRegistryInputSchema = z.object({
  sourceId: z.string().trim().min(1).optional(),
  namespace: registryNamespaceSchema.optional(),
  query: discoverQuerySchema.optional(),
});

export const resolveRegistryItemInputSchema = z.object({
  item: registryItemRefSchema,
  pin: requestedPinSchema.optional(),
});
