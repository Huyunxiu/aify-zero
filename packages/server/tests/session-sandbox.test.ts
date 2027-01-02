import type { BotSandboxConfig, IsolationTier } from "@workspace/agent-client";
import { createFakeSandbox, HOST_BACKEND } from "@workspace/sandbox";
import type { AcquireSandboxInput, SandboxAdapter } from "@workspace/sandbox";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createSandboxHandleStore } from "../src/sandbox/handle-store";
import { clampSandbox, createSandboxRegistry } from "../src/sandbox/registry";
import { openTestStore } from "./helpers";

const input = (sessionId: string) => ({
  sessionId,
  projectDirs: ["/tmp"],
  sessionDir: "/tmp/sessions",
});

const sandboxConfig = (
  isolationTier: "inherit" | IsolationTier,
  options: {
    defaultComputerId?: string | null;
    image?: string;
    isolateHome?: boolean;
  } = {}
): BotSandboxConfig => ({
  defaultComputerId: options.defaultComputerId ?? null,
  isolationTier,
  isolateHome: options.isolateHome ?? false,
  ...(options.image === undefined ? {} : { image: options.image }),
});

describe(clampSandbox, () => {
  test("keeps the target Bot's tier when the parent is weaker", () => {
    expect(
      clampSandbox(sandboxConfig("direct"), sandboxConfig("os"), {})
    ).toStrictEqual(sandboxConfig("os"));
  });

  test("takes the parent's tier when the target Bot is weaker", () => {
    expect(
      clampSandbox(sandboxConfig("os"), sandboxConfig("direct"), {})
    ).toStrictEqual(sandboxConfig("os"));
  });

  test("resolves inherit from AIFY_SANDBOX_ISOLATION and legacy AIFY_SANDBOX_ADAPTER before comparing", () => {
    expect(
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("direct"), {
        AIFY_SANDBOX_ISOLATION: "os",
      })
    ).toStrictEqual(sandboxConfig("os"));

    expect(
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("direct"), {
        AIFY_SANDBOX_ADAPTER: "isolated",
      })
    ).toStrictEqual(sandboxConfig("os"));
  });

  test("keeps the target Bot's defaultComputerId, image, and isolated home", () => {
    expect(
      clampSandbox(
        sandboxConfig("direct"),
        sandboxConfig("container", {
          defaultComputerId: "comp-mac",
          image: "alpine",
          isolateHome: true,
        }),
        {}
      )
    ).toStrictEqual({
      defaultComputerId: "comp-mac",
      isolationTier: "container",
      image: "alpine",
      isolateHome: true,
    });
  });

  test("drops the target image when the clamped tier is not container", () => {
    expect(
      clampSandbox(
        sandboxConfig("direct"),
        sandboxConfig("os", { image: "alpine", isolateHome: true }),
        {}
      )
    ).toStrictEqual({
      defaultComputerId: null,
      isolationTier: "os",
      isolateHome: true,
    });
  });

  test("clamps upward to the minimum supported tier across OSes and fails closed when none exists", () => {
    // Target supports direct and container (e.g. Windows without OS seatbelt), parent requires os -> clamps up to container.
    expect(
      clampSandbox(
        sandboxConfig("os"),
        sandboxConfig("direct"),
        {},
        {
          targetSupportedTiers: ["direct", "container"],
          targetComputerId: "comp-win",
        }
      )
    ).toStrictEqual(sandboxConfig("container"));

    // Target supports only direct, parent requires os -> fails closed instead of weakening to direct.
    expect(() =>
      clampSandbox(
        sandboxConfig("os"),
        sandboxConfig("direct"),
        {},
        {
          targetSupportedTiers: ["direct"],
          targetComputerId: "comp-win",
        }
      )
    ).toThrow('Isolation tier "os" is not supported on computer "comp-win"');
  });

  test("treats a blank inherited env as the direct default", () => {
    expect(
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("direct"), {
        AIFY_SANDBOX_ADAPTER: "   ",
      })
    ).toStrictEqual(sandboxConfig("direct"));
    expect(
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("direct"), {})
    ).toStrictEqual(sandboxConfig("direct"));
  });

  test("rejects an unknown environment adapter or tier instead of falling back", () => {
    expect(() =>
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("direct"), {
        AIFY_SANDBOX_ADAPTER: "docker",
      })
    ).toThrow('Unknown AIFY_SANDBOX_ADAPTER: "docker"');

    expect(() =>
      clampSandbox(sandboxConfig("inherit"), sandboxConfig("direct"), {
        AIFY_SANDBOX_ISOLATION: "vm",
      })
    ).toThrow('Unknown AIFY_SANDBOX_ISOLATION: "vm"');
  });

  test("rejects an unknown explicit isolation tier instead of falling back", () => {
    const unknown = {
      defaultComputerId: null,
      isolationTier: "docker",
      isolateHome: false,
    } as unknown as BotSandboxConfig;

    expect(() => clampSandbox(sandboxConfig("direct"), unknown, {})).toThrow(
      'Unknown isolation tier: "docker"'
    );
  });
});

