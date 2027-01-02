import { posix, win32 } from "node:path";

import { allowRuleSchema, LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import { projectPluginsConfigSchema } from "@workspace/shared/plugin";
import z from "zod";

const WINDOWS_ABSOLUTE_PATH = /^([A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/u;

function isCrossOsAbsolutePath(value: string): boolean {
  return posix.isAbsolute(value) || WINDOWS_ABSOLUTE_PATH.test(value);
}

/**
 * Normalize an absolute Project directory according to its own path syntax
 * (POSIX vs Windows), independent of the Brain host's OS (ADR-0098).
 */
export function normalizeProjectDir(value: string): string {
  if (WINDOWS_ABSOLUTE_PATH.test(value)) {
    const normalized = win32.normalize(value.replaceAll("/", "\\"));
    if (/^[A-Za-z]:\\$/u.test(normalized)) {
      return normalized;
    }
    return normalized.replace(/\\+$/u, "");
  }
  const normalized = posix.normalize(value);
  return normalized === "/" ? "/" : normalized.replace(/\/+$/u, "");
}

/**
 * Every Project directory must be absolute and normalized before persistence so
 * `(computerId, primaryDir)` uniqueness matches logically equal paths.
 */
const absoluteDir = z
  .string()
  .trim()
  .min(1, "Project directory is required")
  .refine((value) => isCrossOsAbsolutePath(value), {
    message: "Project directory must be an absolute path",
  })
  .transform((value) => normalizeProjectDir(value));

const projectFields = {
  name: z.string().trim().min(1, "Project name is required"),
  primaryDir: absoluteDir,
  /**
   * Additional roots outside `primaryDir` (see `project_table`).
   */
  additionalDirs: z.array(absoluteDir).default([]),
};

/** 附加目录不能重复，也不能包含主目录。 */
function dirsAreDistinct(input: {
  primaryDir: string;
  additionalDirs: string[];
}) {
  const dirs = new Set(input.additionalDirs);
  return (
    dirs.size === input.additionalDirs.length && !dirs.has(input.primaryDir)
  );
}

const distinctDirsOptions = {
  message:
    "Additional directories must be unique and differ from the primary directory",
  path: ["additionalDirs"],
};

export const projectCreateSchema = z
  .object({
    ...projectFields,
    computerId: z.string().trim().min(1).default(LOCAL_COMPUTER_ID),
  })
  .refine(dirsAreDistinct, distinctDirsOptions);

export const projectUpdateSchema = z
  .object({
    projectId: z.string(),
    ...projectFields,
    computerId: z.string().trim().min(1).optional(),
    allowRules: z.array(allowRuleSchema).optional(),
    plugins: projectPluginsConfigSchema.optional(),
  })
  .refine(dirsAreDistinct, distinctDirsOptions);

export const projectIdInputSchema = z.object({
  projectId: z.string().trim().min(1),
});

export const approveWorkspaceTrustInputSchema = z.object({
  projectId: z.string().trim().min(1),
  installMissingExternal: z.boolean().optional(),
});

export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;
export type ProjectUpdateInput = z.infer<typeof projectUpdateSchema>;
