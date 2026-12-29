// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type * as ToastModule from "@workspace/ui/components/toast";
import type * as OrpcModule from "@workspace/ui/lib/transport/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  buildManagedMcpRows,
  filterManagedMcpRows,
} from "../src/blocks/capabilities/capabilities-mcp-section";
import {
  buildUnifiedCapabilitySkills,
  filterCapabilitySkills,
} from "../src/blocks/capabilities/capabilities-skills-section";
import {
  CapabilitiesPluginsSection,
  filterInstalledPlugins,
} from "../src/blocks/capabilities/plugins/capabilities-plugins-section";
import { PluginComponentsTab } from "../src/blocks/capabilities/plugins/plugin-components-tab";
import { PluginConfigTab } from "../src/blocks/capabilities/plugins/plugin-config-tab";
import type { PluginOverviewItem } from "../src/blocks/capabilities/plugins/plugin-queries";
import { PluginUninstallDialog } from "../src/blocks/capabilities/plugins/plugin-uninstall-dialog";
import "../src/i18n";

const mocks = vi.hoisted(() => ({
  listPluginsMock: vi.fn<() => Promise<unknown>>(),
  diagnosticsGlobalMock: vi.fn<() => Promise<unknown>>(),
  getSettingsMock: vi.fn<() => Promise<unknown>>(),
  updateSettingsMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  listCapabilityAssignmentsMock: vi.fn<() => Promise<unknown>>(),
  listProjectsMock: vi.fn<() => Promise<unknown>>(),
  inspectTrustMock: vi.fn<() => Promise<unknown>>(),
  setEnabledMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  reloadMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  getConfigMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  setConfigMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  deleteConfigMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  setSecretMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  confirmUrlMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  setComponentEnabledMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  setAllHooksMutedMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  previewUninstallMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  uninstallMock: vi.fn<(input: unknown) => Promise<unknown>>(),
  toastMock: vi.fn<(options: unknown) => void>(),
}));

vi.mock(
  import("@workspace/ui/components/toast"),
  () =>
    ({
      toast: mocks.toastMock,
    }) as unknown as typeof ToastModule
);

