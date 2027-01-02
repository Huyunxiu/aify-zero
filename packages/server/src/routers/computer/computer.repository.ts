import { LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import {
  computer_pairing_code_table,
  computer_table,
  session_table,
} from "@workspace/db";
import type {
  ComputerInsertModel,
  ComputerModel,
  ComputerPairingCodeInsertModel,
  ComputerPairingCodeModel,
  Database,
} from "@workspace/db";
import { and, asc, eq, gt, isNull } from "drizzle-orm";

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

  const findByTokenHash = async (
    tokenHash: string
  ): Promise<ComputerModel | null> => {
    const [row] = await db
      .select()
      .from(computer_table)
      .where(eq(computer_table.tokenHash, tokenHash))
      .limit(1);
    return row ?? null;
  };

  const resetOnlineWsComputersToOffline = async (): Promise<void> => {
    await db
      .update(computer_table)
      .set({ status: "offline", updatedAt: new Date() })
      .where(
        and(
          eq(computer_table.transport, "ws"),
          eq(computer_table.status, "online")
        )
      );
  };

  const consumePairingCodeByHash = async (
    codeHash: string,
    now: Date,
    computerId: string
  ): Promise<ComputerPairingCodeModel | null> => {
    const [consumed] = await db
      .update(computer_pairing_code_table)
      .set({ usedAt: now, computerId })
      .where(
        and(
          eq(computer_pairing_code_table.codeHash, codeHash),
          isNull(computer_pairing_code_table.usedAt),
          gt(computer_pairing_code_table.expiresAt, now)
        )
      )
      .returning();
    return consumed ?? null;
  };

  const listNonDeletedSessionsForComputer = async (
    computerId: string
  ): Promise<{ id: string; status: string; activeStreamId: string | null }[]> =>
    await db
      .select({
        id: session_table.id,
        status: session_table.status,
        activeStreamId: session_table.activeStreamId,
      })
      .from(session_table)
      .where(
        and(
          eq(session_table.computerId, computerId),
          isNull(session_table.deletedAt)
        )
      );

  return {
    findById,
    findByTokenHash,
    listAll,
    insert,
    updateRow,
    deleteById,
    resetOnlineWsComputersToOffline,
    createPairingCode,
    findPairingCodeByHash,
    consumePairingCodeByHash,
    listNonDeletedSessionsForComputer,
  };
}

export type ComputerRepository = ReturnType<typeof createComputerRepository>;
