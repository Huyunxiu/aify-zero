import type {
  CapabilityScope,
  ConfigFieldSpec,
  ConfigFieldValue,
  PluginDiagnosticItem,
  PluginRollbackPreview,
} from "@workspace/shared/plugin";
import type {
  PluginOverviewItem,
  PluginScopedConfigView,
} from "@workspace/ui/blocks/capabilities/plugins/plugin-queries";

const CANONICAL_ID = "@acme/word";
const INSTALL_ID = "inst-word-01";

const BASE_FIELDS: readonly {
  readonly key: string;
  readonly spec: ConfigFieldSpec;
}[] = [
  {
    key: "outputDir",
    spec: {
      type: "string",
      format: "directory",
      title: "默认保存目录",
      description: "保存新 DOCX 文件的目录。",
      default: "~/Documents/Word",
    },
  },
  {
    key: "keepRevisions",
    spec: {
      type: "boolean",
      title: "保留修订记录",
      description: "编辑文件时保留批注和修订记录。",
      default: true,
    },
  },
  {
    key: "templateDir",
    spec: {
      type: "string",
      format: "directory",
      title: "模板目录",
      description: "读取本地模板的目录。",
      default: "~/Documents/Word/Templates",
    },
  },
  {
    key: "requestTimeout",
    spec: {
      type: "number",
      title: "请求超时（秒）",
      description: "等待本地文档引擎的超时时间。",
      default: 30,
    },
  },
  {
    key: "OFFICE_TOKEN",
    spec: {
      type: "string",
      secret: true,
      required: true,
      title: "Office Gateway Token",
      description: "访问本地文档网关所需的密钥。",
    },
  },
];

type LocalConfigValues = Record<string, ConfigFieldValue>;
type LocalSecret = {
  readonly envVarName?: string;
  readonly mode: "encrypted" | "env";
};

const localValues: Record<string, LocalConfigValues> = {
  operator: {
    outputDir: "~/Documents/Word",
    requestTimeout: 45,
  },
  "bot:bot-aify": {
    outputDir: "~/Documents/Word/Review",
  },
  "project:proj-web": {
    keepRevisions: false,
  },
};

const localSecrets: Record<string, Record<string, LocalSecret>> = {
  operator: {
    OFFICE_TOKEN: { mode: "encrypted" },
  },
};

const scopeKey = (scope: CapabilityScope, scopeId: string): string =>
  scope === "operator" ? "operator" : `${scope}:${scopeId}`;

const normalizeScopeId = (
  scope: CapabilityScope,
  scopeId: string | undefined
): string => {
  if (scope === "operator") {
    return "operator";
  }
  if (scopeId && scopeId.length > 0) {
    return scopeId;
  }
  return scope === "bot" ? "bot-aify" : "proj-web";
};

const buildConfigView = (
  scope: CapabilityScope,
  rawScopeId: string | undefined
): PluginScopedConfigView => {
  const scopeId = normalizeScopeId(scope, rawScopeId);
  const key = scopeKey(scope, scopeId);
  const scopedValues = localValues[key] ?? {};
  const operatorValues = localValues.operator ?? {};
  const scopedSecrets = localSecrets[key] ?? {};
  const operatorSecrets = localSecrets.operator ?? {};

  const fields = BASE_FIELDS.map(({ key: fieldKey, spec }) => {
    if (spec.secret === true) {
      const localSecret = scopedSecrets[fieldKey];
      if (localSecret) {
        return {
          deprecated: false,
          key: fieldKey,
          secretStatus: {
            configured: true,
            mode: localSecret.mode,
            ...(localSecret.envVarName === undefined
              ? {}
              : { envVarName: localSecret.envVarName }),
            sourceScope: scope,
          },
          spec,
          valueOrigin: "unset" as const,
        };
      }

      const inheritedSecret =
        scope === "operator" ? undefined : operatorSecrets[fieldKey];
      if (inheritedSecret) {
        return {
          deprecated: false,
          key: fieldKey,
          secretStatus: {
            configured: true,
            mode: inheritedSecret.mode,
            ...(inheritedSecret.envVarName === undefined
              ? {}
              : { envVarName: inheritedSecret.envVarName }),
            sourceScope: "operator" as const,
            inheritedFrom: "operator" as const,
          },
          spec,
          valueOrigin: "unset" as const,
        };
      }

      return {
        deprecated: false,
        key: fieldKey,
        secretStatus: { configured: false, mode: "unset" as const },
        spec,
        valueOrigin: "unset" as const,
      };
    }

    const localValue = scopedValues[fieldKey];
    if (localValue !== undefined) {
      return {
        deprecated: false,
        effectiveValue: localValue,
        key: fieldKey,
        localValue,
        spec,
        valueOrigin:
          scope === "operator"
            ? ("operator" as const)
            : scope === "project"
              ? ("project-local" as const)
              : ("bot" as const),
      };
    }

    if (scope !== "operator") {
      const operatorValue = operatorValues[fieldKey];
      if (operatorValue !== undefined) {
        return {
          deprecated: false,
          effectiveValue: operatorValue,
          key: fieldKey,
          spec,
          valueOrigin: "operator" as const,
        };
      }
    }

    if (spec.default !== undefined) {
      return {
        deprecated: false,
        effectiveValue: spec.default,
        key: fieldKey,
        spec,
        valueOrigin: "default" as const,
      };
    }

    return {
      deprecated: false,
      key: fieldKey,
      spec,
      valueOrigin: "unset" as const,
    };
  });

  return {
    canonicalId: CANONICAL_ID,
    componentHealth: [],
    fields,
    scope,
    scopeId,
    urlCircuitBreaker: {
      active: false,
      confirmed: false,
      overridingKeys: [],
    },
    warnings: [],
  };
};

