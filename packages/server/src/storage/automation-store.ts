import { randomUUID } from "node:crypto";

import type {
  ApprovalPolicy,
  Automation,
  AutomationBadge,
  AutomationFolder,
  AutomationOutputMode,
  AutomationRunGuardOverride,
  AutomationSessionSummary,
  AutomationWindow,
  RecurrenceRule,
} from "@workspace/agent-client";
import {
  automationRunStamp,
  automationRunTitle,
  DEFAULT_AUTOMATION_OUTPUT_MODE,
  deriveAutomationName,
  isAutomationWindowEnded,
  isValidAutomationWindow,
  LOCAL_COMPUTER_ID,
  resolveTargetComputerId,
} from "@workspace/agent-client";
import {
  composeAutomationTurn,
  nextAutomationFiring,
  resolveRecurrence,
  sameRecurrence,
} from "@workspace/agent/store";
import type { FiredAutomation, RecurrenceDraft } from "@workspace/agent/store";
import type { AutomationModel, Database } from "@workspace/db";
import { automation_table, project_table, session_table } from "@workspace/db";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  max,
  lte,
  sql,
} from "drizzle-orm";

import type { NormalizedBot } from "../routers/bot/bot.service";
import { landAutomationInboxItemIn } from "./inbox-store";
import type { Transaction } from "./types";

/** What a firing needs from the Bot the Automation belongs to. */
type BotDefaults = Pick<
  NormalizedBot,
  "id" | "defaultModel" | "defaultEffort" | "defaultApprovalPolicy"
> & {
  sandbox?: Pick<NormalizedBot["sandbox"], "defaultComputerId">;
};

/**
 * The firing time as a folder row shows it: `YYYY-MM-DD HH:mm` in `timeZone`.
 *
 * Fixed width and no time zone name: the folder lists many rows, and the reader
 * compares them down the column.
 * @param epochMs - The instant to print.
 * @param timeZone - The IANA zone the Operator reads the clock in.
 * @returns The local stamp.
 */
export const formatFiringStamp = (
  epochMs: number,
  timeZone: string
): string => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(epochMs));

  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "00";
  const hour = value("hour") === "24" ? "00" : value("hour");

  return `${value("year")}-${value("month")}-${value("day")} ${hour}:${value("minute")}`;
};

/** The two counts one folder row and the badge both read. */
const SESSION_COUNTS = {
  waitReview: sql<number>`sum(case when ${session_table.status} = 'wait_review' then 1 else 0 end)`,
  unread: sql<number>`sum(case when ${session_table.status} = 'done' then 1 else 0 end)`,
} as const;

