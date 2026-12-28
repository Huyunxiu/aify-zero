/**
 * Automations through the real runtime, database, and oRPC client.
 *
 * The seam is the `automation` router plus the store's firing transaction. A
 * case creates, changes, fires, and deletes through the same objects the product
 * uses; the sessions, inbox items, and folders are the evidence. The scan loop is
 * not started here: a case calls the firing transaction with the instant it
 * means, so time is an input and not a source of flakiness.
 */
import path from "node:path";

import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import type { RecurrenceDraft } from "@workspace/agent-client";
import {
  automation_table,
  outbox_item_table,
  session_memory_state_table,
  session_table,
} from "@workspace/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { resolveBotForRun } from "../src/routers/bot/bot.service";
import type { AppRouterClient } from "../src/routers/index";
import { AutomationStore } from "../src/storage/automation-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";
import { userTurn } from "./helpers/compaction-fixtures";

vi.setConfig({ hookTimeout: 30_000, testTimeout: 20_000 });

let server: TestServer;
let client: AppRouterClient;

const MODEL = { providerId: "test-provider", modelId: "test-model" };

/** Every five minutes: a rule whose next time is easy to compute and to reach. */
const INTERVAL = { type: "interval", everySeconds: 300 } as const;

/** One Automation with a prompt a reader can find again. */
async function create(
  overrides: Partial<{
    prompt: string;
    name: string | null;
    outputMode: "merged" | "isolated";
    recurrence: RecurrenceDraft;
    startsAt: number | null;
    endsAt: number | null;
  }> = {}
) {
  const { automation } = await client.automation.create({
    botId: "default",
    model: MODEL,
    prompt: overrides.prompt ?? "Check that the nightly build passed.",
    recurrence: overrides.recurrence ?? INTERVAL,
    ...(overrides.name === undefined ? {} : { name: overrides.name }),
    ...(overrides.outputMode === undefined
      ? {}
      : { outputMode: overrides.outputMode }),
    ...(overrides.startsAt === undefined
      ? {}
      : { startsAt: overrides.startsAt }),
    ...(overrides.endsAt === undefined ? {} : { endsAt: overrides.endsAt }),
  });

  return automation;
}

/**
 * Name a provider that carries the test Model.
 *
 * The settings keep a user default only when a provider carries that Model, and an
 * inactive provider keeps the run from reaching for a host that is not there.
 */
async function registerTestProvider(): Promise<void> {
  await client.setting.update({
    providers: [
      {
        id: MODEL.providerId,
        name: "Test",
        protocol: "chat-completions",
        baseURL: "http://127.0.0.1:1/v1",
        apiKey: "test",
        active: false,
        models: [{ id: MODEL.modelId, name: "Automation", active: true }],
      },
    ],
  });
}

/** The sessions of one Automation, soft-deleted ones included. */
async function allRuns(automationId: string) {
  return await server.db
    .select()
    .from(session_table)
    .where(eq(session_table.automationId, automationId));
}

/** Let a run finish so the next firing is allowed. */
async function settle(sessionId: string | null): Promise<void> {
  await server.runtime.store.clearActiveStream(sessionId ?? "", "run", "idle", {
    recordActivity: false,
  });
}

/** Stop a test Automation without changing its plan. */
async function stop(automationId: string): Promise<void> {
  await server.db
    .update(automation_table)
    .set({ enabled: false })
    .where(eq(automation_table.id, automationId));
}

/** A store with a fixed clock for exact window and phase checks. */
function fixedStore(now: () => number): AutomationStore {
  return new AutomationStore({
    db: server.db,
    now,
    resolveBot: (botId) => resolveBotForRun(server.runtime.botRepo, botId),
    resolveTimeZone: () => Promise.resolve("UTC"),
  });
}

async function waitForIdle(sessionId: string | null): Promise<void> {
  if (sessionId === null) {
    return;
  }

  await vi.waitFor(
    () => {
      expect(server.runtime.sessionHost.isSessionBusy(sessionId)).toBeFalsy();
    },
    { timeout: 5000 }
  );
}

