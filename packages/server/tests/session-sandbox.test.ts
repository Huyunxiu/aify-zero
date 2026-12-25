import type { BotSandboxConfig } from "@workspace/agent-client";
import { HOST_BACKEND } from "@workspace/sandbox";
import { afterEach, describe, expect, test, vi } from "vitest";

import { clampSandbox, createSandboxRegistry } from "../src/sandbox/registry";

const input = (sessionId: string) => ({
  sessionId,
  projectDirs: ["/tmp"],
  sessionDir: "/tmp/sessions",
});

const sandboxConfig = (
  adapter: "inherit" | "host" | "isolated" | "apple-container",
  options: { image?: string; isolateHome?: boolean } = {}
): BotSandboxConfig => ({
  adapter,
  isolateHome: options.isolateHome ?? false,
  ...(options.image === undefined ? {} : { image: options.image }),
});

describe(clampSandbox, () => {
  test("keeps the target Bot's level when the parent is weaker", () => {
    expect(
      clampSandbox(sandboxConfig("host"), sandboxConfig("isolated"), {})
    ).toStrictEqual(sandboxConfig("isolated"));
  });

  test("takes the parent's level when the target Bot is weaker", () => {
    expect(
      clampSandbox(sandboxConfig("isolated"), sandboxConfig("host"), {})
    ).toStrictEqual(sandboxConfig("isolated"));
  });

  test("resolves inherit before comparing", () => {
    expect(
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("host"), {
        AIFY_SANDBOX_ADAPTER: "isolated",
      })
    ).toStrictEqual(sandboxConfig("isolated"));
  });

  test("keeps the target Bot's image and isolated home", () => {
    expect(
      clampSandbox(
        sandboxConfig("host"),
        sandboxConfig("apple-container", {
          image: "alpine",
          isolateHome: true,
        }),
        {}
      )
    ).toStrictEqual({
      adapter: "apple-container",
      image: "alpine",
      isolateHome: true,
    });
  });

  test("drops the target image when the clamped adapter is not a container", () => {
    expect(
      clampSandbox(
        sandboxConfig("host"),
        sandboxConfig("isolated", { image: "alpine", isolateHome: true }),
        {}
      )
    ).toStrictEqual({ adapter: "isolated", isolateHome: true });
  });

  test("ranks apple-container above isolated in both directions", () => {
    expect(
      clampSandbox(
        sandboxConfig("apple-container", { image: "parent-image" }),
        sandboxConfig("isolated"),
        {}
      )
    ).toStrictEqual({ adapter: "apple-container", isolateHome: false });
    expect(
      clampSandbox(
        sandboxConfig("isolated"),
        sandboxConfig("apple-container", {
          image: "alpine",
          isolateHome: true,
        }),
        {}
      )
    ).toStrictEqual({
      adapter: "apple-container",
      image: "alpine",
      isolateHome: true,
    });
  });

  test("treats a blank inherited adapter as the host default", () => {
    expect(
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("host"), {
        AIFY_SANDBOX_ADAPTER: "   ",
      })
    ).toStrictEqual(sandboxConfig("host"));
    expect(
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("host"), {})
    ).toStrictEqual(sandboxConfig("host"));
  });

  test("rejects an unknown environment adapter instead of falling back", () => {
    expect(() =>
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("host"), {
        AIFY_SANDBOX_ADAPTER: "docker",
      })
    ).toThrow('Unknown AIFY_SANDBOX_ADAPTER: "docker"');
  });

  test("rejects an unknown explicit adapter instead of falling back", () => {
    const unknown = {
      adapter: "docker",
      isolateHome: false,
    } as unknown as BotSandboxConfig;

    expect(() => clampSandbox(sandboxConfig("host"), unknown, {})).toThrow(
      'Unknown sandbox adapter: "docker"'
    );
  });
});

