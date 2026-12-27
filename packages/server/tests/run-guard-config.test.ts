import { ORPCError } from "@orpc/client";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const MODEL_REF = { providerId: "guard-provider", modelId: "guard-model" };

let server: TestServer;
let client: AppRouterClient;

describe("Run Guard server config cascade and continuation", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-run-guard-", {
      env: { AIFY_SANDBOX_ADAPTER: "host" },
    });
    ({ client } = server);
    await client.setting.update({
      providers: [
        {
          id: MODEL_REF.providerId,
          name: "Guard Provider",
          protocol: "chat-completions",
          baseURL: "https://provider.test/v1",
          apiKey: "test-key",
          active: true,
          models: [
            {
              id: MODEL_REF.modelId,
              name: "Guard Model",
              active: true,
              limit: { context: 128_000 },
            },
          ],
        },
      ],
    });
  });

  afterAll(async () => {
    await server.close();
  });

  test("resolves Global -> Bot -> Automation budgets through the server composition root", async () => {
    const initial = await client.setting.get();
    await client.setting.update({
      runGuard: {
        mainBudgetTokens: 1_000_000,
        automationBudgetTokens: 400_000,
        subagentBudgetTokens: 150_000,
        maxStepsFuse: 500,
      },
    });

    const { bot: createdBot } = await client.bot.create({
      name: "Budget Bot",
      runGuard: {
        mainBudgetTokens: 750_000,
        automationBudgetTokens: 320_000,
        subagentBudgetTokens: 100_000,
      },
    });
    const createdAuto = await client.automation.create({
      botId: createdBot.id,
      model: MODEL_REF,
      prompt: "Check repo health",
      recurrence: { type: "interval", everySeconds: 3600 },
      runGuard: { budgetTokens: 250_000 },
    });

    // Write session rows directly because no public RPC creates an idle automation session row without firing a real model call.
    await server.runtime.store.saveSession({
      id: "main-session",
      title: "",
      metadata: {},
      botId: createdBot.id,
      projectId: null,
      kind: "main",
    });
    await server.runtime.store.saveSession({
      id: "auto-session",
      title: "",
      metadata: {},
      botId: createdBot.id,
      projectId: null,
      kind: "automation",
      automationId: createdAuto.automation.id,
    });

    const mainHost = await server.runtime.resolveSessionHost({
      sessionId: "main-session",
      botId: createdBot.id,
      model: MODEL_REF,
    });
    const autoHost = await server.runtime.resolveSessionHost({
      sessionId: "auto-session",
      botId: createdBot.id,
      model: MODEL_REF,
    });

    // Clearing Automation override falls back to Bot automationBudgetTokens (320k).
    await client.automation.update({
      automationId: createdAuto.automation.id,
      runGuard: null,
    });
    const botFallbackAutoHost = await server.runtime.resolveSessionHost({
      sessionId: "auto-session",
      botId: createdBot.id,
      model: MODEL_REF,
    });

    // Clearing Bot override falls back to Global automationBudgetTokens (400k).
    await client.bot.update({
      botId: createdBot.id,
      runGuard: null,
    });
    const globalFallbackAutoHost = await server.runtime.resolveSessionHost({
      sessionId: "auto-session",
      botId: createdBot.id,
      model: MODEL_REF,
    });

    expect({
      initial: initial.runGuard,
      mainResolved: mainHost.runGuard,
      subagentResolved: mainHost.subagentRunGuard,
      autoResolved: autoHost.runGuard,
      botFallbackResolved: botFallbackAutoHost.runGuard,
      globalFallbackResolved: globalFallbackAutoHost.runGuard,
    }).toStrictEqual({
      initial: {
        mainBudgetTokens: null,
        automationBudgetTokens: 300_000,
        subagentBudgetTokens: 200_000,
        maxStepsFuse: 500,
      },
      mainResolved: { budgetTokens: 750_000, maxStepsFuse: 500 },
      subagentResolved: { budgetTokens: 100_000, maxStepsFuse: 500 },
      autoResolved: { budgetTokens: 250_000, maxStepsFuse: 500 },
      botFallbackResolved: { budgetTokens: 320_000, maxStepsFuse: 500 },
      globalFallbackResolved: { budgetTokens: 400_000, maxStepsFuse: 500 },
    });
  });

  test("continueSession RPC surfaces typed SESSION_NOT_FOUND and SESSION_NOT_RUNNABLE errors", async () => {
    await expect(
      client.session.continueSession({ sessionId: "non-existent-session" })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ORPCError && error.code === "SESSION_NOT_FOUND"
    );

    await server.runtime.store.saveSession({
      id: "subagent-session",
      title: "",
      metadata: {},
      botId: "default",
      projectId: null,
      kind: "subagent",
    });

    await expect(
      client.session.continueSession({
        sessionId: "subagent-session",
        model: MODEL_REF,
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ORPCError && error.code === "SESSION_NOT_RUNNABLE"
    );
  });
});