const createWordPlugin = (): PluginOverviewItem => ({
  componentDiagnostics: [],
  dataDir: "~/.aify-zero/plugin-data/inst-word-01",
  hookCount: 3,
  hooks: [
    {
      command: "node ./hooks/check-docx.mjs",
      disabled: false,
      event: "PreToolUse",
      hookKey: "hook:check-docx",
      id: "check-docx",
      isFailClosedGuard: true,
      onError: "deny",
      scriptPath: "./hooks/check-docx.mjs",
    },
    {
      command: "node ./hooks/check-range.mjs",
      disabled: false,
      event: "PreToolUse",
      hookKey: "hook:check-range",
      id: "check-range",
      isFailClosedGuard: true,
      onError: "deny",
      scriptPath: "./hooks/check-range.mjs",
    },
    {
      command: "node ./hooks/read-back.mjs",
      disabled: false,
      event: "PostToolUse",
      hookKey: "hook:read-back",
      id: "read-back",
      isFailClosedGuard: false,
      onError: "continue",
      scriptPath: "./hooks/read-back.mjs",
    },
  ],
  manifest: {
    description: "A local Word document plugin for DOCX files.",
    displayName: "Word",
    manifestVersion: 1,
    name: "word",
    templates: {
      bots: [{ name: "Word Editor" }],
    },
    themes: [
      {
        displayName: "Word Paper",
        file: "./themes/word-paper.css",
        id: "word-paper",
        modes: ["light", "dark"],
      },
    ],
    ui: {
      pages: [
        {
          entry: "./ui/preview.html",
          id: "word-preview",
          title: "Word Preview",
          trust: "plugin",
        },
      ],
    },
    version: "0.4.3",
  },
  mcpServers: [
    {
      componentKey: "mcp:office-docx",
      disabled: false,
      exposure: "deferred",
      recommendedExposure: "direct",
      runtimeName: "office-docx",
      serverId: "plugin:inst-word-01:office-docx",
      serverKey: "office-docx",
      transportType: "http",
    },
    {
      componentKey: "mcp:office-templates",
      disabled: false,
      exposure: "deferred",
      recommendedExposure: "direct",
      runtimeName: "office-templates",
      serverId: "plugin:inst-word-01:office-templates",
      serverKey: "office-templates",
      transportType: "http",
    },
    {
      componentKey: "mcp:office-metadata",
      disabled: false,
      exposure: "deferred",
      recommendedExposure: "direct",
      runtimeName: "office-metadata",
      serverId: "plugin:inst-word-01:office-metadata",
      serverKey: "office-metadata",
      transportType: "http",
    },
  ],
  record: {
    activeRevision: "rev-043",
    canonicalId: CANONICAL_ID,
    defaultForAllBots: false,
    dependents: [],
    disabledComponents: [],
    enabled: true,
    errorSummary: null,
    format: "aify-native",
    installId: INSTALL_ID,
    installMode: "managed-copy",
    installedAt: 0,
    installedBy: "operator",
    kind: "plugin",
    localPath: null,
    pin: { integrity: "sha256:word-043", version: "0.4.3" },
    previousRevision: "rev-041",
    runtimeName: null,
    source: {
      kind: "registry",
      locator: "https://acme.example.com/r/word.json",
      registryNamespace: "@acme",
    },
    status: "active",
    updatedAt: 0,
  },
  skills: [
    {
      componentKey: "skill:docx",
      description:
        "对本机 DOCX 报告、方案和已有文档，先读取目标段落、表格及相关审阅信息，再插入正文、重写明确范围或调整格式。",
      disabled: false,
      location: "/plugins/inst-word-01/rev-043/skills/docx/SKILL.md",
      name: "docx",
    },
    {
      componentKey: "skill:docx-review",
      description: "读取批注与修订，汇总待处理问题，不改动正文。",
      disabled: false,
      location: "/plugins/inst-word-01/rev-043/skills/docx-review/SKILL.md",
      name: "docx-review",
    },
    {
      componentKey: "skill:docx-table",
      description: "整理表格表头与列宽，插入行前先确认选区。",
      disabled: false,
      location: "/plugins/inst-word-01/rev-043/skills/docx-table/SKILL.md",
      name: "docx-table",
    },
  ],
  warnings: [],
});

