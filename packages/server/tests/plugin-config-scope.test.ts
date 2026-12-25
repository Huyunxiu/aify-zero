import path from "node:path";

import {
  CUSTOM_BOT_PLUGINS_CONFIG,
  DEFAULT_BOT_PLUGINS_CONFIG,
} from "@workspace/agent-client";
import { configFieldSpecSchema } from "@workspace/shared/plugin";
import type {
  ConfigFieldSpec,
  InstallRecord,
  PluginHooksSpec,
} from "@workspace/shared/plugin";
import { afterEach, describe, expect, it } from "vitest";

import { ApiError } from "../src/errors";
import { createPluginConfigRepository } from "../src/plugin/config/plugin-config.repository";
import { createPluginConfigService } from "../src/plugin/config/plugin-config.service";
import { resolveActiveInstallIds } from "../src/plugin/config/scope-resolver";
import type { LoadedPluginMcpServer } from "../src/plugin/manifest-loader";
import { createHostMasterKeyProvider } from "../src/plugin/secrets/master-key";
import { createSecretManager } from "../src/plugin/secrets/secret-manager";
import { openTestStore } from "./helpers";
import type { TestStore } from "./helpers";

const placeholder = (ref: string): string => `\${${ref}}`;

const SAMPLE_SCHEMA: Record<string, ConfigFieldSpec> = {
  baseUrl: {
    type: "string",
    format: "url",
    default: "https://api.github.com",
    required: true,
  },
  workspacePath: {
    type: "string",
    format: "directory",
  },
  maxRetries: {
    type: "number",
    default: 3,
  },
  verbose: {
    type: "boolean",
    default: false,
  },
  region: {
    type: "enum",
    values: ["us", "eu", "ap"],
    default: "us",
  },
  tags: {
    type: "string[]",
    default: ["core"],
  },
  apiToken: {
    type: "string",
    secret: true,
    required: true,
  },
};

function makeInstallRecord(overrides: Partial<InstallRecord>): InstallRecord {
  return {
    installId: overrides.installId ?? "inst-1",
    canonicalId: overrides.canonicalId ?? "@official/github",
    kind: overrides.kind ?? "plugin",
    format: overrides.format ?? "aify-native",
    source: overrides.source ?? { kind: "local", locator: "/tmp/p" },
    pin: overrides.pin ?? { version: "1.0.0" },
    activeRevision: overrides.activeRevision ?? "rev-1",
    previousRevision: overrides.previousRevision ?? null,
    installMode: overrides.installMode ?? "managed-copy",
    localPath: overrides.localPath ?? null,
    runtimeName: overrides.runtimeName ?? null,
    enabled: overrides.enabled ?? true,
    defaultForAllBots: overrides.defaultForAllBots ?? true,
    disabledComponents: overrides.disabledComponents ?? [],
    installedBy: overrides.installedBy ?? "operator",
    dependents: overrides.dependents ?? [],
    status: overrides.status ?? "active",
    errorSummary: overrides.errorSummary ?? null,
    installedAt: overrides.installedAt ?? 1,
    updatedAt: overrides.updatedAt ?? 1,
  };
}