/** Map a row to the wire type. */
function toAutomation(row: AutomationModel): Automation {
  return {
    id: row.id,
    name: row.name ?? null,
    prompt: row.prompt,
    botId: row.botId,
    projectId: row.projectId ?? null,
    computerId: row.computerId ?? null,
    model: row.model ?? null,
    modelEffort: row.modelEffort ?? null,
    approvalPolicy: row.approvalPolicy,
    outputMode: row.outputMode,
    recurrence: row.recurrence as RecurrenceRule,
    startsAt: row.startsAt?.getTime() ?? null,
    endsAt: row.endsAt?.getTime() ?? null,
    enabled: row.enabled,
    runGuard: row.runGuard ?? null,
    dueAt: row.dueAt.getTime(),
    mergedSessionId: row.mergedSessionId ?? null,
    sourceSessionId: row.sourceSessionId ?? null,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

/** Refuse a Firing Window whose end is before its start. */
const assertValidWindow = (window: AutomationWindow): void => {
  if (!isValidAutomationWindow(window)) {
    throw new AutomationWindowInvalidError(window);
  }
};

/** The fields a caller may set when it creates an Automation. */
export type AutomationCreateInput = {
  botId: string;
  prompt: string;
  name?: string | null;
  projectId?: string | null;
  computerId?: string | null;
  model?: ModelRef | null;
  modelEffort?: string | null;
  approvalPolicy?: ApprovalPolicy;
  outputMode?: AutomationOutputMode;
  recurrence: RecurrenceDraft;
  startsAt?: number | null;
  endsAt?: number | null;
  enabled?: boolean;
  runGuard?: AutomationRunGuardOverride | null;
  /** Provenance only: the chat that asked for it. */
  sourceSessionId?: string | null;
};

/**
 * The fields a caller may change.
 *
 * An absent field is unchanged, and a `null` clears a nullable one. `enabled` is
 * the pause switch, and the store owns what resuming means.
 */
export type AutomationUpdateInput = {
  prompt?: string;
  botId?: string;
  name?: string | null;
  projectId?: string | null;
  computerId?: string | null;
  model?: ModelRef | null;
  modelEffort?: string | null;
  approvalPolicy?: ApprovalPolicy;
  outputMode?: AutomationOutputMode;
  recurrence?: RecurrenceDraft;
  startsAt?: number | null;
  endsAt?: number | null;
  enabled?: boolean;
  runGuard?: AutomationRunGuardOverride | null;
};

/** Thrown when a Firing Window ends before it starts. */
export class AutomationWindowInvalidError extends Error {
  readonly startsAt: number | null;
  readonly endsAt: number | null;

  constructor(window: AutomationWindow) {
    super("the Firing Window cannot end before it starts");
    this.name = "AutomationWindowInvalidError";
    this.startsAt = window.startsAt;
    this.endsAt = window.endsAt;
  }
}

/** Thrown when a named Automation does not exist or belongs to another Bot. */
export class AutomationNotFoundError extends Error {
  readonly automationId: string;

  constructor(automationId: string) {
    super(`automation ${automationId} was not found`);
    this.name = "AutomationNotFoundError";
    this.automationId = automationId;
  }
}

/**
 * Thrown when an Automation could never start.
 *
 * The row names no Model and its Bot names no default, so every firing would skip
 * it and warn (ADR 0031).
 */
export class AutomationModelRequiredError extends Error {
  readonly botId: string;

  constructor(botId: string) {
    super("bot has no default model, so this Automation needs one stated");
    this.name = "AutomationModelRequiredError";
    this.botId = botId;
  }
}

/** The Model and effort one firing runs with, already resolved. */
type FiringModel = { model: ModelRef; modelEffort?: string };

export class AutomationStore {
  readonly #db: Database;
  readonly #resolveBot: (botId: string) => Promise<BotDefaults>;
  readonly #resolveTimeZone: () => Promise<string>;
  readonly #now: () => number;

  constructor(deps: {
    db: Database;
    /** The Bot defaults a firing falls back to; the runtime binds this to the Bot service. */
    resolveBot: (botId: string) => Promise<BotDefaults>;
    /** The IANA time zone that a calendar rule freezes at write time. */
    resolveTimeZone: () => Promise<string>;
    /** The clock; tests move it. */
    now?: () => number;
  }) {
    this.#db = deps.db;
    this.#resolveBot = deps.resolveBot;
    this.#resolveTimeZone = deps.resolveTimeZone;
    this.#now = deps.now ?? Date.now;
  }

  /** Every Automation, newest change first; one Bot's when `botId` is given. */
  async list(input: { botId?: string } = {}): Promise<Automation[]> {
    const rows = await this.#db
      .select()
      .from(automation_table)
      .where(
        input.botId === undefined
          ? undefined
          : eq(automation_table.botId, input.botId)
      )
      .orderBy(desc(automation_table.updatedAt));

    return rows.map(toAutomation);
  }

  /** One Automation, or null when it does not exist. */
  async get(automationId: string): Promise<Automation | null> {
    const [row] = await this.#db
      .select()
      .from(automation_table)
      .where(eq(automation_table.id, automationId));

    return row === undefined ? null : toAutomation(row);
  }

  /**
   * Create one Automation.
   *
   * The calendar rule freezes the user's time zone here, so a later setting change
   * does not move a rule that is already written (ADR 0031). The model is
   * checked now: an Automation that can never start is worse than a refused call.
   */
  async create(input: AutomationCreateInput): Promise<Automation> {
    const bot = await this.#resolveBot(input.botId);
    const timeZone = await this.#resolveTimeZone();
    const recurrence = resolveRecurrence(input.recurrence, timeZone);
    const now = this.#now();
    const model = input.model ?? bot.defaultModel;

    if (model === null) {
      throw new AutomationModelRequiredError(bot.id);
    }

    const window: AutomationWindow = {
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
    };
    assertValidWindow(window);

    const next = nextAutomationFiring(
      { recurrence, ...window },
      { from: now, after: now }
    );
    const enabled = (input.enabled ?? true) && next.inWindow !== null;
    const dueAt = next.inWindow ?? next.candidate;

    const effectiveProjectId = input.projectId ?? null;
    const effectiveComputerId =
      effectiveProjectId !== null ? null : (input.computerId ?? null);

    const [row] = await this.#db
      .insert(automation_table)
      .values({
        name: input.name ?? null,
        prompt: input.prompt,
        botId: bot.id,
        projectId: effectiveProjectId,
        computerId: effectiveComputerId,
        model: input.model ?? null,
        modelEffort: input.modelEffort ?? null,
        approvalPolicy: input.approvalPolicy ?? bot.defaultApprovalPolicy,
        outputMode: input.outputMode ?? DEFAULT_AUTOMATION_OUTPUT_MODE,
        recurrence,
        startsAt: window.startsAt === null ? null : new Date(window.startsAt),
        endsAt: window.endsAt === null ? null : new Date(window.endsAt),
        enabled,
        runGuard: input.runGuard ?? null,
        dueAt: new Date(dueAt),
        sourceSessionId: input.sourceSessionId ?? null,
        createdAt: new Date(now),
        updatedAt: new Date(now),
      })
      .returning();

    if (!row) {
      throw new Error("automation insert did not produce a row");
    }

    return toAutomation(row);
  }

  /**
   * Change one Automation.
   *
   * A new rule computes from now. A resume or a start change computes from the
   * old due time: the phase of an interval survives, and `after: now` still drops
   * missed firings, so a paused Automation never fires a backlog (ADR 0031). Any
   * other change keeps `dueAt`, because the cadence did not change.
   *
   * The read, the check, and the write share one transaction. A firing that
   * commits between a separate read and write would otherwise lose the `dueAt`
   * it advanced, and the scan would fire the same occurrence twice.
   */
  async update(
    automationId: string,
    patch: AutomationUpdateInput
  ): Promise<Automation> {
    // The Bot read may create the Default Bot, so it stays outside the write.
    const stored = await this.get(automationId);

    if (stored === null) {
      throw new AutomationNotFoundError(automationId);
    }
    // The Bot read may create the Default Bot, so it stays outside the write. The
    // same refusal as `create`: an edit must not leave a row that never starts.
    const bot = await this.#resolveBot(patch.botId ?? stored.botId);
    const model = patch.model === undefined ? stored.model : patch.model;

    if ((model ?? bot.defaultModel) === null) {
      throw new AutomationModelRequiredError(bot.id);
    }
    const timeZone = await this.#resolveTimeZone();
    const now = this.#now();

    return await this.#db.transaction(async (tx) => {
      const [currentRow] = await tx
        .select()
        .from(automation_table)
        .where(eq(automation_table.id, automationId));

      if (currentRow === undefined) {
        throw new AutomationNotFoundError(automationId);
      }

      const current = toAutomation(currentRow);
      const recurrence =
        patch.recurrence === undefined
          ? current.recurrence
          : resolveRecurrence(patch.recurrence, timeZone);
      const window: AutomationWindow = {
        startsAt:
          patch.startsAt === undefined ? current.startsAt : patch.startsAt,
        endsAt: patch.endsAt === undefined ? current.endsAt : patch.endsAt,
      };
      assertValidWindow(window);

      const resuming = patch.enabled === true && !current.enabled;
      const ruleChanged = !sameRecurrence(recurrence, current.recurrence);
      const startChanged = window.startsAt !== current.startsAt;
      const recompute = resuming || ruleChanged || startChanged;
      const requestedEnabled = patch.enabled ?? current.enabled;
      let enabled = requestedEnabled;
      let dueAt: number;

      if (recompute) {
        const next = nextAutomationFiring(
          { recurrence, ...window },
          {
            from: ruleChanged ? now : current.dueAt,
            after: now,
          }
        );

        dueAt = next.inWindow ?? next.candidate;

        if (requestedEnabled && next.inWindow === null) {
          enabled = false;
        }
      } else {
        ({ dueAt } = current);

        if (
          requestedEnabled &&
          (isAutomationWindowEnded(window, now) ||
            (window.endsAt !== null && dueAt > window.endsAt))
        ) {
          enabled = false;
        }
      }

      const nextProjectId =
        patch.projectId === undefined ? current.projectId : patch.projectId;
      const nextComputerId =
        nextProjectId !== null
          ? null
          : patch.computerId === undefined
            ? current.computerId
            : patch.computerId;

      const [row] = await tx
        .update(automation_table)
        .set({
          ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
          ...(patch.botId === undefined ? {} : { botId: patch.botId }),
          ...(patch.name === undefined ? {} : { name: patch.name }),
          ...(patch.projectId === undefined
            ? {}
            : { projectId: patch.projectId }),
          computerId: nextComputerId,
          ...(patch.model === undefined ? {} : { model: patch.model }),
          ...(patch.modelEffort === undefined
            ? {}
            : { modelEffort: patch.modelEffort }),
          ...(patch.approvalPolicy === undefined
            ? {}
            : { approvalPolicy: patch.approvalPolicy }),
          ...(patch.outputMode === undefined
            ? {}
            : { outputMode: patch.outputMode }),
          enabled,
          ...(patch.runGuard === undefined ? {} : { runGuard: patch.runGuard }),
          recurrence,
          startsAt: window.startsAt === null ? null : new Date(window.startsAt),
          endsAt: window.endsAt === null ? null : new Date(window.endsAt),
          dueAt: new Date(dueAt),
          updatedAt: new Date(now),
        })
        .where(eq(automation_table.id, automationId))
        .returning();

      if (!row) {
        throw new AutomationNotFoundError(automationId);
      }

      return toAutomation(row);
    });
  }

  /**
   * Delete the Automation row only.
   *
   * The Automation deletion service removes its run sessions through the
   * Delete Session lifecycle before this call (ADR 0022, ADR 0031).
   * @param automationId - The Automation to delete.
   * @returns Whether a row was deleted.
   */
  async deleteRow(automationId: string): Promise<boolean> {
    const result = await this.#db
      .delete(automation_table)
      .where(eq(automation_table.id, automationId));

    return result.rowsAffected > 0;
  }

  /**
   * Fire one Automation now, without moving its cadence.
   *
   * `dueAt` stays where it was: an ad hoc run is not an occurrence, and the
   * regular cadence must survive the test (ADR 0031).
   */
  async runNow(automationId: string): Promise<FiredAutomation> {
    const automation = await this.get(automationId);

    if (automation === null) {
      throw new AutomationNotFoundError(automationId);
    }

    const bot = await this.#resolveBot(automation.botId);
    const now = this.#now();
    const firing = this.#firingModel(automation, bot);

    if (firing === null) {
      return {
        automationId,
        sessionId: null,
        dueAt: automation.dueAt,
        firedAt: now,
        skipped: "no-model",
      };
    }

    const targetComputerId = await this.#resolveFiringComputerId(
      automation,
      bot
    );

    return await this.#db.transaction(async (tx) => {
      const target = await this.#targetSession(
        tx,
        automation,
        targetComputerId,
        now
      );

      if (target.kind === "skipped") {
        return {
          automationId,
          sessionId: null,
          dueAt: automation.dueAt,
          firedAt: now,
          skipped: target.reason,
        };
      }

      // A manual run is not an occurrence: the notice names the scheduled time
      // that is still ahead, not a time this run would have moved to.
      await this.#landFiring(tx, automation, firing, target.sessionId, {
        dueAt: automation.dueAt,
        firedAt: now,
        nextDueAt: automation.dueAt,
        manual: true,
      });

      if (target.mergedSessionId !== null) {
        await tx
          .update(automation_table)
          .set({
            mergedSessionId: target.mergedSessionId,
            updatedAt: new Date(now),
          })
          .where(eq(automation_table.id, automationId));
      }

      return {
        automationId,
        sessionId: target.sessionId,
        dueAt: automation.dueAt,
        firedAt: now,
        skipped: null,
      };
    });
  }

  /**
   * The Model and effort one firing runs with.
   *
   * The Automation's own choice, then its Bot's default: the Bot answers for the
   * work it owns, and an Automation that names no Model runs on what its Bot runs
   * on. The chain resolves before the write transaction, so a row that cannot
   * start never throws inside it. A null answer means this firing cannot run.
   */
  #firingModel(automation: Automation, bot: BotDefaults): FiringModel | null {
    const model = automation.model ?? bot.defaultModel;

    if (model === null) {
      return null;
    }

    const modelEffort =
      automation.modelEffort ?? bot.defaultEffort ?? undefined;

    return { model, ...(modelEffort === undefined ? {} : { modelEffort }) };
  }

  /**
   * Fire every enabled Automation that is due.
   *
   * One transaction covers the run session, the inbox item, and the new `dueAt`,
   * so a crash never loses a firing and never lands one twice. The scan loop wakes
   * the sessions after it commits.
   */
  async fireDueAutomations(now: number): Promise<FiredAutomation[]> {
    const due = await this.#db
      .select()
      .from(automation_table)
      .where(
        and(
          eq(automation_table.enabled, true),
          lte(automation_table.dueAt, new Date(now))
        )
      )
      .orderBy(asc(automation_table.dueAt));

    if (due.length === 0) {
      return [];
    }

    // The Bot and Model reads happen before the write transaction: the Default
    // Bot may be created on the first read, and a row that cannot start must be
    // skipped here instead of throwing inside the transaction and rolling back
    // every other firing.
    const runnable: {
      automation: Automation;
      firing: FiringModel;
      targetComputerId: string;
    }[] = [];
    const pastWindow: Automation[] = [];

    for (const row of due) {
      const automation = toAutomation(row);

      if (isAutomationWindowEnded(automation, now)) {
        pastWindow.push(automation);
        continue;
      }

      try {
        const bot = await this.#resolveBot(automation.botId);
        const firing = this.#firingModel(automation, bot);

        if (firing === null) {
          logger.warn(
            `[automations] ${automation.id} has no model to run with; it keeps its due time`
          );
          continue;
        }

        const targetComputerId = await this.#resolveFiringComputerId(
          automation,
          bot
        );
        runnable.push({ automation, firing, targetComputerId });
      } catch (error) {
        // One Automation whose Bot or Model cannot be read must not stop every
        // other firing. It keeps its due time, and the next scan tries again.
        logger.warn(
          `[automations] cannot prepare automation ${automation.id}`,
          error
        );
      }
    }

    if (runnable.length === 0 && pastWindow.length === 0) {
      return [];
    }

    return await this.#db.transaction(async (tx) => {
      const fired: FiredAutomation[] = [];

      for (const automation of pastWindow) {
        const next = nextAutomationFiring(
          {
            recurrence: automation.recurrence,
            startsAt: automation.startsAt,
            endsAt: automation.endsAt,
          },
          { from: automation.dueAt, after: now }
        );

        await tx
          .update(automation_table)
          .set({
            dueAt: new Date(next.inWindow ?? next.candidate),
            enabled: false,
            updatedAt: new Date(now),
          })
          .where(eq(automation_table.id, automation.id));
      }

      for (const { automation, firing, targetComputerId } of runnable) {
        // Compute the next time from `now`, not from `dueAt`: after downtime the
        // missed occurrences collapse into this one firing (ADR 0031).
        const next = nextAutomationFiring(
          {
            recurrence: automation.recurrence,
            startsAt: automation.startsAt,
            endsAt: automation.endsAt,
          },
          { from: automation.dueAt, after: now }
        );
        const nextDueAt = next.inWindow ?? next.candidate;
        const target = await this.#targetSession(
          tx,
          automation,
          targetComputerId,
          now
        );

        if (target.kind === "session") {
          await this.#landFiring(tx, automation, firing, target.sessionId, {
            dueAt: automation.dueAt,
            firedAt: now,
            nextDueAt,
            manual: false,
          });
        }

        await tx
          .update(automation_table)
          .set({
            dueAt: new Date(nextDueAt),
            ...(next.inWindow === null ? { enabled: false } : {}),
            updatedAt: new Date(now),
          })
          .where(eq(automation_table.id, automation.id));
        // The merged session the firing moved into is part of the same commit.
        if (target.kind === "session" && target.mergedSessionId !== null) {
          await tx
            .update(automation_table)
            .set({ mergedSessionId: target.mergedSessionId })
            .where(eq(automation_table.id, automation.id));
        }

        fired.push({
          automationId: automation.id,
          sessionId: target.kind === "session" ? target.sessionId : null,
          dueAt: automation.dueAt,
          firedAt: now,
          skipped: target.kind === "skipped" ? target.reason : null,
        });
      }

      return fired;
    });
  }

  /** The counts the scan loop reports. */
  async automationCounts(): Promise<{ enabled: number; total: number }> {
    const [row] = await this.#db
      .select({
        total: count(),
        enabled: sql<number>`sum(case when ${automation_table.enabled} then 1 else 0 end)`,
      })
      .from(automation_table);

    return {
      enabled: row?.enabled ?? 0,
      total: row?.total ?? 0,
    };
  }

  /**
   * The sidebar folders: Automations that have at least one run.
   *
   * An Automation with no run has nothing to open, so it stays out of the list and
   * the sidebar stays quiet (ADR 0031).
   */
  async folders(): Promise<AutomationFolder[]> {
    const grouped = await this.#db
      .select({
        automationId: session_table.automationId,
        sessionCount: count(),
        lastActivity: max(session_table.updatedAt),
        ...SESSION_COUNTS,
      })
      .from(session_table)
      .where(
        and(
          eq(session_table.kind, "automation"),
          isNull(session_table.deletedAt)
        )
      )
      .groupBy(session_table.automationId);

    const withRuns = grouped.filter(
      (row): row is typeof row & { automationId: string } =>
        row.automationId !== null && row.sessionCount > 0
    );

    if (withRuns.length === 0) {
      return [];
    }

    const rows = await this.#db
      .select()
      .from(automation_table)
      .where(
        inArray(
          automation_table.id,
          withRuns.map((row) => row.automationId)
        )
      );
    const byId = new Map(rows.map((row) => [row.id, toAutomation(row)]));

    return withRuns
      .flatMap((group) => {
        const automation = byId.get(group.automationId);

        return automation === undefined
          ? []
          : [
              {
                automation,
                sessionCount: group.sessionCount,
                lastActivity:
                  group.lastActivity?.getTime() ?? automation.updatedAt,
                waitReview: group.waitReview ?? 0,
                unread: group.unread ?? 0,
              },
            ];
      })
      .toSorted((left, right) => right.lastActivity - left.lastActivity);
  }

  /** The run sessions of one Automation, newest activity first. */
  async sessions(automationId: string): Promise<AutomationSessionSummary[]> {
    const rows = await this.#db
      .select({
        id: session_table.id,
        title: session_table.title,
        status: session_table.status,
        createdAt: session_table.createdAt,
        updatedAt: session_table.updatedAt,
      })
      .from(session_table)
      .where(
        and(
          eq(session_table.automationId, automationId),
          eq(session_table.kind, "automation"),
          isNull(session_table.deletedAt)
        )
      )
      .orderBy(desc(session_table.updatedAt));

    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      createdAt: row.createdAt.getTime(),
      lastActivity: row.updatedAt.getTime(),
    }));
  }

  /** The badge: runs that wait for a decision, then the settled runs nobody read. */
  async badge(): Promise<AutomationBadge> {
    const [row] = await this.#db
      .select({
        ...SESSION_COUNTS,
      })
      .from(session_table)
      .where(
        and(
          eq(session_table.kind, "automation"),
          isNull(session_table.deletedAt)
        )
      );

    return {
      waitReview: row?.waitReview ?? 0,
      unread: row?.unread ?? 0,
    };
  }

  /** Resolve the Automation's target Computer using the single ADR-0098 formula. */
  async #resolveFiringComputerId(
    automation: Automation,
    bot: BotDefaults
  ): Promise<string> {
    let projectComputerId: string | null = null;
    if (automation.projectId !== null) {
      const [project] = await this.#db
        .select({ computerId: project_table.computerId })
        .from(project_table)
        .where(eq(project_table.id, automation.projectId))
        .limit(1);
      projectComputerId = project?.computerId ?? LOCAL_COMPUTER_ID;
    }

    return resolveTargetComputerId({
      projectComputerId,
      requestedComputerId: automation.computerId,
      botDefaultComputerId: bot.sandbox?.defaultComputerId ?? null,
    });
  }

  /**
   * Insert one run session, titled with the firing time and the Prompt.
   *
   * The row reads like the other rows while the first turn runs: the time orders
   * it, the Prompt says what it is. The title extension replaces the second half
   * with a summary after that turn settles (ADR 0031).
   */
  async #insertRunSession(
    tx: Transaction,
    automation: Automation,
    targetComputerId: string,
    stamp: string
  ): Promise<string> {
    const sessionId = randomUUID();

    await tx.insert(session_table).values({
      id: sessionId,
      title: automationRunTitle(stamp, deriveAutomationName(automation.prompt)),
      botId: automation.botId,
      projectId: automation.projectId,
      computerId: targetComputerId,
      kind: "automation",
      automationId: automation.id,
      approvalPolicy: automation.approvalPolicy,
      metadata: {},
    });

    return sessionId;
  }

  /**
   * The session one firing writes into.
   *
   * `merged` reuses its session while that session still exists and still matches
   * the Bot, Project, and target Computer. `isolated` starts a clean one, and
   * skips the firing when the previous run is still going or waits for approval.
   */
  async #targetSession(
    tx: Transaction,
    automation: Automation,
    targetComputerId: string,
    now: number
  ): Promise<
    | { kind: "session"; sessionId: string; mergedSessionId: string | null }
    | { kind: "skipped"; reason: "previous-run-active" }
  > {
    const stamp = formatFiringStamp(now, await this.#resolveTimeZone());

    if (automation.outputMode === "merged") {
      if (automation.mergedSessionId !== null) {
        const [existing] = await tx
          .select({
            id: session_table.id,
            title: session_table.title,
            botId: session_table.botId,
            projectId: session_table.projectId,
            computerId: session_table.computerId,
          })
          .from(session_table)
          .where(
            and(
              eq(session_table.id, automation.mergedSessionId),
              isNull(session_table.deletedAt)
            )
          );

        if (
          existing !== undefined &&
          existing.botId === automation.botId &&
          (existing.projectId ?? null) === automation.projectId &&
          existing.computerId === targetComputerId
        ) {
          await tx
            .update(session_table)
            .set({
              title: automationRunStamp(existing.title, stamp),
            })
            .where(eq(session_table.id, existing.id));

          return {
            kind: "session",
            sessionId: existing.id,
            mergedSessionId: null,
          };
        }
      }

      const sessionId = await this.#insertRunSession(
        tx,
        automation,
        targetComputerId,
        stamp
      );

      return { kind: "session", sessionId, mergedSessionId: sessionId };
    }

    const [active] = await tx
      .select({ id: session_table.id })
      .from(session_table)
      .where(
        and(
          eq(session_table.automationId, automation.id),
          isNull(session_table.deletedAt),
          sql`(${session_table.status} in ('running', 'wait_review') or ${session_table.activeStreamId} is not null)`
        )
      )
      .limit(1);

    if (active !== undefined) {
      return { kind: "skipped", reason: "previous-run-active" };
    }

    const sessionId = await this.#insertRunSession(
      tx,
      automation,
      targetComputerId,
      stamp
    );

    return { kind: "session", sessionId, mergedSessionId: null };
  }

  /** Write the inbox item of one firing. */
  async #landFiring(
    tx: Transaction,
    automation: Automation,
    firingModel: FiringModel,
    sessionId: string,
    firing: {
      dueAt: number;
      firedAt: number;
      nextDueAt: number;
      manual: boolean;
    }
  ): Promise<void> {
    await landAutomationInboxItemIn(tx, {
      sessionId,
      // A merged run takes the whole batch, so one key keeps the newest body and
      // lets every queued firing collapse into it. An isolated run has its own
      // session, so its item is its own.
      dedupeKey:
        automation.outputMode === "merged"
          ? `automation:${automation.id}`
          : `automation:${automation.id}:${sessionId}`,
      content: composeAutomationTurn({
        automationId: automation.id,
        name: automation.name ?? deriveAutomationName(automation.prompt),
        prompt: automation.prompt,
        recurrence: automation.recurrence,
        ...firing,
      }),
      payload: {
        ...firingModel,
        ...(automation.projectId === null
          ? {}
          : { projectId: automation.projectId }),
      },
    });
  }
}

export type { FiredAutomation };