let plugin = createWordPlugin();

const pluginListeners = new Set<() => void>();

const notifyPlugin = (): void => {
  for (const listener of pluginListeners) {
    listener();
  }
};

const setPlugin = (next: PluginOverviewItem): void => {
  plugin = next;
  notifyPlugin();
};

export const getPrototypePlugin = (): PluginOverviewItem => plugin;

export const subscribePrototypePlugin = (
  listener: () => void
): (() => void) => {
  pluginListeners.add(listener);
  return () => {
    pluginListeners.delete(listener);
  };
};

export const setPrototypePluginEnabled = (enabled: boolean): void => {
  setPlugin({
    ...plugin,
    record: { ...plugin.record, enabled },
  });
};

export const setPrototypePluginVersion = (version: string): void => {
  setPlugin({
    ...plugin,
    manifest: plugin.manifest ? { ...plugin.manifest, version } : null,
    record: {
      ...plugin.record,
      pin: { ...plugin.record.pin, version },
    },
  });
};

let rollbackPreview: PluginRollbackPreview = {
  activeRevision: "rev-043",
  blockers: [],
  canRollback: true,
  canonicalId: CANONICAL_ID,
  coordinatedDependencies: [
    {
      canonicalId: "@acme/word-templates",
      currentPin: { integrity: "sha256:tpl-020", version: "0.2.0" },
      installId: "inst-word-templates-01",
      previousRevision: "rev-019",
      targetPin: { integrity: "sha256:tpl-019", version: "0.1.9" },
    },
  ],
  currentPin: { integrity: "sha256:word-043", version: "0.4.3" },
  installId: INSTALL_ID,
  previousRevision: "rev-041",
  restoredDeprecatedConfigKeys: ["legacyFolder"],
  targetPin: { integrity: "sha256:word-041", version: "0.4.1" },
};

const globalDiagnostics: readonly PluginDiagnosticItem[] = [
  {
    actions: [
      {
        canonicalId: CANONICAL_ID,
        installId: INSTALL_ID,
        kind: "open-config",
        label: "Configure plugin",
        scope: "operator",
        scopeId: "operator",
      },
    ],
    canonicalId: CANONICAL_ID,
    code: "needs-config",
    componentKey: "mcp:office-templates",
    componentType: "mcp",
    id: "diag-word-template-config",
    installId: INSTALL_ID,
    message: "Set the template directory before office-templates can start.",
    scope: "operator",
    severity: "alert",
    title: 'MCP Server "office-templates" needs configuration',
  },
  {
    actions: [
      {
        canonicalId: CANONICAL_ID,
        installId: INSTALL_ID,
        kind: "rollback",
        label: "Rollback plugin",
      },
      {
        kind: "retry-mcp",
        label: 'Retry MCP Server "office-metadata"',
        serverId: "plugin:inst-word-01:office-metadata",
      },
    ],
    canonicalId: CANONICAL_ID,
    code: "circuit-open",
    componentKey: "mcp:office-metadata",
    componentType: "mcp",
    id: "diag-word-circuit",
    installId: INSTALL_ID,
    message:
      "The server failed to start 3 times and is paused for this configuration fingerprint.",
    scope: "operator",
    severity: "alert",
    title: 'MCP Server "office-metadata" circuit breaker is open',
  },
  {
    actions: [],
    canonicalId: CANONICAL_ID,
    code: "disambiguated",
    componentKey: "skill:docx",
    componentType: "skill",
    details: { originalName: "docx", resolvedName: "docx" },
    id: "diag-word-disambiguated",
    installId: INSTALL_ID,
    message:
      "A local skill has the same name as a host skill; the local version is kept.",
    scope: "operator",
    severity: "notice",
    title: "Skill name conflict handled",
  },
];

