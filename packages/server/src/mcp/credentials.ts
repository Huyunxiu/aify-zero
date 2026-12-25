import type {
  McpCredentialKind,
  McpCredentialRecord,
  McpCredentialStore,
} from "@workspace/agent";
import { mcp_credential_table } from "@workspace/db";
import type { Database } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

/** 读写 `mcp_credential`。写入方只有 server 进程，所以代次递增可以放在 SQL 里。 */
export class SqliteMcpCredentialStore implements McpCredentialStore {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async read<T>(
    serverId: string,
    kind: McpCredentialKind
  ): Promise<McpCredentialRecord<T> | undefined> {
    const [row] = await this.#db
      .select()
      .from(mcp_credential_table)
      .where(
        and(
          eq(mcp_credential_table.serverId, serverId),
          eq(mcp_credential_table.kind, kind)
        )
      )
      .limit(1);

    if (row === undefined) {
      return undefined;
    }

    return { value: row.content as T, generation: row.generation };
  }

  async write<T>(
    serverId: string,
    kind: McpCredentialKind,
    value: T
  ): Promise<McpCredentialRecord<T>> {
    const [row] = await this.#db
      .insert(mcp_credential_table)
      .values({
        serverId,
        kind,
        content: value,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [mcp_credential_table.serverId, mcp_credential_table.kind],
        set: {
          content: value,
          // 代次在 SQL 里加一：读改写两步之间可能有一次新的写入。
          generation: sql`${mcp_credential_table.generation} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning();

    if (row === undefined) {
      throw new Error("Failed to store an MCP credential");
    }

    return { value: row.content as T, generation: row.generation };
  }

  async delete(
    serverId: string,
    kind: McpCredentialKind,
    expectedGeneration?: number
  ): Promise<boolean> {
    const condition =
      expectedGeneration === undefined
        ? and(
            eq(mcp_credential_table.serverId, serverId),
            eq(mcp_credential_table.kind, kind)
          )
        : and(
            eq(mcp_credential_table.serverId, serverId),
            eq(mcp_credential_table.kind, kind),
            eq(mcp_credential_table.generation, expectedGeneration)
          );

    const rows = await this.#db
      .delete(mcp_credential_table)
      .where(condition)
      .returning({ kind: mcp_credential_table.kind });

    return rows.length > 0;
  }

  async deleteAll(serverId: string): Promise<void> {
    await this.#db
      .delete(mcp_credential_table)
      .where(eq(mcp_credential_table.serverId, serverId));
  }

  /** Delete every credential row whose server id starts with `prefix`. */
  async deleteByServerIdPrefix(prefix: string): Promise<string[]> {
    const rows = await this.#db
      .delete(mcp_credential_table)
      .where(
        sql`substr(${mcp_credential_table.serverId}, 1, length(${prefix})) = ${prefix}`
      )
      .returning({ serverId: mcp_credential_table.serverId });
    return [...new Set(rows.map((row) => row.serverId))];
  }

  /** Whether this server has stored Authorization Tokens (used to enable revoke in settings). */
  async hasTokens(serverId: string): Promise<boolean> {
    return (await this.read(serverId, "tokens")) !== undefined;
  }
}
