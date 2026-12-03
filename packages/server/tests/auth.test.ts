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
import { SIGN_IN_TICKET_PARAM } from "@workspace/shared/constants";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  ACCESS_TOKEN_NAME_MAX_LENGTH,
  AUTH_SECRET_FILE,
  createAuthService,
} from "../src/auth";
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
    // Both surfaces carry them: `/api/rpc` is what the app calls, and
    // `/api/openapi` is the REST contract anything else calls.
    //
    // Each row asks twice. A refusal alone would also be the answer to an address
    // that does not exist, so the owner asks too: a route that answers 404 to its
    // own token was never there.
    const calls: readonly (readonly [string, string, unknown])[] = [
      ["GET", "/api/rpc/auth/listTokens", undefined],
      ["POST", "/api/rpc/auth/mintTicket", { json: { name: "phone" } }],
      ["POST", "/api/rpc/auth/revokeToken", { json: { id: "no-such-token" } }],
      ["GET", "/api/openapi/auth/tokens", undefined],
      ["POST", "/api/openapi/auth/tickets", { name: "phone" }],
      ["POST", "/api/openapi/auth/tokens/revoke", { id: "no-such-token" }],
    ];

    for (const [method, route, body] of calls) {
      const anonymous = {
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { "content-type": "application/json" },
        method,
      };

      const stranger = await server.app.request(route, anonymous);
      const owner = await server.app.request(route, {
        ...anonymous,
        headers: { ...anonymous.headers, ...server.authHeaders },
      });

      expect(stranger.status, `${method} ${route} refused a stranger`).toBe(
        401
      );
      expect(owner.status, `${method} ${route} reached its handler`).not.toBe(
        404
      );
    }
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
      const laptop = await own.runtime.auth.mintAccessToken("laptop");
      const phone = await own.runtime.auth.mintAccessToken("phone");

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
      const minted = await own.runtime.auth.mintAccessToken("phone");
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

  test("mints one over the RPC surface the settings screen uses", async () => {
    const own = await createTestServer("aify-ticket-rpc-");

    try {
      const minted = await own.client.auth.mintTicket({ name: "phone" });

      expect(minted.ticket).not.toBe("");

      await expect(redeem(own, minted.ticket)).resolves.toHaveProperty(
        "status",
        200
      );
    } finally {
      await own.close();
    }
  });

  test("mints one over the REST surface, and that one signs a device in", async () => {
    const own = await createTestServer("aify-ticket-rest-");

    try {
      const response = await own.app.request("/api/openapi/auth/tickets", {
        body: JSON.stringify({ name: "phone" }),
        headers: { ...own.authHeaders, "content-type": "application/json" },
        method: "POST",
      });

      expect(response.status).toBe(200);

      const minted = (await response.json()) as { ticket: string };

      await expect(redeem(own, minted.ticket)).resolves.toHaveProperty(
        "status",
        200
      );
    } finally {
      await own.close();
    }
  });

  test("answers with a link another device can open", async () => {
    const own = await createTestServer("aify-ticket-link-", {
      env: { AIFY_WEB_ORIGIN: "https://aify.example.com" },
    });

    try {
      const minted = await own.client.auth.mintTicket({ name: "phone" });
      const url = new URL(minted.url);

      expect(url.origin).toBe("https://aify.example.com");
      expect(url.searchParams.get(SIGN_IN_TICKET_PARAM)).toBe(minted.ticket);
    } finally {
      await own.close();
    }
  });

  test("takes a host name longer than the key plugin allows by default", async () => {
    const own = await createTestServer("aify-ticket-host-name-");

    try {
      // A server names its ticket after `os.hostname()`, and the key plugin caps
      // a name at 32 characters unless the cap is raised here.
      const hostName = "workstation-with-a-long-host-name";

      expect(hostName.length).toBeGreaterThan(32);

      const ticket = await own.runtime.auth.mintSignInTicket(hostName);

      await expect(redeem(own, ticket.token)).resolves.toHaveProperty(
        "status",
        200
      );
    } finally {
      await own.close();
    }
  });

  test("takes a name as long as the settings screen allows, and no longer", async () => {
    const own = await createTestServer("aify-ticket-name-length-");

    try {
      const longest = "n".repeat(ACCESS_TOKEN_NAME_MAX_LENGTH);

      await expect(
        own.client.auth.mintTicket({ name: longest })
      ).resolves.toHaveProperty("ticket", expect.any(String));

      await expect(
        own.client.auth.mintTicket({
          name: "n".repeat(ACCESS_TOKEN_NAME_MAX_LENGTH + 1),
        })
      ).rejects.toThrow(/Input validation failed/u);
    } finally {
      await own.close();
    }
  });

  test("lives ten minutes, while an Access Token never expires", async () => {
    const own = await createTestServer("aify-ticket-ttl-");

    try {
      const ticket = await own.runtime.auth.mintSignInTicket("phone");
      const device = await own.runtime.auth.mintAccessToken("phone");

      const ticketRows = await own.db
        .select()
        .from(auth_api_key_table)
        .where(eq(auth_api_key_table.id, ticket.id));
      const deviceRows = await own.db
        .select()
        .from(auth_api_key_table)
        .where(eq(auth_api_key_table.id, device.id));
      const [ticketRow] = ticketRows;
      const [deviceRow] = deviceRows;

      expect(ticketRow?.expiresAt).toBeInstanceOf(Date);
      expect(deviceRow?.expiresAt).toBeNull();

      const lifetimeMs =
        (ticketRow?.expiresAt?.getTime() ?? 0) -
        (ticketRow?.createdAt?.getTime() ?? 0);

      // Ten minutes, written out. Reading the constant under test would assert it
      // against itself and pass for any value.
      const tenMinutesMs = 10 * 60 * 1000;

      // Both stamps come from the same mint, so a second of slack covers the
      // clock without hiding a lifetime that is wrong by a factor of ten.
      expect(lifetimeMs).toBeGreaterThan(tenMinutesMs - 1000);
      expect(lifetimeMs).toBeLessThan(tenMinutesMs + 1000);
    } finally {
      await own.close();
    }
  });
});
