import type { IsolationTier } from "@workspace/agent-client";
import { session_sandbox_handle_table } from "@workspace/db";
import type { Database, SessionSandboxHandleModel } from "@workspace/db";
import { eq } from "drizzle-orm";

export interface PersistedSandboxHandle {
  readonly sessionId: string;
  readonly computerId: string;
  readonly isolationTier: IsolationTier;
  readonly adapterName: string;
  readonly physicalId: string;
  readonly image?: string;
}

function toHandle(row: SessionSandboxHandleModel): PersistedSandboxHandle {
  return {
    sessionId: row.sessionId,
    computerId: row.computerId,
    isolationTier: row.isolationTier,
    adapterName: row.adapterName,
    physicalId: row.physicalId,
    ...(row.image === null ? {} : { image: row.image }),
  };
}

export interface SandboxHandleStore {
  get(sessionId: string): Promise<PersistedSandboxHandle | null>;
  upsert(handle: PersistedSandboxHandle): Promise<void>;
  delete(sessionId: string): Promise<boolean>;
  listByComputer(computerId: string): Promise<PersistedSandboxHandle[]>;
}

/**
 * SQLite store for persisted Sandbox Physical Ids (ADR-0098).
 *
 * Keeps container and remote Physical Ids durable across server restarts so
 * re-acquiring a session reattaches to the same environment and Delete Session
 * releases it cleanly even if the handle is not yet loaded in memory.
 */
export function createSandboxHandleStore(db: Database): SandboxHandleStore {
  return {
    async get(sessionId: string): Promise<PersistedSandboxHandle | null> {
      const [row] = await db
        .select()
        .from(session_sandbox_handle_table)
        .where(eq(session_sandbox_handle_table.sessionId, sessionId))
        .limit(1);
      return row ? toHandle(row) : null;
    },

    async upsert(handle: PersistedSandboxHandle): Promise<void> {
      const now = new Date();
      await db
        .insert(session_sandbox_handle_table)
        .values({
          sessionId: handle.sessionId,
          computerId: handle.computerId,
          isolationTier: handle.isolationTier,
          adapterName: handle.adapterName,
          physicalId: handle.physicalId,
          image: handle.image ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: session_sandbox_handle_table.sessionId,
          set: {
            computerId: handle.computerId,
            isolationTier: handle.isolationTier,
            adapterName: handle.adapterName,
            physicalId: handle.physicalId,
            image: handle.image ?? null,
            updatedAt: now,
          },
        });
    },

    async delete(sessionId: string): Promise<boolean> {
      const deleted = await db
        .delete(session_sandbox_handle_table)
        .where(eq(session_sandbox_handle_table.sessionId, sessionId))
        .returning({ sessionId: session_sandbox_handle_table.sessionId });
      return deleted.length > 0;
    },

    async listByComputer(
      computerId: string
    ): Promise<PersistedSandboxHandle[]> {
      const rows = await db
        .select()
        .from(session_sandbox_handle_table)
        .where(eq(session_sandbox_handle_table.computerId, computerId));
      return rows.map(toHandle);
    },
  };
}
