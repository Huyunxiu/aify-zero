import { LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import { computer_pairing_code_table, computer_table } from "@workspace/db";
import type {
  ComputerInsertModel,
  ComputerModel,
  ComputerPairingCodeInsertModel,
  ComputerPairingCodeModel,
  Database,
} from "@workspace/db";
import { asc, eq } from "drizzle-orm";

/** Create a Computer and Pairing Code repository bound to an explicit database handle. */
export function createComputerRepository(db: Database) {
  const findById = async (id: string): Promise<ComputerModel | null> => {
    const [row] = await db
      .select()
      .from(computer_table)
      .where(eq(computer_table.id, id))
      .limit(1);
    return row ?? null;
  };

  const listAll = async (): Promise<ComputerModel[]> => {
    const rows = await db
      .select()
      .from(computer_table)
      .orderBy(asc(computer_table.createdAt), asc(computer_table.id));

    return rows.toSorted((left, right) => {
      if (left.id === LOCAL_COMPUTER_ID && right.id !== LOCAL_COMPUTER_ID) {
        return -1;
      }
      if (right.id === LOCAL_COMPUTER_ID && left.id !== LOCAL_COMPUTER_ID) {
        return 1;
      }
      return 0;
    });
  };

  const insert = async (
    values: ComputerInsertModel
  ): Promise<ComputerModel> => {
    const [created] = await db
      .insert(computer_table)
      .values(values)
      .onConflictDoNothing()
      .returning();
    if (created) {
      return created;
    }
    if (values.id !== undefined) {
      const existing = await findById(values.id);
      if (existing) {
        return existing;
      }
    }
    throw new Error("Computer insert did not produce a row.");
  };

  const updateRow = async (
    id: string,
    patch: Partial<ComputerInsertModel>
  ): Promise<ComputerModel | null> => {
    const [updated] = await db
      .update(computer_table)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(computer_table.id, id))
      .returning();
    return updated ?? null;
  };

  const deleteById = async (id: string): Promise<boolean> => {
    const deleted = await db
      .delete(computer_table)
      .where(eq(computer_table.id, id))
      .returning({ id: computer_table.id });
    return deleted.length > 0;
  };

  const createPairingCode = async (
    values: ComputerPairingCodeInsertModel
  ): Promise<ComputerPairingCodeModel> => {
    const [created] = await db
      .insert(computer_pairing_code_table)
      .values(values)
      .returning();
    if (!created) {
      throw new Error("Pairing code insert did not produce a row.");
    }
    return created;
  };

  const findPairingCodeByHash = async (
    codeHash: string
  ): Promise<ComputerPairingCodeModel | null> => {
    const [row] = await db
      .select()
      .from(computer_pairing_code_table)
      .where(eq(computer_pairing_code_table.codeHash, codeHash))
      .limit(1);
    return row ?? null;
  };

  return {
    findById,
    listAll,
    insert,
    updateRow,
    deleteById,
    createPairingCode,
    findPairingCodeByHash,
  };
}

export type ComputerRepository = ReturnType<typeof createComputerRepository>;
