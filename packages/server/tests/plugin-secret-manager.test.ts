import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { plugin_managed_secret_table } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { ApiError } from "../src/errors";
import {
  createHostMasterKeyProvider,
  SECRET_MASTER_KEY_ENV,
} from "../src/plugin/secrets/master-key";
import {
  createSecretRedactor,
  MIN_REDACT_SECRET_LENGTH,
  redactSecrets,
} from "../src/plugin/secrets/redactor";
import { createSecretManager } from "../src/plugin/secrets/secret-manager";
import { openTestStore } from "./helpers";
import type { TestStore } from "./helpers";

describe("Seam 1: Managed Secret storage, MasterKeyProvider, and redactor", () => {
  const openStores: TestStore[] = [];

  const openIsolatedStore = async (prefix: string): Promise<TestStore> => {
    const store = await openTestStore(prefix);
    openStores.push(store);
    return store;
  };

  afterEach(() => {
    while (openStores.length > 0) {
      openStores.pop()?.close();
    }
  });

  it("encrypts and decrypts Managed Secrets and returns zero plaintext in masked reads", async () => {
    const testStore = await openIsolatedStore("aify-secret-roundtrip-");
    const secrets = createSecretManager({
      db: testStore.db,
      masterKeyProvider: createHostMasterKeyProvider({
        dataDir: path.join(testStore.dir, "data"),
        env: {},
      }),
      env: {},
    });

    await secrets.setEncryptedSecret({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "apiToken",
      value: "ghp_super_secret_token_123456",
    });

    const status = await secrets.getSecretStatus({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "apiToken",
    });
    expect(status).toStrictEqual({ configured: true, mode: "encrypted" });
    expect(JSON.stringify(status)).not.toContain("ghp_super_secret");

    const resolved = await secrets.resolveSecretValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "apiToken",
    });
    expect(resolved).toBe("ghp_super_secret_token_123456");
  });

  it("uses a fresh random 12-byte IV on every write and stores ciphertext only in SQLite", async () => {
    const testStore = await openIsolatedStore("aify-secret-iv-");
    const secrets = createSecretManager({
      db: testStore.db,
      masterKeyProvider: createHostMasterKeyProvider({
        dataDir: path.join(testStore.dir, "data"),
        env: {},
      }),
      env: {},
    });

    const address = {
      scope: "operator" as const,
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "apiToken",
    };
    const queryRow = async () => {
      const [row] = await testStore.db
        .select()
        .from(plugin_managed_secret_table)
        .where(
          and(
            eq(plugin_managed_secret_table.scope, "operator"),
            eq(plugin_managed_secret_table.canonicalId, "@official/github"),
            eq(plugin_managed_secret_table.key, "apiToken")
          )
        );
      return row;
    };

    await secrets.setEncryptedSecret({
      ...address,
      value: "ghp_super_secret_token_123456",
    });
    const row1 = await queryRow();
    await secrets.setEncryptedSecret({
      ...address,
      value: "ghp_super_secret_token_123456",
    });
    const row2 = await queryRow();

    expect({
      ivLen: row1?.ivBlob?.byteLength,
      tagLen: row1?.authTagBlob?.byteLength,
      containsPlaintext:
        row1?.ciphertextBlob?.toString("utf-8").includes("ghp_super_secret") ??
        true,
      ivChanged:
        Buffer.isBuffer(row1?.ivBlob) &&
        Buffer.isBuffer(row2?.ivBlob) &&
        Buffer.compare(row1.ivBlob, row2.ivBlob) !== 0,
    }).toStrictEqual({
      ivLen: 12,
      tagLen: 16,
      containsPlaintext: false,
      ivChanged: true,
    });
  });

  it("rejects ciphertext replayed across another plugin or scope via GCM AAD binding", async () => {
    const testStore = await openIsolatedStore("aify-secret-aad-");
    const secrets = createSecretManager({
      db: testStore.db,
      masterKeyProvider: createHostMasterKeyProvider({
        dataDir: path.join(testStore.dir, "data"),
        env: {},
      }),
      env: {},
    });

    await secrets.setEncryptedSecret({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/plugin-a",
      key: "token",
      value: "secret-belonging-to-plugin-a",
    });

    // Direct row write: simulates a database-level ciphertext replay attack
    // copying encrypted blobs from plugin-a to plugin-b (no public seam can craft tampered ciphertext).
    const [sourceRow] = await testStore.db
      .select()
      .from(plugin_managed_secret_table)
      .where(eq(plugin_managed_secret_table.canonicalId, "@official/plugin-a"));
    expect(sourceRow?.ciphertextBlob).toBeDefined();

    await testStore.db.insert(plugin_managed_secret_table).values({
      scope: "bot",
      scopeId: "bot-evil",
      canonicalId: "@evil/plugin-b",
      key: "token",
      mode: "encrypted",
      ciphertextBlob: sourceRow!.ciphertextBlob,
      ivBlob: sourceRow!.ivBlob,
      authTagBlob: sourceRow!.authTagBlob,
      envVarName: null,
    });

    await expect(
      secrets.resolveSecretValue({
        scope: "bot",
        scopeId: "bot-evil",
        canonicalId: "@evil/plugin-b",
        key: "token",
      })
    ).rejects.toThrow(/unable to authenticate data/i);
  });

  it("persists a 0600 file master key under dataDir and reuses it across instances", async () => {
    const testStore = await openIsolatedStore("aify-master-key-file-");
    const dataDir = path.join(testStore.dir, "data");

    const fileProvider1 = createHostMasterKeyProvider({ dataDir, env: {} });
    const key1 = await fileProvider1.getMasterKey();
    const keyFile = path.join(dataDir, "secret-master.key");
    const fileProvider2 = createHostMasterKeyProvider({ dataDir, env: {} });
    const key2 = await fileProvider2.getMasterKey();

    expect(key1.byteLength).toBe(32);
    expect(existsSync(keyFile)).toBeTruthy();
    expect(Buffer.compare(key1, key2)).toBe(0);
    expect(
      process.platform === "win32" ? 0o600 : statSync(keyFile).mode & 0o777
    ).toBe(0o600);
  });

  it("resolves AIFY_SECRET_MASTER_KEY from hex or base64 and rejects malformed values", async () => {
    const testStore = await openIsolatedStore("aify-master-key-env-");
    const dataDir = path.join(testStore.dir, "data");
    const rawKey = randomBytes(32);

    const hexProvider = createHostMasterKeyProvider({
      dataDir,
      env: { [SECRET_MASTER_KEY_ENV]: rawKey.toString("hex") },
    });
    const b64Provider = createHostMasterKeyProvider({
      dataDir,
      env: { [SECRET_MASTER_KEY_ENV]: rawKey.toString("base64") },
    });
    const badProvider = createHostMasterKeyProvider({
      dataDir,
      env: { [SECRET_MASTER_KEY_ENV]: "too-short" },
    });

    expect(Buffer.compare(await hexProvider.getMasterKey(), rawKey)).toBe(0);
    expect(Buffer.compare(await b64Provider.getMasterKey(), rawKey)).toBe(0);
    await expect(badProvider.getMasterKey()).rejects.toMatchObject({
      code: "PLUGIN_SECRET_MASTER_KEY_INVALID",
    });
  });

  it("resolves allowlisted local env-var bindings and reports unset vars cleanly", async () => {
    const testStore = await openIsolatedStore("aify-secret-env-ok-");
    const secrets = createSecretManager({
      db: testStore.db,
      masterKeyProvider: createHostMasterKeyProvider({
        dataDir: path.join(testStore.dir, "data"),
        env: {},
      }),
      env: { GITHUB_TOKEN: "ghp_from_local_env_999999" },
    });

    await secrets.bindEnvSecret({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "token",
      envVarName: "GITHUB_TOKEN",
    });
    await secrets.bindEnvSecret({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "secondaryToken",
      envVarName: "UNSET_EXTERNAL_TOKEN",
    });

    await expect(
      secrets.getSecretStatus({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "token",
      })
    ).resolves.toStrictEqual({
      configured: true,
      mode: "env",
      envVarName: "GITHUB_TOKEN",
    });
    await expect(
      secrets.resolveSecretValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "token",
      })
    ).resolves.toBe("ghp_from_local_env_999999");
    await expect(
      secrets.getSecretStatus({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "secondaryToken",
      })
    ).resolves.toStrictEqual({
      configured: false,
      mode: "env",
      envVarName: "UNSET_EXTERNAL_TOKEN",
    });
    await expect(
      secrets.resolveSecretValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "secondaryToken",
      })
    ).resolves.toBeUndefined();
  });

  it("rejects host-internal and malformed env-var names in Managed Secret bindings", async () => {
    const testStore = await openIsolatedStore("aify-secret-env-deny-");
    const secrets = createSecretManager({
      db: testStore.db,
      masterKeyProvider: createHostMasterKeyProvider({
        dataDir: path.join(testStore.dir, "data"),
        env: {},
      }),
      env: {},
    });

    const forbiddenNames = [
      "AIFY_PROVIDER_KEY_OPENAI",
      "AIFY_SECRET_MASTER_KEY",
      "AIFY_ANY_INTERNAL",
      "BETTER_AUTH_SECRET",
      "DATABASE_URL",
      "lowercase_invalid",
    ];
    const results = await Promise.all(
      forbiddenNames.map(async (envVarName) => {
        try {
          await secrets.bindEnvSecret({
            scope: "operator",
            scopeId: "operator",
            canonicalId: "@official/github",
            key: "token",
            envVarName,
          });
          return "allowed";
        } catch (error) {
          return error instanceof ApiError ? String(error.code) : "other-error";
        }
      })
    );

    expect(results).toStrictEqual(
      forbiddenNames.map(() => "PLUGIN_SECRET_INVALID")
    );
  });

  it("cascades deletions by scope or by canonicalId without touching unrelated scopes", async () => {
    const testStore = await openIsolatedStore("aify-secret-cascade-");
    const secrets = createSecretManager({
      db: testStore.db,
      masterKeyProvider: createHostMasterKeyProvider({
        dataDir: path.join(testStore.dir, "data"),
        env: {},
      }),
      env: {},
    });

    await secrets.setEncryptedSecret({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "token",
      value: "op-secret-value-1111",
    });
    await secrets.setEncryptedSecret({
      scope: "bot",
      scopeId: "bot-1",
      canonicalId: "@official/github",
      key: "token",
      value: "bot-secret-value-2222",
    });
    await secrets.setEncryptedSecret({
      scope: "project",
      scopeId: "proj-1",
      canonicalId: "@official/github",
      key: "token",
      value: "proj-secret-value-3333",
    });

    await secrets.deleteByScope({ scope: "bot", scopeId: "bot-1" });
    await expect(
      secrets.resolveSecretValue({
        scope: "bot",
        scopeId: "bot-1",
        canonicalId: "@official/github",
        key: "token",
      })
    ).resolves.toBeUndefined();
    await expect(
      secrets.resolveSecretValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "token",
      })
    ).resolves.toBe("op-secret-value-1111");

    await secrets.deleteByCanonicalId("@official/github");
    await expect(
      secrets.resolveSecretValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "token",
      })
    ).resolves.toBeUndefined();
    await expect(
      secrets.resolveSecretValue({
        scope: "project",
        scopeId: "proj-1",
        canonicalId: "@official/github",
        key: "token",
      })
    ).resolves.toBeUndefined();
  });

  it("redacts active secrets of length >= 8 in raw and URL-encoded forms while leaving short values intact", () => {
    const longSecret = "tok_a/b+c=d e?f&g";
    const encoded = encodeURIComponent(longSecret);
    const plusEncoded = encoded.replaceAll("%20", "+");
    const shortSecret = "short77";

    const redactor = createSecretRedactor([longSecret, shortSecret]);
    const cleaned = redactor.redact(
      `stderr: auth=${longSecret} query=${encoded} form=${plusEncoded} ok=${shortSecret}`
    );

    expect(MIN_REDACT_SECRET_LENGTH).toBe(8);
    expect({
      leaksRaw: cleaned.includes(longSecret),
      leaksEncoded: cleaned.includes(encoded),
      leaksPlus: cleaned.includes(plusEncoded),
      hasMarker: cleaned.includes("[REDACTED]"),
      keepsShort: cleaned.includes(shortSecret),
    }).toStrictEqual({
      leaksRaw: false,
      leaksEncoded: false,
      leaksPlus: false,
      hasMarker: true,
      keepsShort: true,
    });

    // Longest-first avoids leaving suffix fragments when one secret prefixes another.
    expect(
      redactSecrets("prefix=secret1234567890!", [
        "secret12",
        "secret1234567890!",
      ])
    ).toBe("prefix=[REDACTED]");
  });
});
