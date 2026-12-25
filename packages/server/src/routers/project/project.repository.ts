import { appendAllowRule, parseAllowRules } from "@workspace/agent-client";
import type { AllowRule } from "@workspace/agent-client";
import { project_table } from "@workspace/db";
import type { Database, ProjectInsertModel, ProjectModel } from "@workspace/db";
import {
  DEFAULT_PROJECT_PLUGINS_CONFIG,
  projectPluginsConfigSchema,
} from "@workspace/shared/plugin";
import type { ProjectPluginsConfig } from "@workspace/shared/plugin";
import { asc, eq } from "drizzle-orm";

export type ProjectRecord = Omit<ProjectModel, "allowRules" | "plugins"> & {
  allowRules: AllowRule[];
  plugins: ProjectPluginsConfig;
};

function normalizeProjectRow(row: ProjectModel): ProjectRecord {
  const parsedPlugins = projectPluginsConfigSchema.safeParse(row.plugins);
  return {
    ...row,
    allowRules: parseAllowRules(row.allowRules),
    plugins: parsedPlugins.success
      ? {
          installIds: [...new Set(parsedPlugins.data.installIds)],
          disabledInstallIds: [
            ...new Set(parsedPlugins.data.disabledInstallIds),
          ],
        }
      : { ...DEFAULT_PROJECT_PLUGINS_CONFIG },
  };
}

/** Create a project repository bound to an explicit database handle. */
export function createProjectRepository(db: Database) {
  const list = async () => {
    const rows = await db
      .select()
      .from(project_table)
      .orderBy(asc(project_table.name));
    return rows.map(normalizeProjectRow);
  };

  const findById = async (id: string) => {
    const [project] = await db
      .select()
      .from(project_table)
      .where(eq(project_table.id, id))
      .limit(1);
    return project ? normalizeProjectRow(project) : null;
  };

  /**
   * Look up a project by primary directory so a unique-index conflict becomes
   * `PROJECT_DIR_EXISTS` instead of a 500 error.
   */
  const findByPrimaryDir = async (primaryDir: string) => {
    const [project] = await db
      .select()
      .from(project_table)
      .where(eq(project_table.primaryDir, primaryDir))
      .limit(1);
    return project ? normalizeProjectRow(project) : null;
  };

  const create = async (data: ProjectInsertModel) => {
    const [project] = await db.insert(project_table).values(data).returning();
    return project ? normalizeProjectRow(project) : null;
  };

  const update = async (id: string, data: Partial<ProjectInsertModel>) => {
    await db
      .update(project_table)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(project_table.id, id));
    return await findById(id);
  };

  const addAllowRule = async (id: string, rule: AllowRule) => {
    const existing = await findById(id);
    if (!existing) {
      return null;
    }
    const nextRules = appendAllowRule(existing.allowRules, rule);
    return await update(id, { allowRules: nextRules });
  };

  const deleteById = async (id: string): Promise<ProjectRecord | null> => {
    const existing = await findById(id);
    if (!existing) {
      return null;
    }
    await db.delete(project_table).where(eq(project_table.id, id));
    return existing;
  };

  const removePluginsFromAllProjects = async (
    installIds: readonly string[]
  ): Promise<void> => {
    if (installIds.length === 0) {
      return;
    }
    const removed = new Set(installIds);
    const all = await list();
    for (const project of all) {
      const nextInstallIds = project.plugins.installIds.filter(
        (id) => !removed.has(id)
      );
      const nextDisabledIds = project.plugins.disabledInstallIds.filter(
        (id) => !removed.has(id)
      );
      if (
        nextInstallIds.length !== project.plugins.installIds.length ||
        nextDisabledIds.length !== project.plugins.disabledInstallIds.length
      ) {
        await update(project.id, {
          plugins: {
            installIds: nextInstallIds,
            disabledInstallIds: nextDisabledIds,
          },
        });
      }
    }
  };

  return {
    list,
    findById,
    findByPrimaryDir,
    create,
    update,
    deleteById,
    addAllowRule,
    removePluginsFromAllProjects,
  };
}

export type ProjectRepository = ReturnType<typeof createProjectRepository>;
