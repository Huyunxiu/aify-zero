import { project_table } from "@workspace/db";
import type { Database, ProjectInsertModel } from "@workspace/db";
import { asc, eq } from "drizzle-orm";

/** Create a project repository bound to an explicit database handle. */
export function createProjectRepository(db: Database) {
  const list = async () =>
    await db.select().from(project_table).orderBy(asc(project_table.name));

  const findById = async (id: string) => {
    const [project] = await db
      .select()
      .from(project_table)
      .where(eq(project_table.id, id))
      .limit(1);
    return project ?? null;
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
    return project ?? null;
  };

  const create = async (data: ProjectInsertModel) => {
    const [project] = await db.insert(project_table).values(data).returning();
    return project ?? null;
  };

  const update = async (id: string, data: Partial<ProjectInsertModel>) => {
    await db
      .update(project_table)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(project_table.id, id));
    return await findById(id);
  };

  return {
    list,
    findById,
    findByPrimaryDir,
    create,
    update,
  };
}

export type ProjectRepository = ReturnType<typeof createProjectRepository>;
