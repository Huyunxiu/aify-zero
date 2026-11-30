/**
 * Approval Policy: the real app, the real database, and the real storage.
 *
 * The assertions check visible behavior: the router response and the value in the session
 * row. The pure functions and the composition root cases in `packages/agent/tests` cover assembly; this proves the write.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;

/** Write the row directly. This is test setup, not asserted behavior. */
async function seedSession(id: string, title: string): Promise<void> {
  await server.runtime.store.saveSession({ id, title, metadata: {} });
}

/** Read the Approval Policy from the row. The assertion reads this column only. */
async function storedPolicy(sessionId: string): Promise<string | undefined> {
  const { session } = await server.client.session.getSession({ sessionId });
  return session?.approvalPolicy;
}

describe("approval policy", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-approval-policy-");
    vi.stubEnv("HOME", server.dir);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server.close();
  });

  test("stores the chosen tier on the session row", async () => {
    await seedSession("policy-1", "first");

    const result = await server.client.session.setApprovalPolicy({
      sessionId: "policy-1",
      approvalPolicy: "readonly",
    });

    expect(result).toStrictEqual({
      sessionId: "policy-1",
      approvalPolicy: "readonly",
    });
    await expect(storedPolicy("policy-1")).resolves.toBe("readonly");
  });

  test("starts at the edit tier without anyone choosing", async () => {
    await seedSession("policy-2", "second");

    await expect(storedPolicy("policy-2")).resolves.toBe("edit");
  });

  test("refuses a deleted session", async () => {
    await seedSession("policy-3", "third");
    await server.client.session.deleteSession({ sessionId: "policy-3" });

    await expect(
      server.client.session.setApprovalPolicy({
        sessionId: "policy-3",
        approvalPolicy: "edit",
      })
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  });
});
