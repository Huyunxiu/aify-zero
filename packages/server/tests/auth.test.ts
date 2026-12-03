import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { auth_api_key_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { AUTH_SECRET_FILE, createAuthService } from "../src/auth";
import type { HonoEnv } from "../src/hono-env";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

/** One protected route, so the answer is about the credential and nothing else. */
const probe = (app: Hono<HonoEnv>, headers: Record<string, string> = {}) =>
  app.request("/api/rpc/lang", {
    body: "{}",
    headers: { "content-type": "application/json", ...headers },
    method: "POST",
  });

/** Status of one authenticated call on an arbitrary test server. */
const statusOf = async (
  server: TestServer,
  headers: Record<string, string> = {}
): Promise<number> => {
  const response = await probe(server.app, headers);

  return response.status;
};

const secretPathOf = (dataDir: string): string =>
  path.join(dataDir, AUTH_SECRET_FILE);

/** One server for the cases that only need a working credential. */
let server: TestServer;

describe("Access Token auth", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-auth-");
  });

  afterAll(async () => {
    await server.close();
  });
  test("rejects a request without a token", async () => {
    const response = await probe(server.app);

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    await expect(response.json()).resolves.toStrictEqual({
      error: "unauthorized",
    });
  });

  test("rejects a token that was never minted", async () => {
    const response = await probe(server.app, {
      authorization: `Bearer ${server.token}-wrong`,
    });

    expect(response.status).toBe(401);
  });

  test("accepts a minted token", async () => {
    const response = await probe(server.app, server.authHeaders);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      json: { message: expect.any(String) },
    });
  });

  test("answers a health probe without a credential", async () => {
    // The desktop shell probes an origin before it attaches, and it has no token
    // for a server it did not start.
    const response = await server.app.request("/health");

    expect(response.status).toBe(200);
  });

  test("protects the token management routes too", async () => {
    // These routes can mint and revoke, so none of them may answer a stranger.
    await expect(
      server.app.request("/api/rpc/auth/tokens", { method: "GET" })
    ).resolves.toHaveProperty("status", 401);
    await expect(
      server.app.request("/api/rpc/auth/tokens", {
        body: JSON.stringify({ name: "stranger" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      })
    ).resolves.toHaveProperty("status", 401);
    await expect(
      server.app.request("/api/rpc/auth/tokens/revoke", {
        body: JSON.stringify({ id: server.tokenId }),
        headers: { "content-type": "application/json" },
        method: "POST",
      })
    ).resolves.toHaveProperty("status", 401);
  });
});

describe("Access Tokens", () => {
  test("names the device the request came from", async () => {
    const own = await createTestServer("aify-auth-whoami-");

    try {
      const whoami = await own.client.auth.whoami();

      const listed = await own.client.auth.listTokens();

      // Both sides must name the row the mint returned. Comparing the two
      // answers to each other would hold even if both named the Operator.
      expect(whoami.tokenId).toBe(own.tokenId);
      expect(listed.currentTokenId).toBe(own.tokenId);
      expect(listed.tokens).toHaveLength(1);
      expect(listed.tokens[0]?.id).toBe(own.tokenId);
      expect(listed.tokens[0]?.name).toBe("test-server");
    } finally {
      await own.close();
    }
  });

  test("revoking one device leaves the other device working", async () => {
    const own = await createTestServer("aify-auth-revoke-");

    try {
      const laptop = await own.client.auth.mintToken({ name: "laptop" });
      const phone = await own.client.auth.mintToken({ name: "phone" });

      const laptopHeaders = { authorization: `Bearer ${laptop.token}` };
      const phoneHeaders = { authorization: `Bearer ${phone.token}` };

      await expect(statusOf(own, laptopHeaders)).resolves.toBe(200);

      await own.client.auth.revokeToken({ id: laptop.id });

      await expect(statusOf(own, laptopHeaders)).resolves.toBe(401);
      await expect(statusOf(own, phoneHeaders)).resolves.toBe(200);
    } finally {
      await own.close();
    }
  });

  test("never returns the clear token from the list", async () => {
    const own = await createTestServer("aify-auth-list-");

    try {
      const minted = await own.client.auth.mintToken({ name: "phone" });
      const listed = await own.client.auth.listTokens();
      const values = listed.tokens.map((token) => JSON.stringify(token));

      expect(values.some((value) => value.includes(minted.token))).toBeFalsy();
      expect(listed.tokens.map((token) => token.name)).toContain("phone");
    } finally {
      await own.close();
    }
  });
});