vi.mock(
  import("@workspace/ui/lib/transport/orpc"),
  () =>
    ({
      client: {
        bot: {
          listCapabilityAssignments: mocks.listCapabilityAssignmentsMock,
          update: vi.fn<() => Promise<void>>(),
        },
        plugin: {
          list: mocks.listPluginsMock,
          diagnosticsGlobal: mocks.diagnosticsGlobalMock,
          setEnabled: mocks.setEnabledMock,
          reload: mocks.reloadMock,
          reloadAll: vi.fn<() => Promise<void>>(),
          getConfig: mocks.getConfigMock,
          setConfig: mocks.setConfigMock,
          deleteConfig: mocks.deleteConfigMock,
          setSecret: mocks.setSecretMock,
          deleteSecret: vi.fn<() => Promise<void>>(),
          confirmUrlSecretInheritance: mocks.confirmUrlMock,
          setComponentEnabled: mocks.setComponentEnabledMock,
          setAllHooksMuted: mocks.setAllHooksMutedMock,
          previewUninstall: mocks.previewUninstallMock,
          uninstall: mocks.uninstallMock,
          previewRollback: vi.fn<() => Promise<unknown>>().mockResolvedValue({
            installId: "inst-1",
            canonicalId: "@acme/github-suite",
            canRollback: false,
            currentPin: { version: "1.4.0" },
            targetPin: null,
            activeRevision: "rev-140",
            previousRevision: null,
            coordinatedDependencies: [],
            blockers: [],
            restoredDeprecatedConfigKeys: [],
          }),
        },
        project: {
          list: mocks.listProjectsMock,
          inspectTrust: mocks.inspectTrustMock,
        },
        setting: {
          get: mocks.getSettingsMock,
          update: mocks.updateSettingsMock,
        },
      },
    }) as unknown as typeof OrpcModule
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** Set a controlled input value so the React change handler observes it. */
function setReactInputValue(element: HTMLInputElement, value: string): void {
  // Go through the prototype setter so React's instance-level value tracker
  // notices the change and fires onChange (same pattern as provider-model-picker).
  Reflect.set(HTMLInputElement.prototype, "value", value, element);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

async function settleUi(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

async function waitForUi(condition: () => void): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await settleUi();
    try {
      condition();
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`UI condition did not pass: ${String(lastError)}`);
}

const samplePlugin: PluginOverviewItem = {
  record: {
    installId: "inst-1",
    canonicalId: "@acme/github-suite",
    kind: "plugin",
    format: "aify-native",
    source: {
      kind: "registry",
      locator: "https://acme.example.com/r/github-suite.json",
      registryNamespace: "@acme",
    },
    pin: { version: "1.4.0", integrity: "sha256:abc123" },
    activeRevision: "rev-140",
    previousRevision: "rev-130",
    installMode: "managed-copy",
    localPath: null,
    runtimeName: null,
    enabled: true,
    defaultForAllBots: true,
    disabledComponents: [],
    installedBy: "operator",
    dependents: [],
    status: "active",
    errorSummary: null,
    installedAt: 0,
    updatedAt: 0,
  },
  dataDir: "/tmp/plugin-data/inst-1",
  manifest: {
    manifestVersion: 1,
    name: "github-suite",
    version: "1.4.0",
    displayName: "GitHub Suite",
    description: "PR workflows and branch guard.",
  },
  skills: [
    {
      name: "pr-review",
      componentKey: "skill:pr-review",
      disabled: false,
      description: "Review pull requests.",
      location: "/tmp/plugins/inst-1/skills/pr-review/SKILL.md",
    },
  ],
  mcpServers: [
    {
      serverId: "plugin:inst-1:github",
      serverKey: "github",
      componentKey: "mcp:github",
      disabled: false,
      runtimeName: "github-suite-github",
      exposure: "direct",
      recommendedExposure: "direct",
      transportType: "http",
    },
  ],
  hooks: [
    {
      event: "PreToolUse",
      hookKey: "hook:branch-guard",
      id: "branch-guard",
      command: "node ./hooks/guard.mjs",
      scriptPath: "./hooks/guard.mjs",
      onError: "deny",
      isFailClosedGuard: true,
      disabled: false,
    },
  ],
  hookCount: 1,
  warnings: [],
  componentDiagnostics: [],
};

const localRegistrySkillPlugin: PluginOverviewItem = {
  ...samplePlugin,
  record: {
    ...samplePlugin.record,
    installId: "inst-skill",
    canonicalId: "local/my-skill",
    kind: "skill",
    format: "standalone",
    installMode: "local-link",
    localPath: "/tmp/dev/my-skill",
    previousRevision: null,
  },
  manifest: {
    manifestVersion: 1,
    name: "my-skill",
    version: "0.1.0",
    displayName: "My Dev Skill",
  },
  skills: [
    {
      name: "my-skill",
      componentKey: "skill:my-skill",
      disabled: false,
      description: "Standalone local skill.",
      location: "/tmp/dev/my-skill/SKILL.md",
    },
  ],
  mcpServers: [],
  hooks: [],
  hookCount: 0,
};

describe("Capabilities Plugins pure helpers", () => {
  test("filters installed plugins by origin and search text", () => {
    const items = [samplePlugin, localRegistrySkillPlugin];
    expect(filterInstalledPlugins(items, "all", "")).toHaveLength(2);
    expect(
      filterInstalledPlugins(items, "plugin", "").map((p) => p.record.installId)
    ).toStrictEqual(["inst-1"]);
    expect(
      filterInstalledPlugins(items, "registry", "").map(
        (p) => p.record.installId
      )
    ).toStrictEqual(["inst-skill"]);
    expect(
      filterInstalledPlugins(items, "all", "branch guard").map(
        (p) => p.record.installId
      )
    ).toStrictEqual(["inst-1"]);
  });

  test("builds unified four-origin skills and filters registry/plugin origins", () => {
    const unified = buildUnifiedCapabilitySkills(
      [],
      [samplePlugin, localRegistrySkillPlugin],
      []
    );
    expect(unified).toHaveLength(2);
    expect(
      filterCapabilitySkills(unified, "plugin", "").map((s) => s.name)
    ).toStrictEqual(["pr-review"]);
    expect(
      filterCapabilitySkills(unified, "registry", "").map((s) => s.name)
    ).toStrictEqual(["my-skill"]);
  });

  test("builds managed MCP rows from authoritative serverId and exposure", () => {
    const rows = buildManagedMcpRows([samplePlugin]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      serverId: "plugin:inst-1:github",
      exposure: "direct",
      recommendedExposure: "direct",
      origin: "plugin",
    });
    expect(filterManagedMcpRows(rows, "plugin", "github")).toHaveLength(1);
    expect(filterManagedMcpRows(rows, "registry", "")).toHaveLength(0);
  });
});

describe("Capabilities Plugins interactive UI", () => {
  let container: HTMLDivElement | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  let queryClient: QueryClient | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    mocks.listPluginsMock.mockResolvedValue({
      items: [samplePlugin, localRegistrySkillPlugin],
    });
    mocks.diagnosticsGlobalMock.mockResolvedValue({
      view: "global",
      items: [],
      summary: { total: 0, notices: 0, alerts: 0, byCode: {} },
    });
    mocks.getSettingsMock.mockResolvedValue({
      pluginHooksEnabled: true,
      directExposureMcpIds: [],
      mcpServers: [],
    });
    mocks.updateSettingsMock.mockResolvedValue({
      pluginHooksEnabled: false,
    });
    mocks.listCapabilityAssignmentsMock.mockResolvedValue({
      bots: [
        {
          id: "default",
          name: "Aify",
          avatarPath: null,
          skills: { globalMode: "all", globalNames: [] },
          mcp: { globalMode: "all", globalServerIds: [] },
          plugins: { mode: "all", installIds: [], disabledInstallIds: [] },
        },
      ],
    });
    mocks.listProjectsMock.mockResolvedValue({ projects: [] });
    mocks.reloadMock.mockResolvedValue(localRegistrySkillPlugin);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    queryClient?.clear();
    root = undefined;
    container = undefined;
    queryClient = undefined;
  });

  test("toggles global Plugin Hooks kill switch and triggers local-link reload", async () => {
    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <CapabilitiesPluginsSection />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (!container?.textContent?.includes("GitHub Suite")) {
        throw new Error("Plugin rows did not render.");
      }
    });

    expect(container?.textContent).toContain("Local / Dev");

    const killSwitch = container?.querySelector<HTMLElement>(
      '[aria-label="Plugin Hooks"]'
    );
    act(() => {
      killSwitch?.click();
    });
    await waitForUi(() => {
      expect(mocks.updateSettingsMock).toHaveBeenCalledWith({
        pluginHooksEnabled: false,
      });
    });

    const reloadBtn = [...(container?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent?.includes("Reload now")
    );
    act(() => {
      reloadBtn?.click();
    });
    await waitForUi(() => {
      expect(mocks.reloadMock).toHaveBeenCalledWith({
        installId: "inst-skill",
      });
    });
  });

  test("requires confirmation dialog before disabling a fail-closed guard hook", async () => {
    mocks.setComponentEnabledMock.mockResolvedValue(samplePlugin);

    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <PluginComponentsTab plugin={samplePlugin} />
        </QueryClientProvider>
      );
    });

    const guardSwitch = container?.querySelector<HTMLElement>(
      '[aria-label="branch-guard"]'
    );
    act(() => {
      guardSwitch?.click();
    });

    await waitForUi(() => {
      if (
        !document.body.textContent?.includes("Disable fail-closed guard hook?")
      ) {
        throw new Error("Guard hook confirmation dialog did not open.");
      }
    });
    expect(mocks.setComponentEnabledMock).not.toHaveBeenCalled();

    const confirmBtn = [...document.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Disable anyway"
    );
    act(() => {
      confirmBtn?.click();
    });

    await waitForUi(() => {
      expect(mocks.setComponentEnabledMock).toHaveBeenCalledWith({
        installId: "inst-1",
        componentKey: "hook:branch-guard",
        enabled: false,
        confirmGuardHook: true,
      });
    });
  });

  test("renders URL-override secret breaker warning and confirms inherited secrets", async () => {
    mocks.getConfigMock.mockResolvedValue({
      canonicalId: "@acme/github-suite",
      scope: "project",
      scopeId: "proj-1",
      fields: [
        {
          key: "apiBaseUrl",
          spec: { type: "string", format: "url", title: "API Base URL" },
          deprecated: false,
          effectiveValue: "https://ghe.internal",
          localValue: "https://ghe.internal",
          valueOrigin: "project-local",
        },
        {
          key: "GITHUB_TOKEN",
          spec: { type: "string", secret: true, title: "GitHub Token" },
          deprecated: false,
          valueOrigin: "unset",
          secretStatus: {
            configured: false,
            mode: "unset",
            blockedByUrlOverride: true,
            overridingUrlKeys: ["apiBaseUrl"],
          },
        },
      ],
      urlCircuitBreaker: {
        active: true,
        confirmed: false,
        overridingScope: "project",
        overridingKeys: ["apiBaseUrl"],
        urlFingerprint: "fp-url-1",
      },
      componentHealth: [],
      warnings: [],
    });
    mocks.confirmUrlMock.mockResolvedValue({ confirmed: true });

    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <PluginConfigTab
            botId="default"
            bots={[{ id: "default", name: "Aify" }]}
            onBotIdChange={vi.fn<() => void>()}
            onProjectIdChange={vi.fn<() => void>()}
            onScopeChange={vi.fn<() => void>()}
            plugin={samplePlugin}
            projectId="proj-1"
            projects={[{ id: "proj-1", name: "aify-zero" }]}
            scope="project"
          />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (
        !container?.textContent?.includes(
          "URL override paused secret inheritance"
        )
      ) {
        throw new Error("URL circuit breaker warning did not render.");
      }
    });

    const allowBtn = [...(container?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent?.includes("Allow inherited secrets")
    );
    act(() => {
      allowBtn?.click();
    });

    await waitForUi(() => {
      expect(mocks.confirmUrlMock).toHaveBeenCalledWith({
        installId: "inst-1",
        scope: "project",
        scopeId: "proj-1",
        urlFingerprint: "fp-url-1",
      });
    });
  });

  test("pre-checks orphan dependencies on uninstall and forwards deleteData flag", async () => {
    mocks.previewUninstallMock.mockResolvedValue({
      installId: "inst-1",
      canonicalId: "@acme/github-suite",
      blockedBy: [],
      cleanupCandidates: [
        {
          installId: "inst-dep-1",
          canonicalId: "@mcp/linear",
          kind: "mcp-server",
        },
      ],
    });
    mocks.uninstallMock.mockResolvedValue({
      installId: "inst-1",
      deleted: true,
      deletedIds: ["inst-1", "inst-dep-1"],
      updatedDependentIds: [],
    });

    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <PluginUninstallDialog
            onOpenChange={vi.fn<() => void>()}
            open
            plugin={samplePlugin}
          />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      if (!document.body.textContent?.includes("@mcp/linear")) {
        throw new Error("Uninstall cleanup candidates did not render.");
      }
    });

    const confirmBtn = [...document.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Uninstall"
    );
    act(() => {
      confirmBtn?.click();
    });

    await waitForUi(() => {
      expect(mocks.uninstallMock).toHaveBeenCalledWith({
        installId: "inst-1",
        cleanupDependencyIds: ["inst-dep-1"],
        deleteData: false,
      });
    });
  });

  test("saves a repository-local secret by canonicalId without echoing plaintext", async () => {
    mocks.getConfigMock.mockResolvedValue({
      scope: "project",
      scopeId: "proj-1",
      canonicalId: "repo/local-guard",
      botId: null,
      projectId: "proj-1",
      fields: [
        {
          key: "apiBaseUrl",
          spec: { type: "string", format: "url", title: "API Base URL" },
          deprecated: false,
          effectiveValue: "https://api.example.com",
          localValue: null,
          valueOrigin: "default",
        },
        {
          key: "API_SECRET",
          spec: {
            type: "string",
            secret: true,
            required: true,
            title: "API Secret",
          },
          deprecated: false,
          valueOrigin: "unset",
          secretStatus: { configured: false, mode: "unset" },
        },
      ],
      componentHealth: [],
      warnings: [],
    });
    const secretPlaintext = "repo-local-secret-9988";
    mocks.setSecretMock.mockResolvedValue({
      key: "API_SECRET",
      status: { configured: true, mode: "encrypted" },
    });

    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <PluginConfigTab
            botId={undefined}
            bots={[]}
            canonicalId="repo/local-guard"
            onBotIdChange={vi.fn<() => void>()}
            onProjectIdChange={vi.fn<() => void>()}
            onScopeChange={vi.fn<() => void>()}
            plugin={samplePlugin}
            projectId="proj-1"
            projects={[{ id: "proj-1", name: "aify-zero" }]}
            scope="project"
          />
        </QueryClientProvider>
      );
    });

    await waitForUi(() => {
      expect(mocks.getConfigMock).toHaveBeenCalledWith({
        canonicalId: "repo/local-guard",
        scope: "project",
        scopeId: "proj-1",
      });
      if (!document.body.textContent?.includes("API Secret")) {
        throw new Error(
          "Repository-local config did not render: " +
            JSON.stringify(document.body.textContent?.slice(-600))
        );
      }
    });

    const configureBtn = [...document.body.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Configure"
    );
    expect(configureBtn).toBeDefined();
    act(() => {
      configureBtn?.click();
    });
    await settleUi();

    const inputElement = document.querySelector<HTMLInputElement>(
      'input[aria-label="API Secret"]'
    );
    expect(inputElement).not.toBeNull();
    expect(inputElement?.type).toBe("password");
    if (inputElement === null) {
      return;
    }
    act(() => {
      setReactInputValue(inputElement, secretPlaintext);
    });
    await settleUi();

    const saveBtn = [...document.body.querySelectorAll("button")].find(
      (btn) => btn.textContent?.trim() === "Save"
    );
    expect(saveBtn).toBeDefined();
    act(() => {
      saveBtn?.click();
    });
    await waitForUi(() => {
      expect(mocks.setSecretMock).toHaveBeenCalledWith({
        canonicalId: "repo/local-guard",
        key: "API_SECRET",
        mode: "encrypted",
        scope: "project",
        scopeId: "proj-1",
        value: secretPlaintext,
      });
    });
    expect(document.body.textContent).not.toContain(secretPlaintext);
  });
});
