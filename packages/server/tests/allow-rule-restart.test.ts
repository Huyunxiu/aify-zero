/**
 * A Session Allow Rule survives a server restart.
 *
 * The rule lives in the session row, so a second server that opens the same
 * database must read it back. Each test writes one rule through the API, closes
 * the server, and reads the rule from a new server on the same directory.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { buildPromptTurn } from "@workspace/agent";
import type { AllowRule } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

vi.setConfig({ hookTimeout: 30_000, testTimeout: 30_000 });

const MAIN_MODEL = { providerId: "test-provider", modelId: "test-model" };
const HOST_RULE: AllowRule = {
  kind: "host",
  tool: "web-fetch",
  host: "example.com",
};

let provider: FakeProvider;
let dir: string;

/** Point the server at the one fake provider, so a session can start. */
async function configureProvider(server: TestServer): Promise<void> {
  await server.client.setting.update({
    approvalJudgeModel: null,
    providers: [
      {
        id: MAIN_MODEL.providerId,
        name: "Test",
        protocol: "chat-completions",
        baseURL: provider.baseURL,
        apiKey: "test",
        active: true,
        models: [{ id: MAIN_MODEL.modelId, name: "Main", active: true }],
      },
    ],
  });
}

/** Create one main session and wait until its first turn ends. */
async function startSession(
  server: TestServer,
  sessionId: string
): Promise<void> {
  await server.client.session.createSession({
    sessionId,
    model: MAIN_MODEL,
    approvalPolicy: "edit",
    turns: [buildPromptTurn("Hello.")],
  });
  await vi.waitFor(
    async () => {
      const { session } = await server.client.session.getSession({ sessionId });
      if (session?.status !== "done") {
        throw new Error(`expected status done, got ${session?.status}`);
      }
    },
    { interval: 25, timeout: 15_000 }
  );
}

describe("Session Allow Rules across a restart", () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aify-allow-rule-restart-"));
    vi.stubEnv("HOME", dir);
    provider = await startFakeProvider({
      scenario: {
        name: "allow-rule-restart",
        rules: [
          ...Array.from({ length: 6 }, () => ({
            when: { stream: false },
            answer: "Title",
          })),
          ...Array.from({ length: 6 }, () => ({
            when: { stream: true },
            answer: "Done.",
          })),
        ],
      },
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await provider.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("a rule written before the restart is read back after it", async () => {
    const before = await createTestServer("aify-restart-a-", { dir });
    try {
      await configureProvider(before);
      await startSession(before, "restart-rule-1");
      await before.client.session.setAllowRules({
        sessionId: "restart-rule-1",
        allowRules: [HOST_RULE],
      });

      const written = await before.client.session.getSession({
        sessionId: "restart-rule-1",
      });
      expect(written.session?.allowRules).toStrictEqual([HOST_RULE]);
    } finally {
      await before.close();
    }

    const after = await createTestServer("aify-restart-b-", { dir });
    try {
      const reloaded = await after.client.session.getSession({
        sessionId: "restart-rule-1",
      });
      expect(reloaded.session?.allowRules).toStrictEqual([HOST_RULE]);
    } finally {
      await after.close();
    }
  });

  test("a rule removed before the restart stays removed", async () => {
    const before = await createTestServer("aify-restart-c-", { dir });
    try {
      await configureProvider(before);
      await startSession(before, "restart-rule-2");
      await before.client.session.setAllowRules({
        sessionId: "restart-rule-2",
        allowRules: [HOST_RULE],
      });
      await before.client.session.setAllowRules({
        sessionId: "restart-rule-2",
        allowRules: [],
      });
    } finally {
      await before.close();
    }

    const after = await createTestServer("aify-restart-d-", { dir });
    try {
      const reloaded = await after.client.session.getSession({
        sessionId: "restart-rule-2",
      });
      expect(reloaded.session?.allowRules).toStrictEqual([]);
    } finally {
      await after.close();
    }
  });
});