describe("signing secret", () => {
  test("creates one secret file, readable only by its owner", async () => {
    const own = await createTestServer("aify-auth-secret-file-");

    try {
      const file = secretPathOf(own.dataDir);

      // Minting a token is the first call that needs the secret.
      expect(existsSync(file)).toBeTruthy();

      const written = readFileSync(file, "utf-8").trim();

      expect(written).not.toBe("");
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      await own.close();
    }
  });

  test("keeps the secret it already has", async () => {
    const own = await createTestServer("aify-auth-secret-reuse-");

    try {
      const file = secretPathOf(own.dataDir);

      const before = readFileSync(file, "utf-8");

      // A restart reads the file; it must not replace it, or every token a
      // previous run printed would belong to a secret nobody has.
      const second = createAuthService({
        dataDir: own.dataDir,
        db: own.db,
        env: {},
      });

      await second.ready();

      expect(readFileSync(file, "utf-8")).toBe(before);

      await expect(
        second.resolve(new Headers({ authorization: `Bearer ${own.token}` }))
      ).resolves.toMatchObject({ userId: "operator" });
    } finally {
      await own.close();
    }
  });

  test("an environment secret replaces the file", async () => {
    const own = await createTestServer("aify-auth-secret-env-");

    try {
      const fresh = mkdtempSync(path.join(tmpdir(), "aify-auth-env-"));

      try {
        const fromEnv = createAuthService({
          dataDir: fresh,
          db: own.db,
          env: { AIFY_AUTH_SECRET: "e".repeat(40) },
        });

        await fromEnv.ready();

        // The file is only written when the environment says nothing.
        expect(existsSync(secretPathOf(fresh))).toBeFalsy();

        // The token still resolves: the stored hash never sees the secret.
        await expect(
          fromEnv.resolve(new Headers({ authorization: `Bearer ${own.token}` }))
        ).resolves.toMatchObject({ userId: "operator" });
      } finally {
        rmSync(fresh, { force: true, recursive: true });
      }
    } finally {
      await own.close();
    }
  });
});

/** One exchange attempt, with the ticket in the header a browser would use. */
const redeem = (own: TestServer, ticket: string, name?: string) =>
  own.app.request("/api/auth/redeem", {
    body: JSON.stringify(name === undefined ? {} : { name }),
    headers: {
      authorization: `Bearer ${ticket}`,
      "content-type": "application/json",
    },
    method: "POST",
  });

describe("Sign-in Tickets", () => {
  test("signs one device in and is spent by that exchange", async () => {
    const own = await createTestServer("aify-ticket-");

    try {
      const ticket = await own.runtime.auth.mintSignInTicket("phone");

      const first = await redeem(own, ticket.token, "phone");

      expect(first.status).toBe(200);

      const exchanged = (await first.json()) as { token: string };

      await expect(
        statusOf(own, { authorization: `Bearer ${exchanged.token}` })
      ).resolves.toBe(200);

      // The same ticket cannot sign a second device in.
      const second = await redeem(own, ticket.token, "phone");

      expect(second.status).toBe(401);
    } finally {
      await own.close();
    }
  });

  test("refuses a device token at the exchange", async () => {
    const own = await createTestServer("aify-ticket-device-");

    try {
      const response = await redeem(own, own.token);

      expect(response.status).toBe(403);
    } finally {
      await own.close();
    }
  });

  test("refuses a ticket whose ten minutes have passed", async () => {
    const own = await createTestServer("aify-ticket-expired-");

    try {
      const ticket = await own.runtime.auth.mintSignInTicket("phone");

      // Arrange the clock instead of faking it: the row now expired a second ago.
      await own.db
        .update(auth_api_key_table)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(auth_api_key_table.id, ticket.id));

      const response = await redeem(own, ticket.token);

      expect(response.status).toBe(401);
    } finally {
      await own.close();
    }
  });

  test("never appears in the device list", async () => {
    const own = await createTestServer("aify-ticket-list-");

    try {
      await own.runtime.auth.mintSignInTicket("phone");

      const listed = await own.client.auth.listTokens();

      expect(listed.tokens).toHaveLength(1);
      expect(listed.tokens[0]?.name).toBe("test-server");
    } finally {
      await own.close();
    }
  });
});