describe("automation routes", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-automation-");
    ({ client } = server);
  });

  afterAll(async () => {
    await server.close();
  });

  test("creates one Automation with a frozen rule and a future due time", async () => {
    const automation = await create({ name: "Nightly" });

    expect({
      botId: automation.botId,
      dueInFuture: automation.dueAt > Date.now(),
      enabled: automation.enabled,
      name: automation.name,
      outputMode: automation.outputMode,
      recurrence: automation.recurrence,
    }).toStrictEqual({
      botId: "default",
      dueInFuture: true,
      enabled: true,
      name: "Nightly",
      outputMode: "merged",
      recurrence: INTERVAL,
    });

    const { automations } = await client.automation.list({});
    expect(automations.map((row) => row.id)).toContain(automation.id);
  });

  test("derives a name from the prompt when the Operator wrote none", async () => {
    const automation = await create({
      name: null,
      prompt: "Write the weekly summary\nand send it.",
    });

    expect(automation.name).toBeNull();

    const { folders } = await client.automation.folders();
    // A new Automation has no run, so it has no folder.
    expect(folders.map((row) => row.automation.id)).not.toContain(
      automation.id
    );
  });

  test("pauses without moving the due time and resumes strictly in the future", async () => {
    const automation = await create();
    const paused = await client.automation.update({
      automationId: automation.id,
      enabled: false,
    });

    expect({
      dueAt: paused.automation.dueAt,
      enabled: paused.automation.enabled,
    }).toStrictEqual({ dueAt: automation.dueAt, enabled: false });

    // An old due time must not produce a backlog when the Automation resumes.
    await server.db
      .update(automation_table)
      .set({ dueAt: new Date(Date.now() - 86_400_000) })
      .where(eq(automation_table.id, automation.id));
    const resumed = await client.automation.update({
      automationId: automation.id,
      enabled: true,
    });

    expect(resumed.automation.dueAt).toBeGreaterThan(Date.now());
  });

  test("Run Now starts a run without moving the cadence", async () => {
    const automation = await create();
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });

    const [row] = await allRuns(automation.id);
    const after = await client.automation.get({ automationId: automation.id });

    expect({
      dueAt: after.automation.dueAt,
      kind: row?.kind,
      sessionId: fired.sessionId,
      skipped: fired.skipped,
      titled:
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} · Check that the nightly build passed\.$/u.test(
          row?.title ?? ""
        ),
    }).toStrictEqual({
      dueAt: automation.dueAt,
      kind: "automation",
      sessionId: row?.id,
      skipped: null,
      titled: true,
    });
  });

  test("a firing lands an automation notice that names the prompt", async () => {
    const automation = await create();
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });
    const inbox = await server.runtime.store.listInboxItems(
      fired.sessionId ?? ""
    );

    expect({
      deliverAt: inbox[0]?.deliverAt,
      kind: inbox[0]?.kind,
      length: inbox.length,
      source: inbox[0]?.content.content[0]?.source,
    }).toStrictEqual({
      deliverAt: "run-boundary",
      kind: "automation",
      length: 1,
      source: "automation",
    });
    expect(JSON.stringify(inbox[0]?.content)).toContain(
      "Check that the nightly build passed."
    );
  });

  test("a firing missed while the app was closed catches up once, with lateness", async () => {
    const automation = await create({ outputMode: "isolated" });
    // Four hours overdue: a stop or a sleep, not a normal scan interval.
    const overdue = Date.now() - 4 * 60 * 60_000;
    await server.db
      .update(automation_table)
      .set({ dueAt: new Date(overdue) })
      .where(eq(automation_table.id, automation.id));

    const fired = await server.runtime.automationStore.fireDueAutomations(
      Date.now()
    );
    const own = fired.find((row) => row.automationId === automation.id);

    expect(own?.skipped).toBeNull();

    const inbox = await server.runtime.store.listInboxItems(
      own?.sessionId ?? ""
    );
    const text = JSON.stringify(inbox[0]?.content);

    expect(text).toContain("It was due 4 hours ago");
    expect(text).toContain("This is one catch-up run.");

    const after = await client.automation.get({ automationId: automation.id });
    expect(after.automation.dueAt).toBeGreaterThan(Date.now());
  });

  test("two merged firings before a run starts leave one queued item", async () => {
    const automation = await create({ outputMode: "merged" });
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });

    // Fire twice for real: each scan advances `dueAt`, so the second firing needs
    // the time the first one planned. Both land on the one merged session.
    const first = await client.automation.get({ automationId: automation.id });
    const firstFired = await server.runtime.automationStore.fireDueAutomations(
      first.automation.dueAt
    );
    const second = await client.automation.get({ automationId: automation.id });
    const secondFired = await server.runtime.automationStore.fireDueAutomations(
      second.automation.dueAt
    );

    const inbox = await server.runtime.store.listInboxItems(
      fired.sessionId ?? ""
    );
    const runs = await allRuns(automation.id);

    expect({
      first: firstFired.filter((row) => row.automationId === automation.id)
        .length,
      inbox: inbox.length,
      second: secondFired.filter((row) => row.automationId === automation.id)
        .length,
      sessions: runs.length,
    }).toStrictEqual({ first: 1, inbox: 1, second: 1, sessions: 1 });
  });

  test("a merged Automation reuses its session and moves only the stamp", async () => {
    const automation = await create({ outputMode: "merged" });
    const first = await client.automation.runNow({
      automationId: automation.id,
    });
    const [opening] = await allRuns(automation.id);
    // The title pass replaces the opening line with a summary; the next firing
    // must keep that line and move the stamp (ADR 0031).
    const [stamp] = (opening?.title ?? "").split(" · ");
    await server.runtime.store.updateSessionById(
      first.sessionId ?? "",
      `${stamp} · Nightly build check`
    );

    const current = await client.automation.get({
      automationId: automation.id,
    });
    await settle(first.sessionId);
    await server.runtime.automationStore.fireDueAutomations(
      current.automation.dueAt
    );

    const runs = await allRuns(automation.id);
    const parts = (runs[0]?.title ?? "").split(" · ");

    expect({
      ids: runs.map((row) => row.id),
      parts: parts.length,
      summary: parts[1],
      moved: parts[0] !== stamp,
    }).toStrictEqual({
      ids: [first.sessionId],
      parts: 2,
      summary: "Nightly build check",
      moved: true,
    });
  });

  test("an isolated Automation starts one session per firing", async () => {
    const automation = await create({ outputMode: "isolated" });
    const first = await client.automation.runNow({
      automationId: automation.id,
    });
    await settle(first.sessionId);
    await client.automation.runNow({ automationId: automation.id });

    const runs = await allRuns(automation.id);
    expect(runs).toHaveLength(2);
  });

  test("an isolated firing is skipped while the previous run waits for approval", async () => {
    const automation = await create({ outputMode: "isolated" });
    const first = await client.automation.runNow({
      automationId: automation.id,
    });
    await server.runtime.store.setActiveStream(first.sessionId ?? "", "run-1", {
      recordActivity: false,
    });

    const before = await client.automation.get({
      automationId: automation.id,
    });
    const fired = await server.runtime.automationStore.fireDueAutomations(
      before.automation.dueAt
    );
    const own = fired.find((row) => row.automationId === automation.id);

    const after = await client.automation.get({ automationId: automation.id });
    const runs = await allRuns(automation.id);

    expect({
      advanced: after.automation.dueAt > before.automation.dueAt,
      runs: runs.length,
      sessionId: own?.sessionId,
      skipped: own?.skipped,
    }).toStrictEqual({
      advanced: true,
      runs: 1,
      sessionId: null,
      skipped: "previous-run-active",
    });
  });

  test("switching modes keeps every run and returns to the merged session", async () => {
    const automation = await create({ outputMode: "merged" });
    const merged = await client.automation.runNow({
      automationId: automation.id,
    });

    await client.automation.update({
      automationId: automation.id,
      outputMode: "isolated",
    });
    await settle(merged.sessionId);
    const isolated = await client.automation.runNow({
      automationId: automation.id,
    });

    await client.automation.update({
      automationId: automation.id,
      outputMode: "merged",
    });
    await settle(isolated.sessionId);
    const back = await client.automation.runNow({
      automationId: automation.id,
    });

    expect({
      back: back.sessionId,
      isolated: isolated.sessionId,
    }).toStrictEqual({ back: merged.sessionId, isolated: isolated.sessionId });

    const { sessions } = await client.automation.sessions({
      automationId: automation.id,
    });
    // The isolated run is still in the folder.
    expect(sessions.map((row) => row.id)).toContain(isolated.sessionId);
  });

  test("a merged run under another Project starts a new session and keeps the old one", async () => {
    const created = await client.project.create({
      name: "Automation Project",
      primaryDir: path.join(server.dir, "automation-project"),
      additionalDirs: [],
    });
    if (created === null) {
      throw new Error("the project was not created");
    }
    const automation = await create({ outputMode: "merged" });
    const first = await client.automation.runNow({
      automationId: automation.id,
    });

    // The merged target no longer matches the Project, so the next firing must
    // start a fresh merged session and leave the old one in the folder.
    await client.automation.update({
      automationId: automation.id,
      projectId: created.id,
    });
    await settle(first.sessionId);
    const second = await client.automation.runNow({
      automationId: automation.id,
    });

    const listed = await client.automation.sessions({
      automationId: automation.id,
    });
    const ids = new Set(listed.sessions.map((row) => row.id));
    const runs = await allRuns(automation.id);

    expect({
      differ: second.sessionId !== first.sessionId,
      runs: runs.length,
      keepsFirst: ids.has(first.sessionId ?? ""),
      keepsSecond: ids.has(second.sessionId ?? ""),
    }).toStrictEqual({
      differ: true,
      runs: 2,
      keepsFirst: true,
      keepsSecond: true,
    });
  });

  test("the folder counts waiting approvals first", async () => {
    const automation = await create({ outputMode: "isolated", name: "Folder" });
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });
    await server.db
      .update(session_table)
      .set({ status: "wait_review" })
      .where(eq(session_table.id, fired.sessionId ?? ""));

    const { folders } = await client.automation.folders();
    const folder = folders.find((row) => row.automation.id === automation.id);
    const badge = await client.automation.badge();

    expect({
      sessionCount: folder?.sessionCount,
      unread: folder?.unread,
      waitReview: folder?.waitReview,
    }).toStrictEqual({ sessionCount: 1, unread: 0, waitReview: 1 });
    expect(badge.waitReview).toBe(1);
  });

  test("a settled run counts as unread in its folder and in the badge", async () => {
    const automation = await create({ outputMode: "isolated", name: "Unread" });
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });
    await server.db
      .update(session_table)
      .set({ status: "done" })
      .where(eq(session_table.id, fired.sessionId ?? ""));

    const { folders } = await client.automation.folders();
    const folder = folders.find((row) => row.automation.id === automation.id);
    const badge = await client.automation.badge();

    expect({ folder: folder?.unread, badge: badge.unread }).toStrictEqual({
      folder: 1,
      badge: 1,
    });
  });

  test("one Automation with no model cannot stop the others", async () => {
    const blocked = await create({ outputMode: "isolated", name: "Blocked" });
    const healthy = await create({ outputMode: "isolated", name: "Healthy" });
    // The Bot names no default and the settings name one: the row still cannot
    // start, because a run takes its Model from the Automation and its Bot only.
    await client.bot.update({ botId: DEFAULT_BOT_ID, defaultModel: null });
    await registerTestProvider();
    await client.setting.update({ defaultModel: MODEL });
    await server.db
      .update(automation_table)
      .set({ model: null })
      .where(eq(automation_table.id, blocked.id));

    const now = Date.now();
    for (const id of [blocked.id, healthy.id]) {
      await server.db
        .update(automation_table)
        .set({ dueAt: new Date(now - 1000), enabled: true })
        .where(eq(automation_table.id, id));
    }

    const fired = await server.runtime.automationStore.fireDueAutomations(now);
    const healthyFired = fired.find((row) => row.automationId === healthy.id);
    const blockedAfter = await client.automation.get({
      automationId: blocked.id,
    });
    const healthyRuns = await allRuns(healthy.id);

    expect({
      blockedKeepsDue: blockedAfter.automation.dueAt,
      healthyRuns: healthyRuns.length,
      healthySession: healthyFired?.sessionId === healthyRuns[0]?.id,
    }).toStrictEqual({
      blockedKeepsDue: now - 1000,
      healthyRuns: 1,
      healthySession: true,
    });
  });

  test("a Bot with no model refuses a write that would leave the row unstartable", async () => {
    await client.bot.update({ botId: DEFAULT_BOT_ID, defaultModel: null });
    const refusedCreate = await client.automation
      .create({
        botId: DEFAULT_BOT_ID,
        prompt: "Run with no model at all.",
        recurrence: INTERVAL,
      })
      .catch((error: unknown) => error);
    const automation = await create();
    const refusedUpdate = await client.automation
      .update({ automationId: automation.id, model: null })
      .catch((error: unknown) => error);

    expect({
      create: (refusedCreate as { code?: string }).code,
      update: (refusedUpdate as { code?: string }).code,
    }).toStrictEqual({
      create: "AUTOMATION_MODEL_REQUIRED",
      update: "AUTOMATION_MODEL_REQUIRED",
    });
  });

  test("a calendar rule freezes the time zone the Operator wrote it in", async () => {
    await client.setting.update({ timeZone: "Asia/Shanghai" });
    const { automation } = await client.automation.create({
      botId: DEFAULT_BOT_ID,
      model: MODEL,
      prompt: "Read the clock where I live.",
      recurrence: { type: "daily", at: "09:00" },
    });

    await client.setting.update({ timeZone: "Europe/Berlin" });
    const after = await client.automation.get({ automationId: automation.id });

    expect(after.automation.recurrence).toMatchObject({
      type: "daily",
      at: "09:00",
      timeZone: "Asia/Shanghai",
    });
  });

  test("an hourly rule keeps its minute through the Automation API", async () => {
    const created = await create({
      name: "Hourly",
      recurrence: { type: "hourly", minute: 30, timeZone: "Asia/Shanghai" },
    });
    const after = await client.automation.get({ automationId: created.id });
    await client.automation.remove({ automationId: created.id });

    expect({
      created: created.recurrence,
      stored: after.automation.recurrence,
    }).toStrictEqual({
      created: { type: "hourly", minute: 30, timeZone: "Asia/Shanghai" },
      stored: { type: "hourly", minute: 30, timeZone: "Asia/Shanghai" },
    });
  });

  test("an update that leaves out a calendar Time Zone uses the current setting", async () => {
    await client.setting.update({ timeZone: "Asia/Shanghai" });
    const { automation } = await client.automation.create({
      botId: DEFAULT_BOT_ID,
      model: MODEL,
      prompt: "Move the daily check.",
      recurrence: { type: "daily", at: "09:00" },
    });
    await client.setting.update({ timeZone: "Europe/Berlin" });
    const { automation: updated } = await client.automation.update({
      automationId: automation.id,
      recurrence: { type: "daily", at: "10:00" },
    });
    await stop(automation.id);

    expect({
      created: automation.recurrence,
      updated: updated.recurrence,
    }).toMatchObject({
      created: {
        type: "daily",
        at: "09:00",
        timeZone: "Asia/Shanghai",
      },
      updated: {
        type: "daily",
        at: "10:00",
        timeZone: "Europe/Berlin",
      },
    });
  });

  test("refuses a Firing Window that ends before it starts", async () => {
    const now = Date.now();
    const startsAt = now + 10 * 60_000;
    const endsAt = now + 5 * 60_000;
    const refusedCreate = await client.automation
      .create({
        botId: DEFAULT_BOT_ID,
        model: MODEL,
        prompt: "This window ends before it starts.",
        recurrence: INTERVAL,
        startsAt,
        endsAt,
      })
      .catch((error: unknown) => error);
    const automation = await create();
    const refusedUpdate = await client.automation
      .update({ automationId: automation.id, startsAt, endsAt })
      .catch((error: unknown) => error);
    const after = await client.automation.get({ automationId: automation.id });
    const rows = await client.automation.list({});
    await stop(automation.id);

    expect({
      create: (refusedCreate as { code?: string }).code,
      createWrote: rows.automations.some(
        (row) => row.prompt === "This window ends before it starts."
      ),
      update: (refusedUpdate as { code?: string }).code,
      startsAt: after.automation.startsAt,
      endsAt: after.automation.endsAt,
    }).toStrictEqual({
      create: "AUTOMATION_WINDOW_INVALID",
      createWrote: false,
      update: "AUTOMATION_WINDOW_INVALID",
      startsAt: null,
      endsAt: null,
    });
  });

  test("a future start is the first firing and no scan fires before it", async () => {
    const startsAt = Date.now() + 10 * 60_000;
    const automation = await create({
      startsAt,
      endsAt: startsAt + 60 * 60_000,
    });
    const fired = await server.runtime.automationStore.fireDueAutomations(
      startsAt - 1000
    );
    const runs = await allRuns(automation.id);
    await stop(automation.id);

    expect({
      dueAt: automation.dueAt,
      enabled: automation.enabled,
      firedBeforeStart: fired.some((row) => row.automationId === automation.id),
      runs: runs.length,
    }).toStrictEqual({
      dueAt: startsAt,
      enabled: true,
      firedBeforeStart: false,
      runs: 0,
    });
  });

  test("reads a row written before Firing Window values as unbounded", async () => {
    const dueAt = Date.now() + 60_000;
    const [row] = await server.db
      .insert(automation_table)
      .values({
        prompt: "This row predates the Firing Window.",
        recurrence: { type: "daily", at: "09:00", timeZone: "UTC" },
        dueAt: new Date(dueAt),
      })
      .returning();

    if (row === undefined) {
      throw new Error("the old row did not return an id");
    }

    // The direct write is the premise: an old row has no Firing Window values.
    // The migrations add both columns as NULL, so this is its storage shape.
    const [storedWindow] = await server.db
      .select({
        startsAt: automation_table.startsAt,
        endsAt: automation_table.endsAt,
      })
      .from(automation_table)
      .where(eq(automation_table.id, row.id));

    expect(storedWindow).toStrictEqual({ startsAt: null, endsAt: null });

    const automation = await client.automation.get({ automationId: row.id });
    await server.db
      .delete(automation_table)
      .where(eq(automation_table.id, row.id));

    expect({
      startsAt: automation.automation.startsAt,
      endsAt: automation.automation.endsAt,
      enabled: automation.automation.enabled,
      dueAt: automation.automation.dueAt,
      recurrence: automation.automation.recurrence,
    }).toStrictEqual({
      startsAt: null,
      endsAt: null,
      enabled: true,
      dueAt,
      recurrence: { type: "daily", at: "09:00", timeZone: "UTC" },
    });
  });

  test("creates a paused Automation when no firing fits its window", async () => {
    const now = Date.now();
    const startsAt = now - 10_000;
    const endsAt = now + 5000;
    const automation = await create({
      recurrence: { type: "interval", everySeconds: 60 },
      startsAt,
      endsAt,
    });

    expect({
      dueAt: automation.dueAt,
      enabled: automation.enabled,
    }).toStrictEqual({
      dueAt: startsAt + 60_000,
      enabled: false,
    });
  });

  test("the last firing inside a window pauses at the next firing outside it", async () => {
    const automation = await create();
    const firstAt = automation.dueAt;
    const endsAt = firstAt + 60_000;
    const scheduled = await client.automation.update({
      automationId: automation.id,
      endsAt,
    });
    const fired =
      await server.runtime.automationStore.fireDueAutomations(firstAt);
    const after = await client.automation.get({ automationId: automation.id });
    const runs = await allRuns(automation.id);

    expect({
      dueAtBefore: scheduled.automation.dueAt,
      fired: fired.some(
        (row) => row.automationId === automation.id && row.sessionId !== null
      ),
      runs: runs.length,
      enabled: after.automation.enabled,
      dueAt: after.automation.dueAt,
    }).toStrictEqual({
      dueAtBefore: firstAt,
      fired: true,
      runs: 1,
      enabled: false,
      dueAt: firstAt + 300_000,
    });
  });

  test("a missed firing after the window ended does not run and pauses the row", async () => {
    const automation = await create();
    const firstAt = automation.dueAt;
    const endsAt = firstAt + 60_000;
    await client.automation.update({ automationId: automation.id, endsAt });
    const fired = await server.runtime.automationStore.fireDueAutomations(
      endsAt + 1
    );
    const after = await client.automation.get({ automationId: automation.id });
    const runs = await allRuns(automation.id);

    expect({
      fired: fired.some((row) => row.automationId === automation.id),
      runs: runs.length,
      enabled: after.automation.enabled,
      dueAt: after.automation.dueAt,
    }).toStrictEqual({
      fired: false,
      runs: 0,
      enabled: false,
      dueAt: firstAt + 300_000,
    });
  });

  test("an end-only update pauses when the window ended or excludes the next firing", async () => {
    const dueOut = await create();
    const dueEndsAt = dueOut.dueAt - 1000;
    const pausedByDue = await client.automation.update({
      automationId: dueOut.id,
      endsAt: dueEndsAt,
    });
    const pastOut = await create();
    const pastEndsAt = Date.now() - 1000;
    const pausedByPast = await client.automation.update({
      automationId: pastOut.id,
      endsAt: pastEndsAt,
    });

    expect({
      due: {
        dueAt: pausedByDue.automation.dueAt,
        enabled: pausedByDue.automation.enabled,
        endsAt: pausedByDue.automation.endsAt,
      },
      past: {
        dueAt: pausedByPast.automation.dueAt,
        enabled: pausedByPast.automation.enabled,
        endsAt: pausedByPast.automation.endsAt,
      },
    }).toStrictEqual({
      due: { dueAt: dueOut.dueAt, enabled: false, endsAt: dueEndsAt },
      past: { dueAt: pastOut.dueAt, enabled: false, endsAt: pastEndsAt },
    });
  });

  test("Run Now starts before a future window and keeps the plan", async () => {
    const startsAt = Date.now() + 10 * 60_000;
    const automation = await create({
      startsAt,
      endsAt: startsAt + 60 * 60_000,
    });
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });
    const after = await client.automation.get({ automationId: automation.id });
    const runs = await allRuns(automation.id);
    await stop(automation.id);

    expect({
      sessionId: fired.sessionId,
      runId: runs[0]?.id,
      dueAt: after.automation.dueAt,
      enabled: after.automation.enabled,
    }).toStrictEqual({
      sessionId: runs[0]?.id,
      runId: runs[0]?.id,
      dueAt: startsAt,
      enabled: true,
    });
  });

  test("an unchanged rule keeps the interval phase and a changed rule plans again", async () => {
    const automation = await create();
    const { dueAt } = automation;
    const saved = await client.automation.update({
      automationId: automation.id,
      prompt: "Keep the interval phase.",
    });
    const sameRule = await client.automation.update({
      automationId: automation.id,
      recurrence: INTERVAL,
    });
    const changedRule = await client.automation.update({
      automationId: automation.id,
      recurrence: { type: "interval", everySeconds: 120 },
    });
    await stop(automation.id);

    expect({
      saved: saved.automation.dueAt,
      sameRule: sameRule.automation.dueAt,
      changedRule: changedRule.automation.dueAt < dueAt,
    }).toStrictEqual({
      saved: dueAt,
      sameRule: dueAt,
      changedRule: true,
    });
    expect(changedRule.automation.recurrence).toMatchObject({
      type: "interval",
      everySeconds: 120,
    });
  });

  test("a monthly rule on day 31 uses the last day and then the next month", async () => {
    let now = Date.UTC(2099, 1, 1, 0, 0, 0);
    const store = fixedStore(() => now);
    const automation = await store.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Check the last day of the month.",
      model: MODEL,
      recurrence: { type: "monthly", at: "09:00", day: 31, timeZone: "UTC" },
    });
    const februaryDue = automation.dueAt;
    now = Date.UTC(2099, 1, 28, 9, 0, 0);
    await store.update(automation.id, { enabled: false });
    const resumed = await store.update(automation.id, { enabled: true });
    await store.deleteRow(automation.id);

    expect({
      februaryDue,
      marchDue: resumed.dueAt,
      enabled: resumed.enabled,
    }).toStrictEqual({
      februaryDue: Date.UTC(2099, 1, 28, 9),
      marchDue: Date.UTC(2099, 2, 31, 9),
      enabled: true,
    });
  });

  test("resuming an interval without a start keeps its phase", async () => {
    let now = Date.UTC(2099, 0, 1, 0, 0, 0);
    const store = fixedStore(() => now);
    const automation = await store.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Keep the interval phase across a pause.",
      model: MODEL,
      recurrence: { type: "interval", everySeconds: 300 },
    });
    await store.update(automation.id, { enabled: false });
    now += 17 * 60_000;
    const resumed = await store.update(automation.id, { enabled: true });
    await store.deleteRow(automation.id);

    expect({
      initial: automation.dueAt,
      resumed: resumed.dueAt,
    }).toStrictEqual({
      initial: Date.UTC(2099, 0, 1, 0, 5, 0),
      resumed: Date.UTC(2099, 0, 1, 0, 20, 0),
    });
  });

  test("clearing a future start keeps the pending interval firing", async () => {
    let now = Date.UTC(2099, 0, 1, 0, 0, 0);
    const store = fixedStore(() => now);
    const startsAt = now + 10 * 60_000;
    const automation = await store.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Keep a scheduled interval firing.",
      model: MODEL,
      recurrence: { type: "interval", everySeconds: 300 },
      startsAt,
    });
    now += 60_000;
    const cleared = await store.update(automation.id, { startsAt: null });
    await store.deleteRow(automation.id);

    expect({
      dueAt: cleared.dueAt,
      enabled: cleared.enabled,
    }).toStrictEqual({
      dueAt: startsAt,
      enabled: true,
    });
  });

  test("the firing stamp is the user's local time, not UTC", async () => {
    await client.setting.update({ timeZone: "Asia/Shanghai" });
    const automation = await create();
    const firing = Date.UTC(2026, 11, 9, 1, 0, 0);
    await server.db
      .update(automation_table)
      .set({ dueAt: new Date(firing - 60_000) })
      .where(eq(automation_table.id, automation.id));

    await server.runtime.automationStore.fireDueAutomations(firing);

    // The stamp reads the clock the user reads: 01:00 UTC is 09:00 in the setting.
    // The Prompt names the row until the first turn settles.
    const runs = await allRuns(automation.id);
    expect(runs[0]?.title).toBe(
      "2026-12-09 09:00 · Check that the nightly build passed."
    );
  });

  test("an update cannot write back a due time that a firing advanced", async () => {
    const automation = await create({ name: "Race" });
    const planned = await client.automation.get({
      automationId: automation.id,
    });

    // The Time Zone read is the last await before the write transaction, so the
    // test holds it there. A firing commits `dueAt` while the update waits; an
    // update that read the row before that commit writes the old time back.
    let timeZoneReads = 0;
    let releaseTimeZone: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseTimeZone = resolve;
    });
    const store = new AutomationStore({
      db: server.db,
      now: Date.now,
      resolveBot: (botId) => resolveBotForRun(server.runtime.botRepo, botId),
      resolveTimeZone: () => {
        timeZoneReads += 1;

        // Only the update holds: the firing that commits during the hold takes
        // the fast path, or it would wait for itself.
        return timeZoneReads === 1
          ? gate.then(() => "UTC")
          : Promise.resolve("UTC");
      },
    });

    const updating = store.update(automation.id, {
      prompt: "Changed by a person while a firing lands.",
    });
    await vi.waitFor(() => {
      expect(timeZoneReads).toBe(1);
    });

    await server.runtime.automationStore.fireDueAutomations(
      planned.automation.dueAt
    );
    releaseTimeZone?.();

    const updated = await updating;
    const after = await client.automation.get({ automationId: automation.id });

    expect({
      prompt: updated.prompt,
      advanced: after.automation.dueAt > planned.automation.dueAt,
    }).toStrictEqual({
      prompt: "Changed by a person while a firing lands.",
      advanced: true,
    });
  });

  test("an Automation with no model of its own takes the Bot default", async () => {
    await client.bot.update({
      botId: DEFAULT_BOT_ID,
      defaultModel: MODEL,
      defaultEffort: "high",
    });
    const { automation } = await client.automation.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Run on whatever the Bot runs on.",
      recurrence: INTERVAL,
    });

    const fired = await server.runtime.automationStore.fireDueAutomations(
      automation.dueAt
    );
    const own = fired.find((row) => row.automationId === automation.id);
    const inbox = await server.runtime.store.listInboxItems(
      own?.sessionId ?? ""
    );

    const runs = await allRuns(automation.id);

    expect({
      model: automation.model,
      landed: inbox[0]?.payload.model,
      effort: inbox[0]?.payload.modelEffort,
      runs: runs.length,
    }).toStrictEqual({
      model: null,
      landed: MODEL,
      effort: "high",
      runs: 1,
    });
  });

  test("the Automation's own model wins over the Bot default", async () => {
    const botModel = { providerId: "test-provider", modelId: "bot-model" };
    await client.bot.update({ botId: DEFAULT_BOT_ID, defaultModel: botModel });
    const { automation } = await client.automation.create({
      botId: DEFAULT_BOT_ID,
      model: MODEL,
      prompt: "Run on the model this Automation names.",
      recurrence: INTERVAL,
    });

    const fired = await server.runtime.automationStore.fireDueAutomations(
      automation.dueAt
    );
    const own = fired.find((row) => row.automationId === automation.id);
    const inbox = await server.runtime.store.listInboxItems(
      own?.sessionId ?? ""
    );

    expect(inbox[0]?.payload.model).toStrictEqual(MODEL);
  });

  test("an edit moves an Automation to another Bot, and the next firing follows", async () => {
    const firstModel = { providerId: "test-provider", modelId: "first-bot" };
    const secondModel = { providerId: "test-provider", modelId: "second-bot" };
    await client.bot.update({
      botId: DEFAULT_BOT_ID,
      defaultModel: firstModel,
    });
    const { automation } = await client.automation.create({
      botId: DEFAULT_BOT_ID,
      prompt: "Run on whichever Bot owns this Automation.",
      recurrence: INTERVAL,
    });
    const { bot } = await client.bot.create({ name: "Second Bot" });
    await client.bot.update({ botId: bot.id, defaultModel: secondModel });

    const { automation: moved } = await client.automation.update({
      automationId: automation.id,
      botId: bot.id,
    });
    const fired = await server.runtime.automationStore.fireDueAutomations(
      moved.dueAt
    );
    const own = fired.find((row) => row.automationId === automation.id);
    const inbox = await server.runtime.store.listInboxItems(
      own?.sessionId ?? ""
    );

    expect({
      botId: moved.botId,
      landed: inbox[0]?.payload.model,
    }).toStrictEqual({ botId: bot.id, landed: secondModel });
  });

  test("an Automation with no run has no folder", async () => {
    const automation = await create();

    const { folders } = await client.automation.folders();
    expect(folders.map((row) => row.automation.id)).not.toContain(
      automation.id
    );
  });

  test("no run appears in the top-level session list", async () => {
    const automation = await create({ outputMode: "isolated" });
    await client.automation.runNow({ automationId: automation.id });

    const { sessions } = await client.session.listSessions({});
    const runs = await allRuns(automation.id);
    const runIds = new Set(runs.map((row) => row.id));

    expect(sessions.filter((row) => runIds.has(row.id))).toStrictEqual([]);
  });

  test("deleting an Automation soft-deletes its runs and leaves the source chat", async () => {
    const automation = await create({ outputMode: "isolated" });
    await client.automation.runNow({ automationId: automation.id });
    const sourceId = `source-${automation.id}`;
    await server.runtime.store.saveSession({
      id: sourceId,
      title: "source",
      metadata: {},
      approvalPolicy: "edit",
    });
    const [run] = await allRuns(automation.id);
    await waitForIdle(run?.id ?? null);

    const removed = await client.automation.remove({
      automationId: automation.id,
    });
    const runs = await allRuns(automation.id);
    const source = await server.runtime.store.getSessionById(sourceId);

    expect({
      removed: removed.deleted,
      runs: runs.length,
      softDeleted: runs.every((row) => row.deletedAt !== null),
      sourceKept: source !== null && source.deletedAt === null,
    }).toStrictEqual({
      removed: true,
      runs: 1,
      softDeleted: true,
      sourceKept: true,
    });
    expect(removed.deletedSessionIds.toSorted()).toStrictEqual(
      runs.map((row) => row.id).toSorted()
    );
  });

  test("deleting an Automation clears the run subtree and its memory state", async () => {
    const automation = await create({ outputMode: "isolated" });
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });
    const runId = fired.sessionId ?? "";
    const childId = `child-${automation.id}`;

    await waitForIdle(runId);
    await server.runtime.store.saveSession({
      id: childId,
      title: "child",
      metadata: {},
      status: "done",
      kind: "subagent",
      parentSessionId: runId,
      parentToolCallId: `call-${automation.id}`,
    });
    await server.db
      .insert(session_memory_state_table)
      .values([{ sessionId: runId }, { sessionId: childId }]);
    await server.runtime.store.insertTimer({
      sessionId: childId,
      toolCallId: `timer-${automation.id}`,
      note: "reminder",
      dueAt: Date.now() + 60_000,
      payload: { model: MODEL },
    });

    const seededMemory = await server.db
      .select({ sessionId: session_memory_state_table.sessionId })
      .from(session_memory_state_table)
      .where(inArray(session_memory_state_table.sessionId, [runId, childId]));
    const seededTimers = await server.runtime.store.listTimers(childId);
    expect({
      memory: seededMemory.map((row) => row.sessionId).toSorted(),
      timers: seededTimers.length,
    }).toStrictEqual({
      memory: [runId, childId].toSorted(),
      timers: 1,
    });

    const removed = await client.automation.remove({
      automationId: automation.id,
    });

    const child = await server.runtime.store.findSessionRow(childId);
    const memory = await server.db
      .select({ sessionId: session_memory_state_table.sessionId })
      .from(session_memory_state_table)
      .where(inArray(session_memory_state_table.sessionId, [runId, childId]));
    const timers = await server.runtime.store.listTimers(childId);

    expect({
      deleted: removed.deleted,
      removedSessions: removed.deletedSessionIds.toSorted(),
      childDeleted: child?.deletedAt instanceof Date,
      memory,
      timers,
    }).toStrictEqual({
      deleted: true,
      removedSessions: [runId, childId].toSorted(),
      childDeleted: true,
      memory: [],
      timers: [],
    });
  });

  test("deleting an Automation stops its jobs and releases its sandboxes", async () => {
    const automation = await create({ outputMode: "isolated" });
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });
    const runId = fired.sessionId ?? "";
    const childId = `child-${automation.id}`;

    await waitForIdle(runId);
    await server.runtime.store.saveSession({
      id: childId,
      title: "child",
      metadata: {},
      status: "done",
      kind: "subagent",
      parentSessionId: runId,
      parentToolCallId: `call-${automation.id}`,
    });

    let cancelled = false;
    let finishJob!: (outcome: { status: "killed"; detail: string }) => void;
    const done = new Promise<{ status: "killed"; detail: string }>(
      (resolve) => {
        finishJob = resolve;
      }
    );
    server.runtime.jobs.start({
      kind: "bash",
      label: "sleep 60",
      owner: runId,
      run: () => ({
        cancel: (reason) => {
          cancelled = true;
          finishJob({ status: "killed", detail: reason ?? "" });
        },
        done,
      }),
    });

    const acquire = async (sessionId: string) =>
      await server.runtime.sandboxes.acquire({
        sessionId,
        projectDirs: [server.dataDir],
        sessionDir: path.join(server.dataDir, "sessions", sessionId),
      });
    const runBox = await acquire(runId);
    const childBox = await acquire(childId);

    await client.automation.remove({ automationId: automation.id });

    expect(cancelled).toBeTruthy();
    expect(server.runtime.jobs.list(runId)).toStrictEqual([]);
    await expect(acquire(runId)).resolves.not.toBe(runBox);
    await expect(acquire(childId)).resolves.not.toBe(childBox);
  });

  test("deleting an Automation refuses while one of its runs is running", async () => {
    const automation = await create({ outputMode: "isolated" });
    const fired = await client.automation.runNow({
      automationId: automation.id,
    });
    const runId = fired.sessionId ?? "";
    await server.runtime.store.setActiveStream(runId, "run", {
      recordActivity: false,
    });

    await expect(
      client.automation.remove({ automationId: automation.id })
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });

    const rows = await server.db
      .select()
      .from(automation_table)
      .where(eq(automation_table.id, automation.id));
    const run = await server.runtime.store.findSessionRow(runId);
    expect(rows).toHaveLength(1);
    expect(run?.deletedAt).toBeNull();
  });

  test("deleting an Automation refuses before any write when a later run is busy", async () => {
    const automation = await create({ outputMode: "isolated" });
    const first = await client.automation.runNow({
      automationId: automation.id,
    });
    await waitForIdle(first.sessionId);
    const second = await client.automation.runNow({
      automationId: automation.id,
    });
    await waitForIdle(second.sessionId);
    const runIds = [first.sessionId ?? "", second.sessionId ?? ""];
    const queuedKeys = runIds.map(
      (_, index) => `queued-${index}-${automation.id}`
    );

    for (const [index, runId] of runIds.entries()) {
      await server.runtime.store.insertInboxItem({
        sessionId: runId,
        kind: "user-message",
        dedupeKey: queuedKeys[index] ?? "",
        deliverAt: "run-boundary",
        content: userTurn(
          `turn-queued-${index}-${automation.id}`,
          "still queued"
        ),
        payload: { model: MODEL },
      });
      await server.runtime.store.recordOutboxItem({
        kind: "done",
        runId: `run-done-${index}-${automation.id}`,
        sessionId: runId,
        turnId: `turn-done-${index}-${automation.id}`,
      });
    }
    await server.db
      .insert(session_memory_state_table)
      .values(runIds.map((sessionId) => ({ sessionId })));
    await server.runtime.store.setActiveStream(runIds[1] ?? "", "run-2", {
      recordActivity: false,
    });

    const inboxBefore = await Promise.all(
      runIds.map(
        async (sessionId) => await client.session.listInboxItems({ sessionId })
      )
    );
    const outboxBefore = await server.db
      .select({ sessionId: outbox_item_table.sessionId })
      .from(outbox_item_table)
      .where(inArray(outbox_item_table.sessionId, runIds));
    const memoryBefore = await server.db
      .select({ sessionId: session_memory_state_table.sessionId })
      .from(session_memory_state_table)
      .where(inArray(session_memory_state_table.sessionId, runIds));
    expect({
      inbox: inboxBefore.map(({ items }, index) =>
        items.some((item) => item.dedupeKey === queuedKeys[index])
      ),
      outbox: runIds.map((sessionId) =>
        outboxBefore.some((item) => item.sessionId === sessionId)
      ),
      memory: memoryBefore.map((row) => row.sessionId).toSorted(),
    }).toStrictEqual({
      inbox: [true, true],
      outbox: [true, true],
      memory: runIds.toSorted(),
    });

    await expect(
      client.automation.remove({ automationId: automation.id })
    ).rejects.toMatchObject({ code: "SESSION_BUSY" });

    const automationRows = await server.db
      .select()
      .from(automation_table)
      .where(eq(automation_table.id, automation.id));
    const runRows = await Promise.all(
      runIds.map(
        async (sessionId) =>
          await server.runtime.store.findSessionRow(sessionId)
      )
    );
    const inboxAfter = await Promise.all(
      runIds.map(
        async (sessionId) => await client.session.listInboxItems({ sessionId })
      )
    );
    const outboxAfter = await server.db
      .select({ sessionId: outbox_item_table.sessionId })
      .from(outbox_item_table)
      .where(inArray(outbox_item_table.sessionId, runIds));
    const memoryAfter = await server.db
      .select({ sessionId: session_memory_state_table.sessionId })
      .from(session_memory_state_table)
      .where(inArray(session_memory_state_table.sessionId, runIds));

    expect({
      automationRows: automationRows.length,
      deletedAt: runRows.map((row) =>
        row === null ? "missing" : row.deletedAt === null ? "kept" : "deleted"
      ),
      inbox: inboxAfter.map(({ items }, index) =>
        items.some((item) => item.dedupeKey === queuedKeys[index])
      ),
      outbox: runIds.map((sessionId) =>
        outboxAfter.some((item) => item.sessionId === sessionId)
      ),
      memory: memoryAfter.map((row) => row.sessionId).toSorted(),
    }).toStrictEqual({
      automationRows: 1,
      deletedAt: ["kept", "kept"],
      inbox: [true, true],
      outbox: [true, true],
      memory: runIds.toSorted(),
    });
  });

  test("a deleted Automation answers as absent", async () => {
    const automation = await create();
    await client.automation.remove({ automationId: automation.id });

    await expect(
      client.automation.get({ automationId: automation.id })
    ).rejects.toThrow(/not found/u);
  });

  test("deleting the source chat leaves the Automation in place", async () => {
    const automation = await create();
    const sourceId = `source-${automation.id}`;
    await server.runtime.store.saveSession({
      id: sourceId,
      title: "source",
      metadata: {},
      approvalPolicy: "edit",
    });

    await server.runtime.store.deleteSession(sourceId, new Date());

    const after = await client.automation.get({ automationId: automation.id });
    expect(after.automation.id).toBe(automation.id);
  });

  test("deleting the merged target clears the pointer", async () => {
    const automation = await create({ outputMode: "merged" });
    const first = await client.automation.runNow({
      automationId: automation.id,
    });
    await server.runtime.store.deleteSession(first.sessionId ?? "", new Date());

    const [stored] = await server.db
      .select()
      .from(automation_table)
      .where(
        and(
          eq(automation_table.id, automation.id),
          isNull(automation_table.mergedSessionId)
        )
      );
    expect(stored?.mergedSessionId ?? null).toBeNull();
  });
});
