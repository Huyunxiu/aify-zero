import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ApiError } from "../src/errors";
import {
  assertImmutableLockPin,
  computeBufferIntegrity,
  computeDirectoryIntegrity,
  verifyBufferIntegrity,
  verifyDirectoryIntegrity,
} from "../src/plugin/registry/integrity";
import { fetchRegistryBuffer } from "../src/plugin/registry/ports";
import {
  redactRegistrySecrets,
  resolveRegistryAuthHeaders,
  validateRegistryAuthHeaders,
} from "../src/plugin/registry/registry-auth";
import { createRegistryIndexCache } from "../src/plugin/registry/registry-index-cache";
import {
  createRegistrySourceRepository,
  toPublicRegistrySource,
} from "../src/plugin/registry/registry-source.repository";
import type { RegistryFetchFn } from "../src/plugin/registry/types";
import { openTestStore } from "./helpers";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const ph = (expr: string): string => ["$", "{", expr, "}"].join("");

function redirectTo(location: string): Promise<Response> {
  return Promise.resolve(
    new Response(null, { headers: { location }, status: 302 })
  );
}

describe("Registry foundation (repository, auth, cache, integrity)", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("exposes built-in presets with @skills enabled and @mcp/@official disabled by default", async () => {
    const testStore = await openTestStore("aify-reg-repo-");
    try {
      const repo = createRegistrySourceRepository(testStore.db);
      const all = await repo.listPublic();
      expect(
        all.map((s) => [s.namespace, s.enabled, s.builtinPreset])
      ).toStrictEqual([
        ["@skills", true, true],
        ["@mcp", false, true],
        ["@official", false, true],
      ]);

      await repo.update("preset:@mcp", { enabled: true });
      const reloaded = await repo.findStoredByNamespace("@mcp");
      expect(reloaded?.enabled).toBeTruthy();

      await expect(repo.delete("preset:@mcp")).rejects.toMatchObject({
        code: "REGISTRY_PRESET_READONLY",
      });
      await expect(
        repo.update("preset:@mcp", { url: "https://evil.example" })
      ).rejects.toMatchObject({
        code: "REGISTRY_PRESET_READONLY",
      });
      await expect(
        repo.create({
          namespace: "@official",
          displayName: "Spoof",
          adapterKind: "aify-json",
          url: "https://evil.example/registry.json",
        })
      ).rejects.toMatchObject({
        code: "REGISTRY_PRESET_READONLY",
      });
    } finally {
      testStore.close();
    }
  });

  it("supports custom source CRUD while keeping auth headers secret-transparent", async () => {
    const testStore = await openTestStore("aify-reg-crud-");
    try {
      const repo = createRegistrySourceRepository(testStore.db);
      const created = await repo.create({
        namespace: "@acme",
        displayName: "Acme Store",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
        authHeaders: {
          Authorization: `Bearer ${ph("ACME_TOKEN")}`,
        },
      });

      const pub = toPublicRegistrySource(created);
      expect({
        hasAuthHeaders: pub.hasAuthHeaders,
        authHeaderNames: pub.authHeaderNames,
        leaksPlaceholder: JSON.stringify(pub).includes("ACME_TOKEN"),
      }).toStrictEqual({
        hasAuthHeaders: true,
        authHeaderNames: ["Authorization"],
        leaksPlaceholder: false,
      });

      await expect(
        repo.create({
          namespace: "@acme",
          displayName: "Duplicate",
          adapterKind: "aify-json",
          url: "https://acme.example/other.json",
        })
      ).rejects.toMatchObject({ code: "REGISTRY_ALREADY_EXISTS" });

      const updated = await repo.update(created.sourceId, {
        displayName: "Acme Corp Store",
        enabled: false,
      });
      expect([updated.displayName, updated.enabled]).toStrictEqual([
        "Acme Corp Store",
        false,
      ]);

      await repo.delete(created.sourceId);
      await expect(repo.findStoredById(created.sourceId)).resolves.toBeNull();
    } finally {
      testStore.close();
    }
  });

  it("blocks headersHelper, plaintext credentials, forbidden host env vars, and non-loopback http", () => {
    expect(() =>
      validateRegistryAuthHeaders(
        { headersHelper: "/usr/local/bin/auth.sh" },
        "https://acme.example"
      )
    ).toThrow(ApiError);

    expect(() =>
      validateRegistryAuthHeaders(
        { Authorization: "Bearer raw-secret-token" },
        "https://acme.example"
      )
    ).toThrow(ApiError);

    expect(() =>
      validateRegistryAuthHeaders(
        { Authorization: `Bearer ${ph("AIFY_PROVIDER_KEY_OPENAI")}` },
        "https://acme.example"
      )
    ).toThrow(ApiError);

    expect(() =>
      validateRegistryAuthHeaders(
        { Authorization: `Bearer ${ph("AIFY_SECRET_MASTER_KEY")}` },
        "https://acme.example"
      )
    ).toThrow(ApiError);

    expect(() =>
      validateRegistryAuthHeaders(
        { Authorization: `Bearer ${ph("ACME_TOKEN")}` },
        "http://acme.example/registry.json"
      )
    ).toThrow(ApiError);
  });

  it("blocks embedded URL credentials, arbitrary plaintext auth headers, and symlink cycles", () => {
    expect(() =>
      validateRegistryAuthHeaders(
        { "Private-Token": "raw-gitlab-token" },
        "https://acme.example/registry.json"
      )
    ).toThrow(ApiError);

    expect(() =>
      validateRegistryAuthHeaders(
        {},
        "https://user:secret@acme.example/registry.json"
      )
    ).toThrow(ApiError);

    const cycleDir = makeTempDir("aify-hash-cycle-");
    mkdirSync(path.join(cycleDir, "sub"), { recursive: true });
    symlinkSync(cycleDir, path.join(cycleDir, "sub", "loop"));
    expect(() => computeDirectoryIntegrity(cycleDir)).toThrow(/cycle/i);
  });

  it("allows loopback http/https placeholders and redacts resolved secrets", () => {
    expect(() =>
      validateRegistryAuthHeaders(
        {
          Authorization: `Bearer ${ph("ACME_TOKEN")}`,
          "X-Api-Key": ph("secret.acme_key"),
        },
        "http://127.0.0.1:4321/registry.json"
      )
    ).not.toThrow();

    const resolved = resolveRegistryAuthHeaders({
      headers: {
        Authorization: `Bearer ${ph("ACME_TOKEN")}`,
        "X-Api-Key": ph("secret.registry_key"),
      },
      targetUrl: "https://acme.example/registry.json",
      env: { ACME_TOKEN: "tok/super+secret" },
      secretLookup: (key) =>
        key === "registry_key" ? "key-987654321" : undefined,
    });

    expect(resolved.headers).toStrictEqual({
      Authorization: "Bearer tok/super+secret",
      "X-Api-Key": "key-987654321",
    });

    const sanitized = redactRegistrySecrets(
      `Failed fetching with tok/super+secret and ${encodeURIComponent("tok/super+secret")} and key-987654321`,
      resolved.secretValues
    );
    expect({
      containsRaw: sanitized.includes("tok/super+secret"),
      containsKey: sanitized.includes("key-987654321"),
      hasRedacted: sanitized.includes("[REDACTED]"),
    }).toStrictEqual({
      containsRaw: false,
      containsKey: false,
      hasRedacted: true,
    });
  });

  it("strips auth headers on cross-origin redirects and keeps them on the auth origin", async () => {
    const seen: { url: string; authorization: string | null }[] = [];
    const fetchFn: RegistryFetchFn = (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      seen.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      switch (url) {
        case "https://acme.example/start": {
          return redirectTo("/hop-one");
        }
        case "https://acme.example/hop-one": {
          return redirectTo("https://cdn.example/other");
        }
        case "https://cdn.example/other": {
          return redirectTo("/next");
        }
        case "https://cdn.example/next": {
          return redirectTo("https://acme.example/final");
        }
        default: {
          return Promise.resolve(Response.json({ ok: true }));
        }
      }
    };

    const result = await fetchRegistryBuffer({
      url: "https://acme.example/start",
      namespace: "@acme",
      fetch: fetchFn,
      authHeaders: { Authorization: `Bearer ${ph("ACME_TOKEN")}` },
      allowedAuthOrigin: "https://acme.example",
      env: { ACME_TOKEN: "top-secret-token" },
    });

    expect({
      status: result.status,
      urls: seen.map((hop) => hop.url),
      authorizationByHop: seen.slice(0, 4).map((hop) => hop.authorization),
    }).toStrictEqual({
      status: 200,
      urls: [
        "https://acme.example/start",
        "https://acme.example/hop-one",
        "https://cdn.example/other",
        "https://cdn.example/next",
        "https://acme.example/final",
      ],
      authorizationByHop: [
        "Bearer top-secret-token",
        "Bearer top-secret-token",
        null,
        null,
      ],
    });
  });

  it("rejects redirects to URLs with embedded credentials", async () => {
    await expect(
      fetchRegistryBuffer({
        url: "https://acme.example/start",
        namespace: "@acme",
        fetch: () =>
          Promise.resolve(redirectTo("https://user:secret@acme.example/next")),
        authHeaders: { Authorization: `Bearer ${ph("ACME_TOKEN")}` },
        env: { ACME_TOKEN: "top-secret-token" },
      })
    ).rejects.toMatchObject({ code: "REGISTRY_AUTH_INVALID" });
  });

  it("redacts resolved auth values from a failed Registry request", async () => {
    const secret = "top-secret-token";
    const fetchFn: RegistryFetchFn = () =>
      Promise.reject(
        new Error(
          `request failed for ${secret} (${encodeURIComponent(secret)})`
        )
      );

    const failure = await fetchRegistryBuffer({
      url: "https://acme.example/registry.json",
      namespace: "@acme",
      fetch: fetchFn,
      authHeaders: { Authorization: `Bearer ${ph("ACME_TOKEN")}` },
      env: { ACME_TOKEN: secret },
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    const registryError = failure as ApiError<"REGISTRY_UNAVAILABLE">;
    expect(registryError.code).toBe("REGISTRY_UNAVAILABLE");
    expect(registryError.data?.reason).toContain("[REDACTED]");
    expect(registryError.data?.reason).not.toContain(secret);
    expect(registryError.data?.reason).not.toContain(
      encodeURIComponent(secret)
    );
  });

  it("blocks the remaining host environment names", () => {
    for (const name of [
      "AIFY_SHELL_ACCESS_TOKEN",
      "AIFY_MINT_ACCESS_TOKEN",
      "AIFY_ACCESS_TOKEN",
      "AIFY_AUTH_SECRET",
      "AIFY_CUSTOM_SETTING",
      "BETTER_AUTH_SECRET",
      "DATABASE_URL",
    ]) {
      expect(() =>
        validateRegistryAuthHeaders(
          { Authorization: `Bearer ${ph(name)}` },
          "https://acme.example"
        )
      ).toThrow(ApiError);
    }
  });

  it("returns fresh cache within TTL and falls back to stale cache when offline", async () => {
    const cacheDir = makeTempDir("aify-reg-cache-");
    let now = 1_000_000;
    const cache = createRegistryIndexCache({
      cacheDir,
      now: () => now,
      defaultTtlMs: 10_000,
    });

    let fetches = 0;
    const first = await cache.getOrFetch({
      key: "acme:index",
      namespace: "@acme",
      fetcher: () => {
        fetches += 1;
        return Promise.resolve({ version: 1 });
      },
    });

    now += 5000;
    const second = await cache.getOrFetch({
      key: "acme:index",
      namespace: "@acme",
      fetcher: () => {
        fetches += 1;
        return Promise.resolve({ version: 2 });
      },
    });

    now += 20_000;
    const fallback = await cache.getOrFetch({
      key: "acme:index",
      namespace: "@acme",
      fetcher: () => Promise.reject(new Error("ENOTFOUND")),
    });

    expect({
      fetches,
      first,
      second,
      fallback,
    }).toStrictEqual({
      fetches: 1,
      first: { data: { version: 1 }, cachedAt: 1_000_000, stale: false },
      second: { data: { version: 1 }, cachedAt: 1_000_000, stale: false },
      fallback: { data: { version: 1 }, cachedAt: 1_000_000, stale: true },
    });
  });

  it("matches published skills-lock.json v2 directory hash test vectors and rejects escaping symlinks", () => {
    const emptyDir = makeTempDir("aify-hash-empty-");
    const singleDir = makeTempDir("aify-hash-single-");
    writeFileSync(path.join(singleDir, "SKILL.md"), "# hi\r\n", "utf-8");

    const multiDir = makeTempDir("aify-hash-multi-");
    mkdirSync(path.join(multiDir, "docs"), { recursive: true });
    writeFileSync(path.join(multiDir, "SKILL.md"), "a\n", "utf-8");
    writeFileSync(path.join(multiDir, "docs", "b.md"), "b\n", "utf-8");

    const expectedMulti =
      "dir-sha256:b22c4d22aa319d2924312fa18fcbfedc88fa89c74dbd8f298c683e1caf7b7f24";
    expect({
      empty: computeDirectoryIntegrity(emptyDir),
      single: computeDirectoryIntegrity(singleDir),
      multi: computeDirectoryIntegrity(multiDir),
    }).toStrictEqual({
      empty:
        "dir-sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      single:
        "dir-sha256:93c36952d8843b33e68ae970ebabcc03e1687c9bb0dd1ecaf357060318952f55",
      multi: expectedMulti,
    });

    expect(() =>
      verifyDirectoryIntegrity("@acme/multi", multiDir, expectedMulti)
    ).not.toThrow();
    expect(() =>
      verifyDirectoryIntegrity(
        "@acme/multi",
        multiDir,
        `dir-sha256:${"0".repeat(64)}`
      )
    ).toThrow(ApiError);

    const outsideDir = makeTempDir("aify-hash-outside-");
    const secretFile = path.join(outsideDir, "secret.txt");
    writeFileSync(secretFile, "secret", "utf-8");
    const pkgDir = makeTempDir("aify-hash-pkg-");
    symlinkSync(secretFile, path.join(pkgDir, "escape.txt"));
    expect(() => computeDirectoryIntegrity(pkgDir)).toThrow(
      /escapes plugin root/i
    );
  });

  it("verifies sha256/sha512 buffers and enforces immutable lock pins", () => {
    const buf = Buffer.from("hello-plugin");
    const digest = computeBufferIntegrity(buf, "sha256");

    expect(() => verifyBufferIntegrity("@acme/p", buf, digest)).not.toThrow();
    expect(() =>
      verifyBufferIntegrity("@acme/p", Buffer.from("tampered"), digest)
    ).toThrow(ApiError);
    expect(() =>
      assertImmutableLockPin("@acme/p", { version: "1.2.3", integrity: digest })
    ).not.toThrow();
    expect(() =>
      assertImmutableLockPin("@acme/p", {
        version: "latest",
        integrity: digest,
      })
    ).toThrow(ApiError);
    expect(() =>
      assertImmutableLockPin("@acme/p", { version: "1.2.3" })
    ).toThrow(ApiError);
  });
});