describe(createSandboxRegistry, () => {
  const registries: ReturnType<typeof createSandboxRegistry>[] = [];

  const createRegistry = () => {
    const registry = createSandboxRegistry();
    registries.push(registry);
    return registry;
  };

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(registries.splice(0).map((registry) => registry.clear()));
  });

  test("should return the same sandbox for the same session", async () => {
    const sandboxes = createRegistry();
    const first = await sandboxes.acquire(input("session-shared"));
    const second = await sandboxes.acquire(input("session-shared"));

    expect(second).toBe(first);
  });

  test("should give different sessions different sandboxes", async () => {
    const sandboxes = createRegistry();
    const first = await sandboxes.acquire(input("session-a"));
    const second = await sandboxes.acquire(input("session-b"));

    expect(second).not.toBe(first);
  });

  test("should not cache a failed acquisition", async () => {
    const sandboxes = createRegistry();
    const bad = { ...input("session-broken"), projectDirs: [] };
    await expect(sandboxes.acquire(bad)).rejects.toThrow(
      "A sandbox needs at least one project directory."
    );

    // Failed entries are evicted so the next call retries acquisition.
    const sandbox = await sandboxes.acquire(input("session-broken"));
    expect(sandbox.describe().cwd).toBe("/tmp");
  });

  test("should reject an unknown adapter instead of falling back", async () => {
    const sandboxes = createRegistry();
    vi.stubEnv("AIFY_SANDBOX_ADAPTER", "docker");

    await expect(sandboxes.acquire(input("session-unknown"))).rejects.toThrow(
      'Unknown AIFY_SANDBOX_ADAPTER: "docker"'
    );
  });

  test("should reject an unknown explicit Bot sandbox adapter instead of falling back", async () => {
    const sandboxes = createRegistry();
    await expect(
      sandboxes.acquire({
        ...input("session-bot-unknown"),
        sandbox: {
          adapter: "docker" as unknown as "host",
          isolateHome: false,
        },
      })
    ).rejects.toThrow('Unknown sandbox adapter: "docker"');
  });

  test("should use its configured env table and let an explicit Bot adapter override it", async () => {
    const registry = createSandboxRegistry({
      env: { AIFY_SANDBOX_ADAPTER: "docker" },
    });
    registries.push(registry);

    await expect(registry.acquire(input("env-table"))).rejects.toThrow(
      'Unknown AIFY_SANDBOX_ADAPTER: "docker"'
    );
    const sandbox = await registry.acquire({
      ...input("explicit-adapter"),
      sandbox: { adapter: "host", isolateHome: false },
    });
    expect(sandbox.describe().cwd).toBe("/tmp");
  });

  test("should rebuild only the session whose Bot sandbox config changed", async () => {
    const sandboxes = createRegistry();
    const sessionA1 = await sandboxes.acquire({
      ...input("rebuild-a"),
      env: { TOKEN: "v1" },
      sandbox: { adapter: "host", isolateHome: false },
    });
    const sessionB1 = await sandboxes.acquire({
      ...input("rebuild-b"),
      env: { OTHER: "keep" },
      sandbox: { adapter: "host", isolateHome: false },
    });

    const sessionA2 = await sandboxes.acquire({
      ...input("rebuild-a"),
      env: { TOKEN: "v2" },
      sandbox: { adapter: "host", isolateHome: false },
    });
    const sessionB2 = await sandboxes.acquire({
      ...input("rebuild-b"),
      env: { OTHER: "keep" },
      sandbox: { adapter: "host", isolateHome: false },
    });

    expect(sessionA2).not.toBe(sessionA1);
    expect(sessionB2).toBe(sessionB1);
  });

  test("should rebuild when writableDirs change and reuse when order differs", async () => {
    const sandboxes = createRegistry();
    const first = await sandboxes.acquire({
      ...input("writable-dirs"),
      writableDirs: ["/tmp/plugin-data/a", "/tmp/plugin-data/b"],
      sandbox: { adapter: "host", isolateHome: false },
    });
    const sameSet = await sandboxes.acquire({
      ...input("writable-dirs"),
      writableDirs: ["/tmp/plugin-data/b", "/tmp/plugin-data/a"],
      sandbox: { adapter: "host", isolateHome: false },
    });
    const changed = await sandboxes.acquire({
      ...input("writable-dirs"),
      writableDirs: ["/tmp/plugin-data/a"],
      sandbox: { adapter: "host", isolateHome: false },
    });

    expect(sameSet).toBe(first);
    expect(changed).not.toBe(first);
  });

  test("should refuse the isolated backend when isolation is unavailable", async () => {
    const sandboxes = createRegistry();
    vi.stubEnv("AIFY_SANDBOX_ADAPTER", "isolated");

    await sandboxes.acquire(input("session-isolated")).then(
      (sandbox) => {
        expect(sandbox.describe().backend).not.toBe(HOST_BACKEND);
      },
      (error: unknown) => {
        expect(String(error)).toContain("Native isolation is unavailable");
      }
    );
  });
});
