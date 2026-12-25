import {
  registryItemRefSchema,
  requestedPinSchema,
} from "@workspace/shared/plugin";
import z from "zod";

export const linkLocalPluginInputSchema = z.object({
  path: z.string().trim().min(1),
  canonicalId: z.string().trim().min(1).optional(),
});

export const pluginInstallIdInputSchema = z.object({
  installId: z.string().trim().min(1),
});

export const setPluginEnabledInputSchema = z.object({
  installId: z.string().trim().min(1),
  enabled: z.boolean(),
});

export const previewInstallPluginInputSchema = z.object({
  item: registryItemRefSchema,
  pin: requestedPinSchema.optional(),
  runtimeName: z.string().trim().min(1).optional(),
});

export const installPluginInputSchema = z.object({
  item: registryItemRefSchema,
  pin: requestedPinSchema.optional(),
  runtimeName: z.string().trim().min(1).optional(),
  enabled: z.boolean().optional(),
  defaultForAllBots: z.boolean().optional(),
});

export const uninstallPluginInputSchema = z.object({
  installId: z.string().trim().min(1),
  cleanupDependencyIds: z.array(z.string().trim().min(1)).optional(),
  deleteData: z.boolean().optional(),
});