describe(createSandboxRegistry, () => {
  const registries: ReturnType<typeof createSandboxRegistry>[] = [];

  const createRegistry = (
    options?: Parameters<typeof createSandboxRegistry>[0]
  ) => {
    const registry = createSandboxRegistry(options);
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

    const sandbox = await sandboxes.acquire(input("session-broken"));
    expect(sandbox.describe().cwd).toBe("/tmp");
  });

  test("should fail closed when requesting an unsupported Isolation Tier on the target computer", async () => {
    const sandboxes = createRegistry();

    await expect(
      sandboxes.acquire({
        ...input("session-unsupported-tier"),
        computerId: "local",
        supportedIsolationTiers: ["direct"],
        sandbox: sandboxConfig("container"),
      })
    ).rejects.toThrow(
      'Isolation tier "container" is not supported on computer "local"'
    );
  });

  test("should reject an unknown env or explicit isolation tier instead of falling back", async () => {
    const sandboxes = createRegistry();
    vi.stubEnv("AIFY_SANDBOX_ADAPTER", "docker");

    await expect(sandboxes.acquire(input("session-unknown"))).rejects.toThrow(
      'Unknown AIFY_SANDBOX_ADAPTER: "docker"'
    );
  });

  test("should use its configured env table and let an explicit Bot tier override it", async () => {
    const registry = createRegistry({
      env: { AIFY_SANDBOX_ADAPTER: "docker" },
    });

    await expect(registry.acquire(input("env-table"))).rejects.toThrow(
      'Unknown AIFY_SANDBOX_ADAPTER: "docker"'
    );
    const sandbox = await registry.acquire({
      ...input("explicit-tier"),
      sandbox: sandboxConfig("direct"),
    });
    expect(sandbox.describe().cwd).toBe("/tmp");
  });

  test("should rebuild only the session whose Bot sandbox config changed", async () => {
    const sandboxes = createRegistry();
    const sessionA1 = await sandboxes.acquire({
      ...input("rebuild-a"),
      env: { TOKEN: "v1" },
      sandbox: sandboxConfig("direct"),
    });
    const sessionB1 = await sandboxes.acquire({
      ...input("rebuild-b"),
      env: { OTHER: "keep" },
      sandbox: sandboxConfig("direct"),
    });

    const sessionA2 = await sandboxes.acquire({
      ...input("rebuild-a"),
      env: { TOKEN: "v2" },
      sandbox: sandboxConfig("direct"),
    });
    const sessionB2 = await sandboxes.acquire({
      ...input("rebuild-b"),
      env: { OTHER: "keep" },
      sandbox: sandboxConfig("direct"),
    });

    expect(sessionA2).not.toBe(sessionA1);
    expect(sessionB2).toBe(sessionB1);
  });

  test("should rebuild when writableDirs change and reuse when order differs", async () => {
    const sandboxes = createRegistry();
    const first = await sandboxes.acquire({
      ...input("writable-dirs"),
      writableDirs: ["/tmp/plugin-data/a", "/tmp/plugin-data/b"],
      sandbox: sandboxConfig("direct"),
    });
    const sameSet = await sandboxes.acquire({
      ...input("writable-dirs"),
      writableDirs: ["/tmp/plugin-data/b", "/tmp/plugin-data/a"],
      sandbox: sandboxConfig("direct"),
    });
    const changed = await sandboxes.acquire({
      ...input("writable-dirs"),
      writableDirs: ["/tmp/plugin-data/a"],
      sandbox: sandboxConfig("direct"),
    });

    expect(sameSet).toBe(first);
    expect(changed).not.toBe(first);
  });

  test("should persist Physical Id in SQLite, reattach after restart, and release cleanly on Delete Session", async () => {
    const testStore = await openTestStore("sandbox-handle-");
    const handleStore = createSandboxHandleStore(testStore.db);
    const seenAcquireInputs: AcquireSandboxInput[] = [];
    const disposedPhysicalIds: string[] = [];

    const makeContainerAdapter = (): SandboxAdapter => ({
      name: "test-container",
      acquire(acquireInput) {
        seenAcquireInputs.push(acquireInput);
        const physicalId = acquireInput.physicalId ?? `ctr-${acquireInput.id}`;
        return Promise.resolve({
          physicalId,
          sandbox: createFakeSandbox({ cwd: acquireInput.projectDirs[0] }),
          dispose: () => {
            disposedPhysicalIds.push(physicalId);
            return Promise.resolve();
          },
        });
      },
      disposePhysical(physicalId) {
        disposedPhysicalIds.push(physicalId);
        return Promise.resolve();
      },
    });

    try {
      // First runtime acquires container and persists physicalId.
      const firstRegistry = createRegistry({
        handleStore,
        adapterFactories: { container: () => makeContainerAdapter() },
      });
      await firstRegistry.acquire({
        ...input("sess-persist"),
        computerId: "local",
        supportedIsolationTiers: ["direct", "os", "container"],
        sandbox: sandboxConfig("container", { image: "node:22" }),
      });

      const persistedAfterAcquire = await handleStore.get("sess-persist");
      expect({
        initialPhysicalId: seenAcquireInputs[0]?.physicalId,
        persistedAfterAcquire,
      }).toStrictEqual({
        initialPhysicalId: undefined,
        persistedAfterAcquire: {
          sessionId: "sess-persist",
          computerId: "local",
          isolationTier: "container",
          adapterName: "test-container",
          physicalId: "ctr-sess-persist",
          image: "node:22",
        },
      });

      // Simulated server restart: clear() detaches memory without destroying persisted physicalId.
      await firstRegistry.clear();
      expect({
        disposedOnShutdown: [...disposedPhysicalIds],
        persistedAfterShutdown:
          (await handleStore.get("sess-persist")) !== null,
      }).toStrictEqual({
        disposedOnShutdown: [],
        persistedAfterShutdown: true,
      });

      // Second runtime re-acquires and passes the persisted physicalId to reattach.
      const secondRegistry = createRegistry({
        handleStore,
        adapterFactories: { container: () => makeContainerAdapter() },
      });
      await secondRegistry.acquire({
        ...input("sess-persist"),
        computerId: "local",
        supportedIsolationTiers: ["direct", "os", "container"],
        sandbox: sandboxConfig("container", { image: "node:22" }),
      });
      expect(seenAcquireInputs[1]?.physicalId).toBe("ctr-sess-persist");

      // Another restart followed directly by release() (Delete Session) without re-acquiring.
      await secondRegistry.clear();
      const thirdRegistry = createRegistry({
        handleStore,
        adapterFactories: { container: () => makeContainerAdapter() },
      });
      await thirdRegistry.release("sess-persist");

      expect({
        disposedPhysicalIds,
        persistedAfterDelete: await handleStore.get("sess-persist"),
      }).toStrictEqual({
        disposedPhysicalIds: ["ctr-sess-persist"],
        persistedAfterDelete: null,
      });
    } finally {
      testStore.close();
    }
  });

  test("should not pass a destroyed physicalId when configKey changes on a container session", async () => {
    const testStore = await openTestStore("sandbox-rebuild-");
    const handleStore = createSandboxHandleStore(testStore.db);
    const seenPhysicalIds: (string | undefined)[] = [];
    const disposedPhysicalIds: string[] = [];
    let counter = 0;

    const makeContainerAdapter = (): SandboxAdapter => ({
      name: "test-container",
      acquire(acquireInput) {
        seenPhysicalIds.push(acquireInput.physicalId);
        counter += 1;
        const physicalId = acquireInput.physicalId ?? `ctr-${counter}`;
        return Promise.resolve({
          physicalId,
          sandbox: createFakeSandbox({ cwd: acquireInput.projectDirs[0] }),
          dispose: () => {
            disposedPhysicalIds.push(physicalId);
            return Promise.resolve();
          },
        });
      },
      disposePhysical(physicalId) {
        disposedPhysicalIds.push(physicalId);
        return Promise.resolve();
      },
    });

    try {
      const registry = createRegistry({
        handleStore,
        adapterFactories: { container: () => makeContainerAdapter() },
      });
      await registry.acquire({
        ...input("sess-rebuild"),
        computerId: "local",
        supportedIsolationTiers: ["direct", "os", "container"],
        sandbox: sandboxConfig("container", { image: "node:20" }),
      });
      await registry.acquire({
        ...input("sess-rebuild"),
        computerId: "local",
        supportedIsolationTiers: ["direct", "os", "container"],
        sandbox: sandboxConfig("container", { image: "node:22" }),
      });

      const persisted = await handleStore.get("sess-rebuild");
      expect({
        seenPhysicalIds,
        disposedPhysicalIds,
        persistedPhysicalId: persisted?.physicalId,
        persistedImage: persisted?.image,
      }).toStrictEqual({
        seenPhysicalIds: [undefined, undefined],
        disposedPhysicalIds: ["ctr-1"],
        persistedPhysicalId: "ctr-2",
        persistedImage: "node:22",
      });
    } finally {
      testStore.close();
    }
  });

  test("should deduplicate concurrent acquire calls and handle mid-flight release or clear safely", async () => {
    const testStore = await openTestStore("sandbox-race-");
    const handleStore = createSandboxHandleStore(testStore.db);
    let acquireCalls = 0;
    const disposedIds: string[] = [];
    const resolvers: (() => void)[] = [];

    const makeSlowAdapter = (): SandboxAdapter => ({
      name: "slow-container",
      acquire(acquireInput) {
        acquireCalls += 1;
        const physicalId = `ctr-${acquireInput.id}-${acquireCalls}`;
        return new Promise((resolve) => {
          resolvers.push(() => {
            resolve({
              physicalId,
              sandbox: createFakeSandbox({ cwd: acquireInput.projectDirs[0] }),
              dispose: () => {
                disposedIds.push(physicalId);
                return Promise.resolve();
              },
            });
          });
        });
      },
      disposePhysical(physicalId) {
        disposedIds.push(physicalId);
        return Promise.resolve();
      },
    });

    try {
      const registry = createRegistry({
        handleStore,
        adapterFactories: { container: () => makeSlowAdapter() },
      });

      // 1) Concurrent acquires share one in-flight promise.
      const p1 = registry.acquire({
        ...input("sess-concurrent"),
        computerId: "local",
        supportedIsolationTiers: ["direct", "os", "container"],
        sandbox: sandboxConfig("container"),
      });
      const p2 = registry.acquire({
        ...input("sess-concurrent"),
        computerId: "local",
        supportedIsolationTiers: ["direct", "os", "container"],
        sandbox: sandboxConfig("container"),
      });
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
      resolvers.shift()?.();
      const [s1, s2] = await Promise.all([p1, p2]);

      // 2) release() during in-flight acquire disposes the late handle and leaves no DB row.
      const pRelease = registry.acquire({
        ...input("sess-mid-release"),
        computerId: "local",
        supportedIsolationTiers: ["direct", "os", "container"],
        sandbox: sandboxConfig("container"),
      });
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
      const releaseDone = registry.release("sess-mid-release");
      resolvers.shift()?.();
      await Promise.all([pRelease, releaseDone]);

      // 3) clear() during in-flight acquire preserves the container (no dispose) and does not cache.
      const pClear = registry.acquire({
        ...input("sess-mid-clear"),
        computerId: "local",
        supportedIsolationTiers: ["direct", "os", "container"],
        sandbox: sandboxConfig("container"),
      });
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
      const clearDone = registry.clear();
      resolvers.shift()?.();
      await Promise.all([pClear, clearDone]);

      expect({
        sameConcurrentInstance: s1 === s2,
        acquireCalls,
        disposedIds,
        midReleaseRow: await handleStore.get("sess-mid-release"),
      }).toStrictEqual({
        sameConcurrentInstance: true,
        acquireCalls: 3,
        disposedIds: ["ctr-sess-mid-release-2"],
        midReleaseRow: null,
      });
    } finally {
      testStore.close();
    }
  });

  test("should return undefined from getActive when release or clear races an in-flight acquire, or when core config diverges", async () => {
    const resolvers: (() => void)[] = [];
    const registry = createRegistry({
      adapterFactories: {
        container: () => ({
          name: "slow-active-container",
          acquire(acquireInput) {
            return new Promise((resolve) => {
              resolvers.push(() => {
                resolve({
                  physicalId: `phys-${acquireInput.id}`,
                  sandbox: createFakeSandbox({
                    cwd: acquireInput.projectDirs[0],
                  }),
                });
              });
            });
          },
        }),
      },
    });

    // 1) release() while getActive() awaits an in-flight acquire returns undefined.
    const baseInput = {
      ...input("sess-race-active"),
      computerId: "local",
      supportedIsolationTiers: ["direct", "os", "container"] as const,
      sandbox: sandboxConfig("container"),
    };
    const pAcquire = registry.acquire(baseInput);
    const pActiveRelease = registry.getActive("sess-race-active", baseInput);
    const pRelease = registry.release("sess-race-active");
    resolvers.shift()?.();
    const [, activeAfterRelease] = await Promise.all([
      pAcquire,
      pActiveRelease,
      pRelease,
    ]);

    // 2) clear() while getActive() awaits an in-flight acquire returns undefined.
    const pAcquire2 = registry.acquire(baseInput);
    const pActiveClear = registry.getActive("sess-race-active", baseInput);
    const pClear = registry.clear();
    resolvers.shift()?.();
    const [, activeAfterClear] = await Promise.all([
      pAcquire2,
      pActiveClear,
      pClear,
    ]);

    // 3) Matching core config reuses active sandbox (ignoring plugin writableDirs);
    //    changing projectDirs returns undefined so caller re-acquires.
    const pAcquire3 = registry.acquire({
      ...baseInput,
      writableDirs: ["/tmp/plugin-data"],
    });
    resolvers.shift()?.();
    const live = await pAcquire3;
    const sameCore = await registry.getActive("sess-race-active", baseInput);
    const movedProject = await registry.getActive("sess-race-active", {
      ...baseInput,
      projectDirs: ["/tmp/moved-project"],
    });

    expect({
      activeAfterRelease,
      activeAfterClear,
      reusedSameCore: sameCore === live,
      movedProject,
    }).toStrictEqual({
      activeAfterRelease: undefined,
      activeAfterClear: undefined,
      reusedSameCore: true,
      movedProject: undefined,
    });
  });

  test("should fail closed when acquiring a remote Computer without an active Worker transport", async () => {
    const sandboxes = createRegistry();

    await expect(
      sandboxes.acquire({
        ...input("sess-remote"),
        computerId: "comp-linux",
        supportedIsolationTiers: ["direct", "os"],
        sandbox: sandboxConfig("direct"),
      })
    ).rejects.toMatchObject({
      code: "COMPUTER_UNAVAILABLE",
      message: 'Remote computer "comp-linux" has no active Worker transport.',
    });
  });

  test("should refuse the os tier when native isolation is unavailable", async () => {
    const sandboxes = createRegistry();
    vi.stubEnv("AIFY_SANDBOX_ISOLATION", "os");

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