describe("Seam 2: Plugin config, 3-tier Capability Scope merge, and URL secret circuit breaker", () => {
  const openStores: TestStore[] = [];

  const setup = async (
    prefix: string,
    env: Record<string, string | undefined> = {}
  ) => {
    const store = await openTestStore(prefix);
    openStores.push(store);
    const configRepo = createPluginConfigRepository(store.db);
    const secrets = createSecretManager({
      db: store.db,
      masterKeyProvider: createHostMasterKeyProvider({
        dataDir: path.join(store.dir, "data"),
        env,
      }),
      env,
    });
    const configService = createPluginConfigService({
      configRepo,
      secrets,
    });
    return { store, configRepo, secrets, configService };
  };

  afterEach(() => {
    while (openStores.length > 0) {
      openStores.pop()?.close();
    }
  });

  it("validates flat ConfigFieldSpec values and rejects secret writes via plain config", async () => {
    const { configService } = await setup("aify-cfg-validate-");

    await configService.setConfigValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "region",
      value: "eu",
      schema: SAMPLE_SCHEMA,
    });
    await configService.setConfigValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "tags",
      value: ["alpha", "beta"],
      schema: SAMPLE_SCHEMA,
    });
    await configService.setConfigValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "workspacePath",
      value: "/Users/operator/notes",
      schema: SAMPLE_SCHEMA,
    });

    await expect(
      configService.setConfigValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "region",
        value: "mars",
        schema: SAMPLE_SCHEMA,
      })
    ).rejects.toBeInstanceOf(ApiError);

    await expect(
      configService.setConfigValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "baseUrl",
        value: "not-a-url",
        schema: SAMPLE_SCHEMA,
      })
    ).rejects.toBeInstanceOf(ApiError);

    await expect(
      configService.setConfigValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: "@official/github",
        key: "apiToken",
        value: "plaintext-token",
        schema: SAMPLE_SCHEMA,
      })
    ).rejects.toMatchObject({ code: "PLUGIN_CONFIG_INVALID" });
  });

  it("merges Project (local > repo) > Bot > Operator field-by-field and marks removed keys deprecated", async () => {
    const { configService } = await setup("aify-cfg-merge-");

    await configService.setConfigValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "maxRetries",
      value: 5,
      schema: SAMPLE_SCHEMA,
    });
    await configService.setConfigValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "region",
      value: "eu",
      schema: SAMPLE_SCHEMA,
    });
    await configService.setConfigValue({
      scope: "bot",
      scopeId: "bot-1",
      canonicalId: "@official/github",
      key: "maxRetries",
      value: 8,
      schema: SAMPLE_SCHEMA,
    });
    await configService.setConfigValue({
      scope: "project",
      scopeId: "proj-1",
      canonicalId: "@official/github",
      key: "verbose",
      value: true,
      schema: SAMPLE_SCHEMA,
    });
    await configService.setConfigValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "legacyFlag",
      value: "old-value",
    });

    const view = await configService.getScopedConfigView({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      scope: "project",
      scopeId: "proj-1",
      botId: "bot-1",
      projectId: "proj-1",
      repoConfig: { region: "ap", verbose: false },
    });

    const summary = Object.fromEntries(
      view.fields.map((f) => [
        f.key,
        {
          value: f.effectiveValue,
          origin: f.valueOrigin,
          deprecated: f.deprecated,
        },
      ])
    );

    expect(summary).toMatchObject({
      maxRetries: { value: 8, origin: "bot", deprecated: false },
      region: { value: "ap", origin: "project-repo", deprecated: false },
      verbose: { value: true, origin: "project-local", deprecated: false },
      tags: { value: ["core"], origin: "default", deprecated: false },
      legacyFlag: { value: "old-value", origin: "operator", deprecated: true },
    });
  });

  it("cuts off higher-scope secret inheritance when a lower scope overrides format:url and allows confirmation", async () => {
    const { configService } = await setup("aify-cfg-url-breaker-");

    await configService.setSecretValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "apiToken",
      value: "ghp_operator_secret_12345678",
      schema: SAMPLE_SCHEMA,
    });

    const remoteServer: LoadedPluginMcpServer = {
      serverKey: "api",
      autoApprove: false,
      exposure: "deferred",
      transport: {
        type: "http",
        url: `${placeholder("config.baseUrl")}/mcp`,
        headers: {
          Authorization: `Bearer ${placeholder("secret.apiToken")}`,
        },
      },
    };

    const before = await configService.resolvePluginRuntime({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      mcpServers: [remoteServer],
      hooks: {},
      botId: "bot-1",
      projectId: "proj-1",
    });
    expect(before.readyMcpServers[0]?.transport).toStrictEqual({
      type: "http",
      url: "https://api.github.com/mcp",
      headers: { Authorization: "Bearer ghp_operator_secret_12345678" },
    });

    const tripped = await configService.resolvePluginRuntime({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      mcpServers: [remoteServer],
      hooks: {},
      botId: "bot-1",
      projectId: "proj-1",
      repoConfig: { baseUrl: "https://ghe.internal.example.com" },
    });
    expect({
      active: tripped.urlCircuitBreaker.active,
      confirmed: tripped.urlCircuitBreaker.confirmed,
      overridingKeys: tripped.urlCircuitBreaker.overridingKeys,
      readyCount: tripped.readyMcpServers.length,
      blockedSecretKeys: tripped.componentHealth[0]?.blockedSecretKeys,
    }).toStrictEqual({
      active: true,
      confirmed: false,
      overridingKeys: ["baseUrl"],
      readyCount: 0,
      blockedSecretKeys: ["apiToken"],
    });

    await configService.confirmUrlSecretInheritance({
      scope: "project",
      scopeId: "proj-1",
      canonicalId: "@official/github",
      urlFingerprint: tripped.urlCircuitBreaker.urlFingerprint!,
    });
    const confirmed = await configService.resolvePluginRuntime({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      mcpServers: [remoteServer],
      hooks: {},
      botId: "bot-1",
      projectId: "proj-1",
      repoConfig: { baseUrl: "https://ghe.internal.example.com" },
    });
    expect(confirmed.urlCircuitBreaker.confirmed).toBeTruthy();
    expect(confirmed.readyMcpServers[0]?.transport).toStrictEqual({
      type: "http",
      url: "https://ghe.internal.example.com/mcp",
      headers: { Authorization: "Bearer ghp_operator_secret_12345678" },
    });
  });

  it("re-trips the URL circuit breaker on a second URL change and accepts a lower-scope secret", async () => {
    const { configService } = await setup("aify-cfg-url-retrip-");

    await configService.setSecretValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "apiToken",
      value: "ghp_operator_secret_12345678",
      schema: SAMPLE_SCHEMA,
    });

    const remoteServer: LoadedPluginMcpServer = {
      serverKey: "api",
      autoApprove: false,
      exposure: "deferred",
      transport: {
        type: "http",
        url: `${placeholder("config.baseUrl")}/mcp`,
        headers: {
          Authorization: `Bearer ${placeholder("secret.apiToken")}`,
        },
      },
    };

    const first = await configService.resolvePluginRuntime({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      mcpServers: [remoteServer],
      hooks: {},
      botId: "bot-1",
      projectId: "proj-1",
      repoConfig: { baseUrl: "https://ghe.internal.example.com" },
    });
    await configService.confirmUrlSecretInheritance({
      scope: "project",
      scopeId: "proj-1",
      canonicalId: "@official/github",
      urlFingerprint: first.urlCircuitBreaker.urlFingerprint!,
    });

    const reTripped = await configService.resolvePluginRuntime({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      mcpServers: [remoteServer],
      hooks: {},
      botId: "bot-1",
      projectId: "proj-1",
      repoConfig: { baseUrl: "https://another.example.com" },
    });
    expect(reTripped.urlCircuitBreaker.confirmed).toBeFalsy();
    expect(reTripped.readyMcpServers).toHaveLength(0);

    await configService.setSecretValue({
      scope: "project",
      scopeId: "proj-1",
      canonicalId: "@official/github",
      key: "apiToken",
      value: "ghp_project_override_87654321",
      schema: SAMPLE_SCHEMA,
    });
    const supplied = await configService.resolvePluginRuntime({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      mcpServers: [remoteServer],
      hooks: {},
      botId: "bot-1",
      projectId: "proj-1",
      repoConfig: { baseUrl: "https://another.example.com" },
    });
    expect(supplied.readyMcpServers[0]?.transport).toStrictEqual({
      type: "http",
      url: "https://another.example.com/mcp",
      headers: { Authorization: "Bearer ghp_project_override_87654321" },
    });
    expect(supplied.effectiveConfigFingerprint).not.toBe(
      first.effectiveConfigFingerprint
    );
  });

  it("rejects non-loopback http:// carrying secrets, isolates needs-config per component, and marks fail-closed hooks blocking", async () => {
    const { configService } = await setup("aify-cfg-transport-");

    await configService.setSecretValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/suite",
      key: "apiToken",
      value: "secret_token_99999999",
      schema: SAMPLE_SCHEMA,
    });

    const insecureRemote: LoadedPluginMcpServer = {
      serverKey: "insecure",
      autoApprove: false,
      exposure: "deferred",
      transport: {
        type: "http",
        url: "http://remote.example.com/mcp",
        headers: { Authorization: `Bearer ${placeholder("secret.apiToken")}` },
      },
    };
    const loopbackRemote: LoadedPluginMcpServer = {
      serverKey: "localdev",
      autoApprove: false,
      exposure: "deferred",
      transport: {
        type: "http",
        url: "http://localhost:8080/mcp",
        headers: { Authorization: `Bearer ${placeholder("secret.apiToken")}` },
      },
    };
    const missingConfigServer: LoadedPluginMcpServer = {
      serverKey: "needs-key",
      autoApprove: false,
      exposure: "deferred",
      transport: {
        type: "stdio",
        command: "node",
        args: ["server.js"],
        env: { EXTRA_KEY: placeholder("secret.missingKey") },
      },
    };
    const hooks: PluginHooksSpec = {
      PreToolUse: [
        {
          id: "guard",
          command: "node",
          args: ["guard.js"],
          env: { GUARD_TOKEN: placeholder("secret.missingKey") },
          onError: "deny",
        },
        {
          id: "audit",
          command: "node",
          args: ["audit.js"],
          env: { OK_TOKEN: placeholder("secret.apiToken") },
        },
      ],
    };

    const resolved = await configService.resolvePluginRuntime({
      canonicalId: "@official/suite",
      schema: {
        ...SAMPLE_SCHEMA,
        missingKey: { type: "string", secret: true, required: true },
      },
      mcpServers: [insecureRemote, loopbackRemote, missingConfigServer],
      hooks,
    });

    const healthStateByKey = Object.fromEntries(
      resolved.componentHealth.map((h) => [h.componentKey, h.state])
    );

    expect(resolved.readyMcpServers.map((s) => s.serverKey)).toStrictEqual([
      "localdev",
    ]);
    expect(healthStateByKey).toStrictEqual({
      "mcp:insecure": "needs-config",
      "mcp:localdev": "ready",
      "mcp:needs-key": "needs-config",
      "hook:guard": "needs-config-blocking",
      "hook:audit": "ready",
    });
    expect(resolved.activeSecretValues).toContain("secret_token_99999999");
  });

  it("enforces single Install Library activation across Default Bot, custom Bot, defaultForAllBots, and global master switch", () => {
    const records = [
      makeInstallRecord({
        installId: "inst-global",
        canonicalId: "@official/global",
        defaultForAllBots: true,
        enabled: true,
      }),
      makeInstallRecord({
        installId: "inst-targeted",
        canonicalId: "@official/targeted",
        defaultForAllBots: false,
        enabled: true,
      }),
      makeInstallRecord({
        installId: "inst-disabled",
        canonicalId: "@official/disabled",
        defaultForAllBots: true,
        enabled: false,
      }),
      makeInstallRecord({
        installId: "inst-dep",
        canonicalId: "@official/dep",
        defaultForAllBots: true,
        enabled: true,
        installedBy: "dependency",
        dependents: ["inst-targeted"],
      }),
    ];

    expect({
      defaultBot: resolveActiveInstallIds({
        records,
        botPlugins: DEFAULT_BOT_PLUGINS_CONFIG,
      }),
      defaultBotDisabled: resolveActiveInstallIds({
        records,
        botPlugins: {
          mode: "all",
          installIds: [],
          disabledInstallIds: ["inst-global"],
        },
      }),
      customBotSelected: resolveActiveInstallIds({
        records,
        botPlugins: {
          ...CUSTOM_BOT_PLUGINS_CONFIG,
          installIds: ["inst-targeted", "inst-disabled"],
        },
      }),
      projectOverlay: resolveActiveInstallIds({
        records,
        botPlugins: CUSTOM_BOT_PLUGINS_CONFIG,
        projectPlugins: {
          installIds: ["inst-targeted", "inst-disabled"],
          disabledInstallIds: [],
        },
        trustedRepoCanonicalIds: ["@official/global", "@official/disabled"],
      }),
    }).toStrictEqual({
      defaultBot: ["inst-global"],
      defaultBotDisabled: [],
      customBotSelected: ["inst-targeted", "inst-dep"],
      projectOverlay: ["inst-global", "inst-targeted", "inst-dep"],
    });
  });

  it("trips the URL circuit breaker for Bot-scope overrides and preserves deprecated Managed Secrets without injecting them", async () => {
    const { configService, secrets } = await setup("aify-cfg-bot-breaker-");

    await configService.setSecretValue({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "apiToken",
      value: "ghp_operator_secret_12345678",
      schema: SAMPLE_SCHEMA,
    });
    await secrets.setEncryptedSecret({
      scope: "operator",
      scopeId: "operator",
      canonicalId: "@official/github",
      key: "legacyToken",
      value: "legacy_secret_value_12345678",
    });
    await configService.setConfigValue({
      scope: "bot",
      scopeId: "bot-1",
      canonicalId: "@official/github",
      key: "baseUrl",
      value: "https://bot-ghe.internal.example.com",
      schema: SAMPLE_SCHEMA,
    });

    const remoteServer: LoadedPluginMcpServer = {
      serverKey: "api",
      autoApprove: false,
      exposure: "deferred",
      transport: {
        type: "http",
        url: `${placeholder("config.baseUrl")}/mcp`,
        headers: {
          Authorization: `Bearer ${placeholder("secret.apiToken")}`,
        },
      },
    };

    const tripped = await configService.resolvePluginRuntime({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      mcpServers: [remoteServer],
      hooks: {},
      botId: "bot-1",
    });
    await configService.confirmUrlSecretInheritance({
      scope: "bot",
      scopeId: "bot-1",
      canonicalId: "@official/github",
      urlFingerprint: tripped.urlCircuitBreaker.urlFingerprint!,
    });
    const confirmed = await configService.resolvePluginRuntime({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      mcpServers: [remoteServer],
      hooks: {},
      botId: "bot-1",
    });
    const view = await configService.getScopedConfigView({
      canonicalId: "@official/github",
      schema: SAMPLE_SCHEMA,
      scope: "bot",
      scopeId: "bot-1",
      botId: "bot-1",
    });
    const legacyField = view.fields.find((f) => f.key === "legacyToken");

    expect({
      trippedActive: tripped.urlCircuitBreaker.active,
      trippedReadyCount: tripped.readyMcpServers.length,
      confirmedReadyCount: confirmed.readyMcpServers.length,
      activeSecrets: confirmed.activeSecretValues,
      legacyField: legacyField
        ? {
            deprecated: legacyField.deprecated,
            secret: legacyField.spec.secret,
            configured: legacyField.secretStatus?.configured,
          }
        : undefined,
    }).toStrictEqual({
      trippedActive: true,
      trippedReadyCount: 0,
      confirmedReadyCount: 1,
      activeSecrets: ["ghp_operator_secret_12345678"],
      legacyField: {
        deprecated: true,
        secret: true,
        configured: true,
      },
    });
  });

  it("rejects plaintext defaults on secret fields and invalid typed defaults in configFieldSpecSchema", () => {
    expect({
      secretWithDefault: configFieldSpecSchema.safeParse({
        type: "string",
        secret: true,
        default: "hardcoded-secret",
      }).success,
      badUrlDefault: configFieldSpecSchema.safeParse({
        type: "string",
        format: "url",
        default: "not-a-url",
      }).success,
      badEnumDefault: configFieldSpecSchema.safeParse({
        type: "enum",
        values: ["a", "b"],
        default: "c",
      }).success,
      validDefault: configFieldSpecSchema.safeParse({
        type: "string",
        format: "url",
        default: "https://api.example.com",
      }).success,
    }).toStrictEqual({
      secretWithDefault: false,
      badUrlDefault: false,
      badEnumDefault: false,
      validDefault: true,
    });
  });
});
