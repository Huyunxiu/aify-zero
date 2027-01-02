import { allowRuleSchema, LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import { normalizeOsAbsoluteDir } from "@workspace/sandbox";
import { projectPluginsConfigSchema } from "@workspace/shared/plugin";
import z from "zod";

/**
 * Normalize an absolute Project directory according to its own path syntax
 * (POSIX vs Windows), independent of the Brain host's OS (ADR-0098).
 */
export function normalizeProjectDir(value: string): string {
  return (
    normalizeOsAbsoluteDir(value, "win32") ??
    normalizeOsAbsoluteDir(value, "linux") ??
    value
  );
}

/**
 * Project directories are non-empty strings at the schema edge; target-Computer
 * path validation and normalization run in `computerService.validateDir`.
 */
const rawDir = z.string().trim().min(1, "Project directory is required");

const projectFields = {
  name: z.string().trim().min(1, "Project name is required"),
  primaryDir: rawDir,
  /**
   * Additional roots outside `primaryDir` (see `project_table`).
   */
  additionalDirs: z.array(rawDir).default([]),
};

export const projectCreateSchema = z.object({
  ...projectFields,
  computerId: z.string().trim().min(1).default(LOCAL_COMPUTER_ID),
});

export const projectUpdateSchema = z.object({
  projectId: z.string(),
  ...projectFields,
  computerId: z.string().trim().min(1).optional(),
  allowRules: z.array(allowRuleSchema).optional(),
  plugins: projectPluginsConfigSchema.optional(),
});

export const projectIdInputSchema = z.object({
  projectId: z.string().trim().min(1),
});

export const approveWorkspaceTrustInputSchema = z.object({
  projectId: z.string().trim().min(1),
  installMissingExternal: z.boolean().optional(),
});

export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;
export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;
