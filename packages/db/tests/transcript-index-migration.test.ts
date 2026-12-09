/**
 * The recall index migration builds the index over the ordinary table.
 *
 * `0031` drops the old virtual table and creates one with external content over
 * `transcript_turn`. The feature is unreleased, so no row needs to survive the
 * drop; what must hold is that the new table finds the words and clips a
 * snippet from the row it indexes.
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

/** The index shape that `0030` left behind, with one row the drop discards. */
const OLD_INDEX = `create virtual table transcript_fts using fts5(
  content,
  session_id unindexed,
  turn_id unindexed,
  bot_id unindexed,
  role unindexed,
  settled_at unindexed,
  tokenize = 'trigram'
)`;

/** One Turn to index after the migration. */
type Turn = {
  turnId: string;
  role: string;
  settledAt: number;
  text: string;
};

describe("the recall index migration", () => {
  it("builds the index over the ordinary table", async () => {
    const db = createDb({ url: ":memory:" });

    try {
      await db.$client.execute(OLD_INDEX);
      await db.$client.execute({
        sql: `insert into transcript_fts
          (content, session_id, turn_id, bot_id, role, settled_at)
          values (?, ?, ?, ?, ?, ?)`,
        args: ["An old row", "s-1", "t-0", "bot-1", "user", 0],
      });

      for (const statement of MIGRATION.split("--> statement-breakpoint")) {
        const sql = statement.trim();
        if (sql.length > 0) {
          await db.$client.execute(sql);
        }
      }

      // The unreleased feature carries nothing over.
      const rows = await db.$client.execute(
        "select count(*) as total from transcript_fts"
      );
      expect(rows.rows[0]?.total).toBe(0);

      const turns: readonly Turn[] = [
        {
          turnId: "t-1",
          role: "user",
          settledAt: 1,
          text: "The memory index stays short.",
        },
        {
          turnId: "t-2",
          role: "assistant",
          settledAt: 2,
          text: "这是记忆系统的说明。",
        },
      ];
      for (const turn of turns) {
        const inserted = await db.$client.execute({
          sql: `insert into transcript_turn
            (bot_id, session_id, turn_id, role, settled_at, text)
            values (?, ?, ?, ?, ?, ?)
            returning id`,
          args: [
            "bot-1",
            "s-1",
            turn.turnId,
            turn.role,
            turn.settledAt,
            turn.text,
          ],
        });
        const id = inserted.rows[0]?.id;
        if (id === undefined || id === null) {
          throw new Error("the inserted turn has no id");
        }
        await db.$client.execute({
          sql: "insert into transcript_fts (rowid, text) values (?, ?)",
          args: [id, turn.text],
        });
      }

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
      }).toStrictEqual({ english: 1, chinese: 1 });
      expect(textOf(english.rows[0]?.snippet)).toContain("[memory]");
      expect(textOf(chinese.rows[0]?.snippet)).toContain("[记忆系统]");
    } finally {
      closeDb(db);
    }
  });
});
