import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import type { AllowRule } from "@workspace/agent-client";
import { bot_table } from "@workspace/db";
import type { BotInsertModel, BotModel, Database } from "@workspace/db";
import { and, asc, eq, isNull } from "drizzle-orm";

import { createAllowRuleRepository } from "../../storage/allow-rule.repository";
import type { AllowRuleRepository } from "../../storage/allow-rule.repository";

/** Stored Bot row hydrated with its normalized Allow Rules from `allow_rule`. */
export type BotRecord = BotModel & {
  allowRules: AllowRule[];
};

export type BotInsertInput = BotInsertModel & {
  allowRules?: readonly AllowRule[];
};

export type BotUpdateInput = Partial<BotInsertModel> & {
  allowRules?: readonly AllowRule[];
};

/** Create a Bot repository bound to an explicit database handle. */
export function createBotRepository(
  db: Database,
  allowRules: AllowRuleRepository = createAllowRuleRepository(db)
) {
  const hydrateOne = async (
    row: BotModel | undefined
  ): Promise<BotRecord | null> => {
    if (!row) {
      return null;
    }
    const rules = await allowRules.listForScope("bot", row.id);
    return { ...row, allowRules: rules };
  };

  /** Find one active (non-deleted) Bot by ID. */
  const findById = async (id: string): Promise<BotRecord | null> => {
    const [bot] = await db
      .select()
      .from(bot_table)
      .where(and(eq(bot_table.id, id), isNull(bot_table.deletedAt)))
      .limit(1);
    return await hydrateOne(bot);
  };

  /** Find any Bot row by ID, including soft-deleted rows. */
  const findRowById = async (id: string): Promise<BotRecord | null> => {
    const [bot] = await db
      .select()
      .from(bot_table)
      .where(eq(bot_table.id, id))
      .limit(1);
    return await hydrateOne(bot);
  };

  /** List all active Bots with the Default Bot pinned first, followed by creation order. */
  const listActive = async (): Promise<BotRecord[]> => {
    const rows = await db
      .select()
      .from(bot_table)
      .where(isNull(bot_table.deletedAt))
      .orderBy(asc(bot_table.createdAt), asc(bot_table.id));

    const rulesByBot = await allowRules.listByScopeIds(
      "bot",
      rows.map((row) => row.id)
    );

    const hydrated = rows.map((row) => ({
      ...row,
      allowRules: rulesByBot.get(row.id) ?? [],
    }));

    return hydrated.toSorted((a, b) => {
      if (a.id === DEFAULT_BOT_ID && b.id !== DEFAULT_BOT_ID) {
        return -1;
      }
      if (b.id === DEFAULT_BOT_ID && a.id !== DEFAULT_BOT_ID) {
        return 1;
      }
      return 0;
    });
  };

  const insert = async (values: BotInsertInput): Promise<BotRecord> => {
    const { allowRules: initialRules, ...rowValues } = values;
    const [created] = await db
      .insert(bot_table)
      .values(rowValues)
      .onConflictDoNothing()
      .returning();
    if (!created) {
      const existing = await findRowById(rowValues.id ?? "");
      if (existing) {
        return existing;
      }
      throw new Error("Bot insert did not produce a row.");
    }
    const rules =
      initialRules !== undefined && initialRules.length > 0
        ? await allowRules.replaceForScope("bot", created.id, initialRules)
        : [];
    return { ...created, allowRules: rules };
  };

  const updateRow = async (
    id: string,
    patch: BotUpdateInput
  ): Promise<BotRecord | null> => {
    const { allowRules: nextRules, ...rowPatch } = patch;
    const [updated] = await db
      .update(bot_table)
      .set({ ...rowPatch, updatedAt: new Date() })
      .where(and(eq(bot_table.id, id), isNull(bot_table.deletedAt)))
      .returning();
    if (!updated) {
      return null;
    }
    const rules =
      nextRules === undefined
        ? await allowRules.listForScope("bot", updated.id)
        : await allowRules.replaceForScope("bot", updated.id, nextRules);
    return { ...updated, allowRules: rules };
  };

  const softDeleteRow = async (
    id: string,
    deletedAt: Date
  ): Promise<boolean> => {
    const claimed = await db
      .update(bot_table)
      .set({ deletedAt, updatedAt: deletedAt })
      .where(and(eq(bot_table.id, id), isNull(bot_table.deletedAt)))
      .returning({ id: bot_table.id });
    return claimed.length > 0;
  };

  const addAllowRule = async (
    id: string,
    rule: AllowRule
  ): Promise<BotRecord | null> => {
    const existing = await findById(id);
    if (!existing) {
      return null;
    }
    await allowRules.addForScope("bot", id, rule);
    const rules = await allowRules.listForScope("bot", id);
    return { ...existing, allowRules: rules };
  };

  return {
    findById,
    findRowById,
    listActive,
    insert,
    updateRow,
    softDeleteRow,
    addAllowRule,
  };
}

export type BotRepository = ReturnType<typeof createBotRepository>;
