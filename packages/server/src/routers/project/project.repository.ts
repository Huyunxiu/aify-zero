import type { AllowRule } from "@workspace/agent-client";
import { project_table } from "@workspace/db";
import type { Database, ProjectInsertModel, ProjectModel } from "@workspace/db";
import {
  DEFAULT_PROJECT_PLUGINS_CONFIG,
  projectPluginsConfigSchema,
} from "@workspace/shared/plugin";
import type { ProjectPluginsConfig } from "@workspace/shared/plugin";
import { and, asc, eq } from "drizzle-orm";

import { createAllowRuleRepository } from "../../storage/allow-rule.repository";
import type { AllowRuleRepository } from "../../storage/allow-rule.repository";

export type ProjectRecord = Omit<ProjectModel, "plugins"> & {
  allowRules: AllowRule[];
  plugins: ProjectPluginsConfig;
};

export type ProjectCreateInput = ProjectInsertModel & {
  allowRules?: readonly AllowRule[];
};

export type ProjectUpdateInput = Partial<ProjectInsertModel> & {
  allowRules?: readonly AllowRule[];
};

function normalizeProjectRow(
  row: ProjectModel,
  allowRules: AllowRule[]
): ProjectRecord {
  const parsedPlugins = projectPluginsConfigSchema.safeParse(row.plugins);
  return {
    ...row,
    allowRules,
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
export function createProjectRepository(
  db: Database,
  allowRules: AllowRuleRepository = createAllowRuleRepository(db)
) {
  const hydrateOne = async (
    row: ProjectModel | undefined
  ): Promise<ProjectRecord | null> => {
    if (!row) {
      return null;
    }
    const rules = await allowRules.listForScope("project", row.id);
    return normalizeProjectRow(row, rules);
  };

  const list = async () => {
    const rows = await db
      .select()
      .from(project_table)
      .orderBy(asc(project_table.name));
    const rulesByProject = await allowRules.listByScopeIds(
      "project",
      rows.map((row) => row.id)
    );
    return rows.map((row) =>
      normalizeProjectRow(row, rulesByProject.get(row.id) ?? [])
    );
  };

  const findById = async (id: string) => {
    const [project] = await db
      .select()
      .from(project_table)
      .where(eq(project_table.id, id))
      .limit(1);
    return await hydrateOne(project);
  };

  /**
   * Look up a project by `(computerId, primaryDir)` so a unique-index conflict
   * becomes `PROJECT_DIR_EXISTS` instead of a 500 error.
   */
  const findByComputerAndPrimaryDir = async (
    computerId: string,
    primaryDir: string
  ) => {
    const [project] = await db
      .select()
      .from(project_table)
      .where(
        and(
          eq(project_table.computerId, computerId),
          eq(project_table.primaryDir, primaryDir)
        )
      )
      .limit(1);
    return await hydrateOne(project);
  };

  /**
   * Look up a project by primary directory on the Local Computer.
   */
  const findByPrimaryDir = async (primaryDir: string) =>
    await findByComputerAndPrimaryDir("local", primaryDir);

  const create = async (data: ProjectCreateInput) => {
    const { allowRules: initialRules, ...rowData } = data;
    const [project] = await db
      .insert(project_table)
      .values(rowData)
      .returning();
    if (!project) {
      return null;
    }
    const rules =
      initialRules !== undefined && initialRules.length > 0
        ? await allowRules.replaceForScope("project", project.id, initialRules)
        : [];
    return normalizeProjectRow(project, rules);
  };

  const update = async (id: string, data: ProjectUpdateInput) => {
    const { allowRules: nextRules, ...rowData } = data;
    await db
      .update(project_table)
      .set({ ...rowData, updatedAt: new Date() })
      .where(eq(project_table.id, id));
    if (nextRules !== undefined) {
      await allowRules.replaceForScope("project", id, nextRules);
    }
    return await findById(id);
  };

  const addAllowRule = async (id: string, rule: AllowRule) => {
    const existing = await findById(id);
    if (!existing) {
      return null;
    }
    await allowRules.addForScope("project", id, rule);
    const rules = await allowRules.listForScope("project", id);
    return { ...existing, allowRules: rules };
  };

  const deleteById = async (id: string): Promise<ProjectRecord | null> => {
    const existing = await findById(id);
    if (!existing) {
      return null;
    }
    await db.delete(project_table).where(eq(project_table.id, id));
    await allowRules.deleteByScope("project", id);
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
    findByComputerAndPrimaryDir,
    create,
    update,
    deleteById,
    addAllowRule,
    removePluginsFromAllProjects,
  };
}

export type ProjectRepository = ReturnType<typeof createProjectRepository>;