const contextDiagnostics: readonly PluginDiagnosticItem[] = [
  {
    actions: [],
    canonicalId: CANONICAL_ID,
    code: "needs-config",
    id: "diag-word-context",
    installId: INSTALL_ID,
    message:
      "The output directory and gateway token are inherited from Operator.",
    scope: "bot",
    severity: "notice",
    title: "This Bot uses inherited configuration",
  },
];

export const PROTOTYPE_PLUGIN_GLOBAL_DIAGNOSTICS = globalDiagnostics;
export const PROTOTYPE_PLUGIN_CONTEXT_DIAGNOSTICS = contextDiagnostics;

const emptyPayload = (): Record<string, unknown> => ({});

const readScope = (payload: Record<string, unknown>): CapabilityScope =>
  payload.scope === "bot" || payload.scope === "project"
    ? payload.scope
    : "operator";

const readString = (
  payload: Record<string, unknown>,
  key: string
): string | undefined =>
  typeof payload[key] === "string" ? payload[key] : undefined;

const readBoolean = (
  payload: Record<string, unknown>,
  key: string
): boolean | undefined =>
  typeof payload[key] === "boolean" ? payload[key] : undefined;

const handlePluginMutation = (
  path: string,
  payload: Record<string, unknown>
): unknown => {
  switch (path) {
    case "getConfig": {
      return buildConfigView(
        readScope(payload),
        readString(payload, "scopeId")
      );
    }
    case "previewRollback": {
      return structuredClone(rollbackPreview);
    }
    case "verifyIntegrity": {
      return { intact: true };
    }
    case "list": {
      return { items: [plugin] };
    }
    case "get": {
      return plugin;
    }
    case "setEnabled": {
      const enabled = readBoolean(payload, "enabled");
      if (enabled !== undefined) {
        setPrototypePluginEnabled(enabled);
      }
      return null;
    }
    case "setConfig": {
      const scope = readScope(payload);
      const scopeId = normalizeScopeId(scope, readString(payload, "scopeId"));
      const key = readString(payload, "key");
      const value = payload.value as ConfigFieldValue;
      if (key !== undefined && value !== undefined) {
        const scopeStorageKey = scopeKey(scope, scopeId);
        localValues[scopeStorageKey] = {
          ...localValues[scopeStorageKey],
          [key]: value,
        };
      }
      return null;
    }
    case "deleteConfig": {
      const scope = readScope(payload);
      const scopeId = normalizeScopeId(scope, readString(payload, "scopeId"));
      const key = readString(payload, "key");
      if (key !== undefined) {
        const scopeStorageKey = scopeKey(scope, scopeId);
        const current = localValues[scopeStorageKey];
        if (current !== undefined) {
          localValues[scopeStorageKey] = Object.fromEntries(
            Object.entries(current).filter(([entryKey]) => entryKey !== key)
          );
        }
      }
      return null;
    }
    case "setSecret": {
      const scope = readScope(payload);
      const scopeId = normalizeScopeId(scope, readString(payload, "scopeId"));
      const key = readString(payload, "key");
      const mode = payload.mode === "env" ? "env" : "encrypted";
      const envVarName = readString(payload, "envVarName");
      if (key !== undefined) {
        const scopeStorageKey = scopeKey(scope, scopeId);
        localSecrets[scopeStorageKey] = {
          ...localSecrets[scopeStorageKey],
          [key]: {
            mode,
            ...(mode === "env" && envVarName !== undefined
              ? { envVarName }
              : {}),
          },
        };
      }
      return null;
    }
    case "deleteSecret": {
      const scope = readScope(payload);
      const scopeId = normalizeScopeId(scope, readString(payload, "scopeId"));
      const key = readString(payload, "key");
      if (key !== undefined) {
        const scopeStorageKey = scopeKey(scope, scopeId);
        const current = localSecrets[scopeStorageKey];
        if (current !== undefined) {
          localSecrets[scopeStorageKey] = Object.fromEntries(
            Object.entries(current).filter(([entryKey]) => entryKey !== key)
          );
        }
      }
      return null;
    }
    case "setComponentEnabled": {
      const componentKey = readString(payload, "componentKey");
      const enabled = readBoolean(payload, "enabled");
      if (componentKey === undefined || enabled === undefined) {
        return null;
      }
      const disabledComponents = new Set(plugin.record.disabledComponents);
      if (enabled) {
        disabledComponents.delete(componentKey);
      } else {
        disabledComponents.add(componentKey);
      }
      setPlugin({
        ...plugin,
        hooks: plugin.hooks.map((hook) =>
          hook.hookKey === componentKey ? { ...hook, disabled: !enabled } : hook
        ),
        mcpServers: plugin.mcpServers.map((server) =>
          server.componentKey === componentKey
            ? { ...server, disabled: !enabled }
            : server
        ),
        record: {
          ...plugin.record,
          disabledComponents: [...disabledComponents],
        },
        skills: plugin.skills.map((skill) =>
          skill.componentKey === componentKey
            ? { ...skill, disabled: !enabled }
            : skill
        ),
      });
      return null;
    }
    case "setAllHooksMuted": {
      const muted = readBoolean(payload, "muted");
      if (muted === undefined) {
        return null;
      }
      const disabledComponents = new Set(plugin.record.disabledComponents);
      for (const hook of plugin.hooks) {
        if (muted) {
          disabledComponents.add(hook.hookKey);
        } else {
          disabledComponents.delete(hook.hookKey);
        }
      }
      setPlugin({
        ...plugin,
        hooks: plugin.hooks.map((hook) => ({ ...hook, disabled: muted })),
        record: {
          ...plugin.record,
          disabledComponents: [...disabledComponents],
        },
      });
      return null;
    }
    case "rollback": {
      const targetVersion = rollbackPreview.targetPin?.version;
      const targetRevision = rollbackPreview.previousRevision;
      setPlugin({
        ...plugin,
        manifest:
          plugin.manifest && targetVersion
            ? { ...plugin.manifest, version: targetVersion }
            : plugin.manifest,
        record: {
          ...plugin.record,
          activeRevision: targetRevision ?? plugin.record.activeRevision,
          pin: {
            ...plugin.record.pin,
            ...(targetVersion ? { version: targetVersion } : {}),
          },
          previousRevision: null,
        },
      });
      rollbackPreview = {
        ...rollbackPreview,
        activeRevision: targetRevision ?? rollbackPreview.activeRevision,
        blockers: [
          {
            blockingPlugins: [],
            reason: "No previous healthy Install Revision is stored on disk.",
          },
        ],
        canRollback: false,
        coordinatedDependencies: [],
        previousRevision: null,
        targetPin: null,
      };
      return null;
    }
    case "repairFromPin":
    case "reload":
    case "reloadAll":
    case "confirmUrlSecretInheritance":
    case "setRuntimeName": {
      return null;
    }
    default: {
      return null;
    }
  }
};

