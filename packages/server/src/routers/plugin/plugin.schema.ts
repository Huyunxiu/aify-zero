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

export const uninstallPluginInputSchema = z.object({
  installId: z.string().trim().min(1),
  deleteData: z.boolean().optional(),
});
