/**
 * The recall index migration keeps the rows it inherits.
 *
 * `0031` moves the words out of the old virtual table, then rebuilds the index
 * with external content. A wrong column order or a lost row would leave every
 * later search wrong for a database that already ran `0030`, and a test that
 * starts from an empty database cannot see it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { closeDb, createDb } from "../src/index.js";

/** One cell as text; libsql types a cell as string, number, or bigint. */
const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

const MIGRATION = readFileSync(
  fileURLToPath(
    new URL("../src/migrations/0031_skinny_turbo.sql", import.meta.url)
  ),
  "utf-8"
);

/** The index shape that `0030` left behind. */
const OLD_INDEX = `create virtual table transcript_fts using fts5(
  content,
  session_id unindexed,
  turn_id unindexed,
  bot_id unindexed,
  role unindexed,
  settled_at unindexed,
  tokenize = 'trigram'
)`;

/** One row of the old index. */
type OldRow = {
  content: string;
  sessionId: string;
  turnId: string;
  role: string;
  settledAt: number;
};

describe("the recall index migration", () => {
  it("keeps the rows of the old index", async () => {
    const db = createDb({ url: ":memory:" });

    try {
      await db.$client.execute(OLD_INDEX);
      const seed: readonly OldRow[] = [
        {
          content: "We agreed the memory index stays short.",
          sessionId: "s-1",
          turnId: "t-1",
          role: "user",
          settledAt: 1,
        },
        {
          content: "这是记忆系统的说明。",
          sessionId: "s-1",
          turnId: "t-2",
          role: "assistant",
          settledAt: 2,
        },
        // A fork copies this turn id into its own session.
        {
          content: "We agreed the memory index stays short.",
          sessionId: "fork-1",
          turnId: "t-1",
          role: "user",
          settledAt: 1,
        },
      ];
      for (const row of seed) {
        await db.$client.execute({
          sql: `insert into transcript_fts
            (content, session_id, turn_id, bot_id, role, settled_at)
            values (?, ?, ?, ?, ?, ?)`,
          args: [
            row.content,
            row.sessionId,
            row.turnId,
            "bot-1",
            row.role,
            row.settledAt,
          ],
        });
      }

      for (const statement of MIGRATION.split("--> statement-breakpoint")) {
        const sql = statement.trim();
        if (sql.length > 0) {
          await db.$client.execute(sql);
        }
      }

      const rows = await db.$client.execute(
        "select session_id, turn_id, role, settled_at, text from transcript_turn order by id"
      );
      expect(rows.rows).toStrictEqual([
        {
          session_id: "s-1",
          turn_id: "t-1",
          role: "user",
          settled_at: 1,
          text: "We agreed the memory index stays short.",
        },
        {
          session_id: "s-1",
          turn_id: "t-2",
          role: "assistant",
          settled_at: 2,
          text: "这是记忆系统的说明。",
        },
        {
          session_id: "fork-1",
          turn_id: "t-1",
          role: "user",
          settled_at: 1,
          text: "We agreed the memory index stays short.",
        },
      ]);

      const find = async (query: string) =>
        await db.$client.execute({
          sql: `select tt.turn_id, snippet(transcript_fts, 0, '[', ']', '…', 12) as snippet
            from transcript_fts
            join transcript_turn as tt on tt.id = transcript_fts.rowid
            where transcript_fts match ?`,
          args: [query],
        });

      const english = await find('"memory" AND "index"');
      const chinese = await find('"记忆系统"');
      expect({
        english: english.rows.length,
        chinese: chinese.rows.length,
      }).toStrictEqual({ english: 2, chinese: 1 });
      expect(textOf(english.rows[0]?.snippet)).toContain("[memory]");
      expect(textOf(chinese.rows[0]?.snippet)).toContain("[记忆系统]");
    } finally {
      closeDb(db);
    }
  });
});