let installed = false;
let active = false;

export const setPrototypePluginMockActive = (enabled: boolean): void => {
  active = enabled;
};

export const installPrototypePluginFetch = (): void => {
  if (installed || typeof window === "undefined") {
    return;
  }
  installed = true;

  const originalFetch = window.fetch;

  window.fetch = async (input, init) => {
    if (!active) {
      return await originalFetch(input, init);
    }

    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname;

    if (
      path === "/api/rpc/mcp/retry" ||
      path === "/api/rpc/skill/setGlobalEnabled"
    ) {
      return Response.json({ json: null });
    }

    if (!path.startsWith("/api/rpc/plugin/")) {
      return await originalFetch(input, init);
    }

    const operation = path.slice("/api/rpc/plugin/".length);
    let payload: Record<string, unknown> = emptyPayload();

    try {
      const raw = await request.clone().text();
      if (raw.length > 0) {
        const envelope = JSON.parse(raw) as { json?: unknown };
        if (
          typeof envelope.json === "object" &&
          envelope.json !== null &&
          !Array.isArray(envelope.json)
        ) {
          payload = envelope.json as Record<string, unknown>;
        }
      }
    } catch {
      // A prototype response needs no parsed input when the body is empty.
    }

    return Response.json({
      json: handlePluginMutation(operation, payload),
    });
  };
};
