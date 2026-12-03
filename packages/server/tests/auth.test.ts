import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { AUTH_SECRET_FILE, createAuthService } from "../src/auth";
import {
  authHeaders,
  createTestServer,
  TEST_API_TOKEN,
  testApp,
} from "./helpers";

/** One protected route, so the answer is about the credential and nothing else. */
const probe = (
  app: { request: typeof testApp.request },
  headers: Record<string, string>
) =>
  app.request("/api/rpc/lang", {
    body: "{}",
    headers: { "content-type": "application/json", ...headers },
    method: "POST",
  });

/** Status of one authenticated call on an arbitrary test server. */
const fetchProbe = async (
  server: { readonly app: typeof testApp },
  headers: Record<string, string>
): Promise<number> => {
  const response = await probe(server.app, headers);

  return response.status;
};

const protectedProbe = (headers?: Record<string, string>) =>
  testApp.request("/api/rpc/lang", {
    body: "{}",
    headers: { "content-type": "application/json", ...headers },
    method: "POST",
  });

describe("access token auth", () => {
  test("rejects a request without a token", async () => {
    const response = await protectedProbe();

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
    await expect(response.json()).resolves.toStrictEqual({
      error: "unauthorized",
    });
  });

  test("rejects a token that was never minted", async () => {
    const response = await protectedProbe({
      authorization: `Bearer ${TEST_API_TOKEN}-wrong`,
    });

    expect(response.status).toBe(401);
  });

  test("accepts a minted token", async () => {
    const response = await protectedProbe(authHeaders);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      json: { message: expect.any(String) },
    });
  });

  test("answers a health probe without a credential", async () => {
    // The desktop shell probes an origin before it attaches, and it has no token
    // for a server it did not start.
    const response = await testApp.request("/health");

    expect(response.status).toBe(200);
  });

  test("protects RPC routes too", async () => {
    const response = await testApp.request("/api/rpc/lang", {
      body: "{}",
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(401);
  });
});

describe("Access Tokens", () => {
  test("names the device the request came from", async () => {
    const server = await createTestServer("aify-auth-whoami-");

    try {
      const whoami = await server.client.auth.whoami();

      const listed = await server.client.auth.listTokens();

      expect(listed.currentTokenId).toBe(whoami.tokenId);
      expect(listed.tokens).toHaveLength(1);
      expect(listed.tokens[0]?.name).toBe("test-server");
    } finally {
      await server.close();
    }
  });

  test("revoking one device leaves the other device working", async () => {
    const server = await createTestServer("aify-auth-revoke-");

    try {
      const laptop = await server.client.auth.mintToken({ name: "laptop" });
      const phone = await server.client.auth.mintToken({ name: "phone" });

      const laptopHeaders = { authorization: `Bearer ${laptop.token}` };
      const phoneHeaders = { authorization: `Bearer ${phone.token}` };

      const beforeRevoke = await server.client.auth.whoami();
      expect(beforeRevoke.tokenId).toBeTruthy();

      await server.client.auth.revokeToken({ id: laptop.id });

      const afterRevoke = await fetchProbe(server, laptopHeaders);
      expect(afterRevoke).toBe(401);

      const stillWorks = await fetchProbe(server, phoneHeaders);
      expect(stillWorks).toBe(200);
    } finally {
      await server.close();
    }
  });

  test("never returns the clear token from the list", async () => {
    const server = await createTestServer("aify-auth-list-");

    try {
      const minted = await server.client.auth.mintToken({ name: "phone" });
      const listed = await server.client.auth.listTokens();
      const values = listed.tokens.map((token) => JSON.stringify(token));

      expect(values.some((value) => value.includes(minted.token))).toBeFalsy();
      expect(listed.tokens.map((token) => token.name)).toContain("phone");
    } finally {
      await server.close();
    }
  });
});

describe("signing secret", () => {
  test("creates the secret file once and reuses it", async () => {
    const server = await createTestServer("aify-auth-secret-reuse-");

    try {
      const first = createAuthService({
        dataDir: server.dataDir,
        db: server.db,
        env: {},
      });
      await first.ready();

      // A second service on the same directory must accept the token the first
      // one minted: the secret is the same one.
      const second = createAuthService({
        dataDir: server.dataDir,
        db: server.db,
        env: {},
      });

      const identity = await second.resolve(
        new Headers({ authorization: `Bearer ${server.token}` })
      );

      expect(identity?.userId).toBe("operator");
    } finally {
      await server.close();
    }
  });

  test("an environment secret is used instead of the file", async () => {
    const server = await createTestServer("aify-auth-secret-env-");

    try {
      const fresh = mkdtempSync(path.join(tmpdir(), "aify-auth-env-"));

      try {
        const fromEnv = createAuthService({
          dataDir: fresh,
          db: server.db,
          env: { AIFY_AUTH_SECRET: "e".repeat(40) },
        });

        await fromEnv.ready();

        // The file is only written when the environment says nothing.
        expect(existsSync(path.join(fresh, AUTH_SECRET_FILE))).toBeFalsy();

        // The token still resolves: the stored hash never sees the secret.
        await expect(
          fromEnv.resolve(
            new Headers({ authorization: `Bearer ${server.token}` })
          )
        ).resolves.toMatchObject({ userId: "operator" });
      } finally {
        rmSync(fresh, { force: true, recursive: true });
      }
    } finally {
      await server.close();
    }
  });
});
