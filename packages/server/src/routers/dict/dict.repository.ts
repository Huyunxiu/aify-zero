import { dict_table } from "@workspace/db";
import type { Database, DictInsertModel } from "@workspace/db";
import { eq } from "drizzle-orm";

/** Create a dictionary table repository bound to an explicit database handle. */
export function createDictRepository(db: Database) {
  const findByCode = async (code: string) => {
    const [result] = await db
      .select()
      .from(dict_table)
      .where(eq(dict_table.code, code))
      .limit(1);
    return result ?? null;
  };

  const create = async (data: DictInsertModel) => {
    await db.insert(dict_table).values(data);
    return await findByCode(data.code);
  };

  const list = async () => await db.select().from(dict_table);

  const update = async (code: string, data: Partial<DictInsertModel>) => {
    await db.update(dict_table).set(data).where(eq(dict_table.code, code));
    return await findByCode(code);
  };

  const remove = async (code: string) => {
    const dict = await findByCode(code);
    if (!dict) {
      return null;
    }
    await db.delete(dict_table).where(eq(dict_table.code, code));
    return dict;
  };

  return {
    findByCode,
    create,
    list,
    update,
    delete: remove,
  };
}

export type DictRepository = ReturnType<typeof createDictRepository>;
