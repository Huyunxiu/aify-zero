# Unified Plugin System — Phase 1 Implementation Spec

This specification consolidates all settled architecture decisions, domain terms, security
boundaries, and validated UI prototypes from the
[Plugin System Architecture & Phase 1 Design Map](https://linear.app/aify0/issue/AIFY0-292/插件系统架构与一期设计地图)
(`AIFY0-292`). It is the authoritative handoff document for breaking Phase 1 into implementation
tickets and locking the Phase 2 extension seams.

Related architecture records:

- [ADR-0089: Unified plugin system architecture](../adr/0089-unified-plugin-system-architecture.md)
- [ADR-0087: Capabilities Page separates capability kind from origin](../adr/0087-capabilities-hub-separates-kind-from-origin.md)
- [ADR-0067: Declarative CSS themes, `--aify-*` tokens, and `data-part` UI hooks](../adr/0067-declarative-css-themes-and-ui-parts.md)
- [ADR-0071: Interactive artifacts use versioned local runtime assets and built-in skills](../adr/0071-interactive-artifacts-use-versioned-local-runtime-assets-and-builtin-skills.md)
- [ADR-0047: One MCP host owns connections and credentials](../adr/0047-one-mcp-host-owns-connections-and-credentials.md)
- [ADR-0031: Automation owns recurring work](../adr/0031-automation-owns-recurring-work.md)

---

## 1. Scope & Architecture Boundaries

### 1.1 Phase 1 Deliverables

1. Unified **Plugin** base (`aify-plugin.json` v1 native **Plugin Manifest** + lossless
   `agent-plugins.org` `1.0.0`/`1.1.0` compatibility adapter) and read-only **Install Record** /
   immutable **Install Revision** ledger.
2. Multi-source **Registry** abstraction (four adapter classes), standalone **Registry Items**
   (`skill`, `mcp-server`), `registryDependencies` shared installs, and `local-link` development
   hot reload.
3. Sandboxed **Plugin Hook** execution (`PluginHookExtension` bridging five lifecycle events),
   forced `deferred` **Tool Catalog** disclosure, and monotonic **Approval Policy** enforcement.
4. Host-managed flat `config` forms, encrypted **Managed Secrets** (AES-256-GCM + AAD and local
   environment variable binding), three-tier **Capability Scope** (`operator` / `bot` / `project`),
   fingerprint-isolated `McpHost` connections, and **Workspace Trust** (`primaryDir/.aify-zero/plugins.json`).
5. Cross-origin and cross-scope conflict resolution, two-severity global/session diagnostics,
   atomic upgrades with lease-safe lazy GC, two-slot offline rollback, `quarantined` integrity
   isolation, and circuit breakers.
6. Phase 1 **Capabilities Page** (`Plugins` section + `Drawer` configuration, component toggles,
   and diagnostics/rollback UI, validated in `prototype/aify0-304-plugin-ui`).

### 1.2 Phase 2 Seams Locked Here (Not Implemented in Phase 1)

- External **Themes** (token-only `--aify-*` CSS recompiled by host, `Operator`-global only,
  zero-FOUC `localStorage` cache).
- **Bot Templates** and **Automation Templates** (in-package Markdown + YAML frontmatter and
  isomorphic registry JSON, one-time copy import with `templateProvenance` diff updates).
- **Plugin Views** and **Sandbox Proxy** (unified SEP-1865 `2026-01-26` JSON-RPC bridge for MCP
  Apps `ui://` and bundled `./ui/`, `Framed + Dock` in-transcript cards, `Session Panel` tabs, and
  `operator`-scoped standalone main-pane `ui.pages` in a dedicated collapsible sidebar section).
- Bot in-chat store discovery (`Registry.discover()` stays secret-transparent in Phase 1 so Phase 2
  can wrap it with an **Operator**-confirmed installation card).

### 1.3 Out of Scope

- Third-party kernel **Extensions**, custom `Memory Adapter`, `Sandbox Adapter`, model
  **Providers**, external IM channels, or an Extension Host process (`hostModules` is reserved in
  `aify-plugin.json` and skipped with a warning in Phase 1).
- Eject / Copy-to-Local for managed **Plugins** or **Registry Items** (users override a managed
  **Skill** by authoring a local `host` **Skill** of the same name).
- `headersHelper` arbitrary shell command authentication for private registries.
- Unsolicited injection into the session list, startup auto-opened plugin pages, third-party
  `/settings` iframes, and external `[data-part]` CSS selectors.

---

## 2. Unified `Plugin Manifest` & `Install Record` Ledger

### 2.1 Format Precedence & Compatibility Adapter

1. If `aify-plugin.json` exists at the package root, load as `format: "aify-native"`. Ignore any
   sibling `plugin.json` kept for other clients. When `aify-plugin.json` omits `skills`, `mcp`, or
   `hooks`, auto-discover sibling `./skills/*/SKILL.md`, `./mcp.json`, and `./hooks.json` so
   dual-manifest repositories avoid duplication.
2. Otherwise, if `plugin.json` exists, load via the lossless `agent-plugins.org` (`1.0.0`/`1.1.0`)
   compatibility adapter (`format: "agent-plugins"`), normalizing `plugin.json`, `skills/`,
   `mcp.json`, and `hooks.json` into the single internal `PluginManifest` type. Schema validation
   must run offline against bundled schemas selected by `$schema` (never fetch remote schemas at
   load time).

### 2.2 Path Containment & Directory Rules

- Skills auto-scan direct child directories only: `./skills/<skill-name>/SKILL.md` (non-recursive).
- Every package-relative reference (`./mcp.json`, `./hooks.json`, `./themes/*.css`, `./ui/...`,
  `./templates/...`, avatar files) must start with `./`.
- After symlink resolution, `realpath(target)` must sit strictly inside `realpath(pluginRoot)`.
  Reject escaping symlinks and directory junctions.
- Exception matching `agent-plugins.org`: `stdio` MCP `cwd` may reference `${PLUGIN_DATA}`.

### 2.3 `aify-plugin.json` Top-Level Schema (`manifestVersion: 1`)

```ts
type AifyPluginManifestV1 = {
  manifestVersion: 1;
  name: string; // 1–64 chars, /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/, no "--" or ".."
  version: string; // SemVer
  displayName?: string;
  description?: string;
  author?: { name: string; email?: string; url?: string };
  license?: string;
  homepage?: string;
  repository?: string;
  keywords?: string[];
  minHostVersion?: string;

  // Phase 1 active capabilities
  skills?: string | string[]; // default "./skills"
  mcp?: string | Record<string, PluginMcpServerSpec>; // "./mcp.json" or inline
  hooks?: string | PluginHooksSpec; // "./hooks.json" or inline
  config?: Record<string, ConfigFieldSpec>; // flat schema subset (§5.1)
  registryDependencies?: Record<string, string>; // canonicalId -> SemVer range or pin

  // Phase 2 reserved seams (parsed and path-checked in Phase 1; rendered in Phase 2)
  themes?: ThemeDeclaration[];
  ui?: {
    toolViews?: ToolViewDeclaration[];
    panelTabs?: PanelTabDeclaration[];
    pages?: PageDeclaration[];
  };
  templates?: {
    bots?: (string | BotTemplateSpec)[];
    automations?: (string | AutomationTemplateSpec)[];
  };

  // Future reserved (warn & skip in Phase 1)
  hostModules?: unknown;
};
```

### 2.4 Forward Compatibility & Fault Isolation

- `manifestVersion > 1` or `minHostVersion > currentHostVersion`: reject the whole package and
  prompt to upgrade Aify Zero.
- Unknown top-level keys under `manifestVersion: 1`: log a warning and ignore.
- Phase 1 install guard: if a package declares only `hostModules` and/or Phase 2 fields
  (`themes`, `ui`, `templates`) with zero Phase 1 runnable capabilities (`skills`, `mcp`, `hooks`,
  or Phase 1 `registryDependencies`), block installation and explain why. Mixed packages install
  and run their Phase 1 capabilities with a quiet notice on the **Capabilities Page**.
- Single-component isolation: a malformed **Skill**, **MCP Server**, or **Plugin Hook** degrades
  individually without disabling healthy sibling components in the same **Plugin**.

### 2.5 Three-Way Physical Separation & `Install Record`

1. **Immutable package revision directory** (read-only):
   `~/.aify-zero/plugins/<installId>/<revision>/` for `managed-copy`, or the absolute local path
   for `local-link`.
2. **Persistent runtime data directory** (writable, survives upgrade/rollback):
   `~/.aify-zero/plugin-data/<installId>/`, injected as `${PLUGIN_DATA}`.
3. **Host ledger (`Install Record`)**: stored in host SQLite; never written inside package files.

```ts
type InstallRecord = {
  installId: string; // stable UUID
  canonicalId: string; // e.g. "@official/github-suite", "@mcp/linear", "local/my-plugin"
  kind: "plugin" | "skill" | "mcp-server" | "theme"; // "theme" reserved for Phase 2
  format: "aify-native" | "agent-plugins" | "standalone";
  source: ArtifactSource; // registry + locator metadata
  pin: ResolvedPin; // { version?, commitSha?, treeSha?, integrity }
  activeRevision: string; // current immutable directory key
  previousRevision: string | null; // rollback slot (at most 1 retained healthy revision)
  installMode: "managed-copy" | "local-link";
  localPath: string | null; // absolute path when installMode === "local-link"
  runtimeName: string | null; // editable runtime name for standalone registry MCP server
  enabled: boolean; // global Operator master switch
  defaultForAllBots: boolean; // true = global default; false = specific Bots only
  disabledComponents: string[]; // stable component keys (§6.3)
  installedBy: "operator" | "dependency";
  dependents: string[]; // installIds referencing this record via registryDependencies
  status: "active" | "quarantined" | "broken";
  installedAt: number;
  updatedAt: number;
};
```

### 2.6 `registryDependencies` Composition

- Pure metapackages (zero local components, only `registryDependencies`) are valid **Plugins**.
- Before installing, the installer expands the full dependency DAG, rejects cycles immediately, and
  aggregates all capabilities, MCP commands/URLs, hooks, and required config inputs into one
  confirmation sheet.
- Single-version sharing per `canonicalId`: if an existing install satisfies the constraint, reuse
  it and add the parent to `dependents`. Incompatible version conflicts block installation in Phase
  1 and name the conflicting **Plugin** so the **Operator** can resolve explicitly.
- On uninstall, decrement `dependents`. Items with `installedBy === "dependency"` and empty
  `dependents` are pre-checked for cleanup in the uninstall dialog; items with
  `installedBy === "operator"` are never auto-removed.

---

## 3. Multi-Source `Registry`, Standalone Items & `local-link`

### 3.1 Adapter Contract & Four Phase 1 Channels

Every source implements one `RegistryAdapter` interface:

```ts
interface RegistryAdapter {
  discover(query: DiscoverQuery): Promise<DiscoverPage>;
  resolve(item: RegistryItemRef, pin?: RequestedPin): Promise<ResolvedArtifact>;
}
```

Four built-in adapter classes ship in Phase 1:

1. **Aify `@namespace` Static JSON Store (first-class)**: static `registry.json` (inline items for
   small stores or URL templates such as `https://acme.com/r/{name}.json`). Uses `@namespace/name`
   to avoid cross-source collisions.
2. **Official MCP Registry (`v0.1`)**: `GET /v0.1/servers`, `/versions`, `/versions/{version}`
   (`server.json` schema `2025-12-11`), reading lifecycle status from
   `_meta["io.modelcontextprotocol.registry/official"]`.
3. **Standard Skill Sources**: `skills.sh` and GitHub `owner/repo` via the `skills` library
   (with pre-resolved 40-char Git `commitSha` locking, telemetry disabled, and symlink rejection),
   plus `/.well-known/agent-skills/index.json` (and `/.well-known/skills/index.json` per
   `discovery/0.2.0`) over the unified authenticated HTTP client.
4. **Direct Git & Local Sources**: direct Git repository URLs (pinned to a 40-char `commitSha`
   with hooks and recursive submodules disabled) and local directories (`managed-copy` snapshots).

`RegistryItemKind` supports `plugin`, `skill`, and `mcp-server` in Phase 1, reserving `theme` and
`template` for Phase 2. Built-in presets `@skills` (enabled by default), `@mcp` (disabled by
default), and future `@official` (disabled by default) are read-only presets that can be toggled
but not deleted; **Operators** can add and remove custom `@namespace` stores, Skill sources, and
direct Git or local sources.

### 3.2 Authentication, Pinning, Offline Cache & Upgrades

- **Private source auth**: HTTP registries may reference host environment variables or host secrets
  in headers (`Authorization: Bearer ${TOKEN}`); private Git sources reuse local Git credentials.
  Plaintext credentials are never written to config or URLs. `headersHelper` shell commands are
  prohibited in Phase 1.
- **Pin on install**: every remote install pins immutable metadata (exact SemVer or 40-char Git
  `commitSha`, plus `integrity` digest `sha256`/`sha512`/`dir-sha256`). Floating `@latest` tags
  are rejected at lock time. Package managers run with lifecycle scripts disabled
  (`runScripts: false`).
- **Offline operation**: installed revisions live locally on disk; registry indexes cache locally
  with short TTL so browsing works offline and installed capabilities run 100% offline.
- **Explicit upgrades**: the host may check for newer versions and badge available updates, but
  silent background auto-upgrades are forbidden.

### 3.3 Standalone `MCP Server` Distributions

When an Official MCP Registry entry offers multiple distributions:

- Recommend `remote` (`streamable-http`) by default (zero local runtime required).
- Allow the **Operator** to pick supported local package types (`npm`, `pypi`, `mcpb`); display
  unsupported or missing runtimes (`nuget`, `cargo`, missing `uv`/`node`) as disabled with a clear
  reason.
- Pin the chosen distribution type and exact version on the `Install Record`.
- Normalize non-OAuth `KeyValueInput` / `InputSpec` fields into the unified `config` schema (§5.1).
  OAuth continues to be owned exclusively by `McpHost` (ADR-0047).

### 3.4 `local-link` Development Mode & Hot Reload

- Store the local absolute directory path directly on `Install Record.localPath` (no OS symlinks,
  avoiding cross-platform permission issues) while still enforcing `realpath` containment.
- Accept both plugin directories (`aify-plugin.json` / `plugin.json`) and single-skill directories
  containing only `SKILL.md` (recognized as a `local-link` standalone `skill`).
- File watcher (debounced) plus a manual **Reload now** button monitor `aify-plugin.json`,
  `mcp.json`, `hooks.json`, and `SKILL.md`:
  - **Skill** and **Plugin Hook** edits apply on the next **Run** (new **Assembly Generation**);
    active runs are never mutated mid-flight.
  - **MCP Server** edits trigger `McpHost.reconcile` so the next turn reconnects with updated
    config.
  - Missing directory or syntax error preserves `Install Record`, config, secrets, and
    `${PLUGIN_DATA}`, sets `status: "broken"` with inline error details, and recovers automatically
    once fixed.
- `local-link` skips `integrity` verification and displays an orthogonal `Local / Dev` badge on
  both `registry` and `plugin` items.

---

## 4. `Plugin Hook`, `Tool Catalog` & `Approval Policy`

### 4.1 Kernel `Extension` vs External `Plugin`

- `Extension` (`packages/agent`) stays strictly kernel-internal (`Compaction`, `Subagent`, `Title`,
  `ToolCatalog`, `McpExtension`, `PluginHookExtension`, built-in `Memory`, built-in `Artifact`).
- External capabilities compose strictly as **Plugins**. Built-in toggleable features (such as
  `Memory` and `Artifact`) can be turned off by the **Operator** when substituting a **Plugin**.

### 4.2 Five Lifecycle Events & Native `matcher`

One built-in `PluginHookExtension` bridges five events aligned with `agent-plugins.org` `1.1.0`:

| Event              | Trigger Boundary                                                                        | Blocking / Decision                               |
| ------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `SessionStart`     | First session assembly (and post-Compaction as needed); never on restart replay         | Context only                                      |
| `UserPromptSubmit` | Real **Operator** user turns only (excludes `Timer` and `Completion Notice`)            | `deny` / `continue` + context                     |
| `PreToolUse`       | Before tool execution (`pre_tool_call`)                                                 | `deny` / `ask` / `continue` + context             |
| `PostToolUse`      | After tool execution (`post_tool_call`)                                                 | Context only                                      |
| `Stop`             | After assistant turn settles as `done` (excludes `wait_review`); async `Extension Task` | Observe only (cannot block or force continuation) |

- Native `aify-plugin.json` hooks accept an optional declarative `matcher` (`tool_profile` or exact
  tool name) evaluated by the host before spawning a subprocess. `agent-plugins.org` `hooks.json`
  has no `matcher` and passes through per spec.

### 4.3 Monotonic Narrowing & `Tool Catalog` Disclosure

- **Plugin Hook decisions can only tighten policy**:
  - `decision: "allow"` is demoted to `continue` (never bypasses `readonly`, `edit`, or
    **Approval Judge**).
  - `decision: "deny"` always blocks the call (returning `reason` to the model), even under
    `unrestricted`.
  - Native `decision: "ask"` upgrades a `Fast Path` or `auto`-approved call to human approval
    (only `unrestricted` still proceeds; requires updating `resolveCallDecision`).
  - `updatedInput` is unsupported in Phase 1 so the **Approval Card** always matches executed args.
- **Plugin MCP servers**:
  - Any `autoApprove` flag in a manifest or `mcp.json` is ignored and forced to `false`. Only the
    **Operator** grants `autoApprove` or an **Allow Rule**.
  - `McpApprovalAdapter` rules stay unchanged (`destructiveHint: true` -> `mutate`,
    `readOnlyHint: true` -> `read`, unannotated -> `unknown`).
  - **Tool Catalog progressive disclosure**: every plugin MCP server defaults to
    `exposure: "deferred"`. A manifest `exposure: "direct"` hint is displayed only as a UI
    recommendation until the **Operator** explicitly toggles `direct` on the **Capabilities Page**.

### 4.4 Sandbox Execution, `readonly` Passthrough & Derived Sessions

- All **Plugin Hooks** run inside the session **Sandbox** via `Sandbox.exec` (extended to support
  a `stdin` pipe). Enabled plugin revision directories mount under `readOnlyDirs`, and
  `${PLUGIN_DATA}` mounts writable.
- Under the `readonly` **Approval Policy**, trusted **Plugin Hooks** continue running (so guard
  hooks and third-party memory `SessionStart` keep working) and receive `approval_policy` in
  `stdin` JSON. Safety rests on three gates: **Workspace Trust**, session **Sandbox**, and a global
  host kill switch (**Disable all Plugin Hooks**).
- **Per-plugin environment isolation**: a hook receives only Sandbox base env, `PLUGIN_ROOT`,
  `PLUGIN_DATA`, and the resolved `${config.*}` / `${secret.*}` declared by its own plugin.
  `AIFY_PROVIDER_KEY_*`, local `Access Token`, and secrets belonging to other plugins or MCP
  servers are never injected.
- **Derived sessions**:
  - Built-in **Subagents** (`general`, `explore`, `plan`) inherit parent `PreToolUse` and
    `PostToolUse` hooks (matching inherited **Approval Policy**) and do not fire `SessionStart`,
    `UserPromptSubmit`, or `Stop`.
  - **Delegated Bots**, **Side Sessions**, and **Automation Sessions** fire hooks from their own
    assembled plugin set.

### 4.5 Payload Contract, `additional_context` & Failure Handling

- **`stdin` JSON**: includes `session_id`, `session_kind`, `approval_policy`, `project_dir`, and
  standard `tool_profile` (`file.read` = `read-file`/`glob`/`grep`; `file.modify` =
  `write-file`/`edit-file`/`delete-file`; `shell` = `bash`/`powershell`; `mcp` = `server__tool`;
  `web.fetch` = `web-fetch`; `web.search`; everything else `other`). `Stop` adds user turn text and
  final assistant reply text (never raw sensitive tool output). Large fields (`tool_input`,
  `tool_output`, `Stop` texts) truncate at **64 KB** with `truncated: true`.
- **Cache-safe `additional_context`**: never rewrites the **System Prompt** or alters the visible
  user bubble:
  - `SessionStart`: frozen on first run and recorded in the **Session Event Log** for byte-identical
    replay (**8 KB** per hook).
  - `UserPromptSubmit`: appended as a hidden model-side context block after the user message
    (**4 KB** per hook).
  - `PreToolUse` / `PostToolUse`: appended to the tool-result text with plugin attribution
    (**4 KB** per hook).
  - Combined per-event cap across all hooks: **16 KB** (truncated with marker).
- **Timeouts, cancellation, exit codes, and concurrency**:
  - Timeout defaults to **30 s**, configurable up to **120 s**; `stdout`/`stderr` cap is **64 KB**;
    session `abortSignal` terminates the subprocess tree immediately.
  - Any non-zero exit code (including `exit 2`), timeout, or invalid JSON is an **execution
    failure**, never a `deny`.
  - Multiple hooks on the same event run concurrently; decisions fold strictly
    (`deny` > `ask` > `continue`), and `additional_context` concatenates in deterministic order
    (§6.3).
  - Default fail-open: skip with a non-blocking **Operator** warning; **3** consecutive failures or
    timeouts within one **Assembly Generation** auto-mute that hook for the rest of the generation.
  - Native `PreToolUse` `onError: "deny"` (fail-closed): never auto-mutes to allow; stays blocking
    with the escape hatch described in §6.6.

---

## 5. Configuration, `Managed Secret`, `Capability Scope` & `Workspace Trust`

### 5.1 Flat `config` Schema Subset

`aify-plugin.json` `config` and normalized MCP `InputSpec` fields share one flat schema:

- Types: `string`, `number`, `boolean`, `enum`, `string[]`.
- Modifiers: `secret?: boolean`, `title?`, `description?`, `default?`, `required?: boolean`,
  `format?: "url" | "path" | "directory"`.
- Phase 1 excludes nested objects, object arrays, `oneOf`, and `if/then` conditional forms.
- `format: "path" | "directory"` drives UI hints and validation only; it never auto-mounts host
  directories into the **Sandbox**. `format: "url"` participates in the secret inheritance circuit
  breaker (§5.5).

### 5.2 On-Demand Placeholder Injection & Leak Guardrails

- Values inject only through explicit `${config.<key>}` and `${secret.<key>}` placeholders inside
  the owning plugin's own **MCP Server** (`env`, `headers`, `args` — prefer `env`/`headers`) and
  **Plugin Hook** (`env`). Bulk injection into the general session **Sandbox** environment is
  forbidden.
- API reads for `secret: true` fields return only masked state (`configured` / `unset` + whether
  bound to an env var); plaintext never leaves the server.
- Remote requests carrying `${secret.<key>}` in URLs or headers must use `https://` or loopback
  `localhost` (reject non-loopback `http://`).
- Subprocess `stdout`, `stderr`, and error logs automatically redact any active secret value
  (`length >= 8`) and its URL-encoded form.

### 5.3 `Managed Secret` Storage & Master Key

- Encrypt every stored secret with Node native `AES-256-GCM` in a dedicated SQLite table using a
  fresh random IV per row and GCM AAD bound to `(scope, scopeId, canonicalId, key)` so ciphertext
  cannot be replayed across plugins or scopes.
- Wrap key resolution behind a thin `MasterKeyProvider` interface: read `AIFY_SECRET_MASTER_KEY`
  if set, otherwise read/create a `0600` master key file under the data root (Phase 2 may add OS
  Keychain / Electron `safeStorage` re-wrap without breaking Web/CLI/Desktop interoperability).
- Any secret field may instead be bound by the **Operator** to a local environment variable name
  (for example `GITHUB_TOKEN`, `LINEAR_API_KEY`), with a hard deny-list blocking host internals
  (`AIFY_PROVIDER_KEY_*`, `AIFY_SECRET_MASTER_KEY`, etc.).

### 5.4 Single Install Library & Three-Tier Activation

- Every managed **Plugin** or standalone **Registry Item** is installed once in the host
  `Install Record` table (no physical copies per Bot).
- **Single source of truth on `Bot`**: `bot.plugins = { mode: "all" | "selected", installIds: string[], disabledInstallIds: string[] }`.
  - **Default Bot** defaults to `mode: "all"` (follows global installs, can individually disable).
  - Custom **Bots** default to `mode: "selected"` with an empty `installIds` list.
- `Install Record.defaultForAllBots` is a single boolean (`true` for global installs; `false` when
  installed for specific Bots, writing those Bots' `installIds` directly without a duplicate
  `assignedBotIds` column).
- **Bot Management** tools (`create-bot`, `update-bot`) cannot read/write **Managed Secrets** or
  enable **Plugins** on a **Bot**.
- **Side Sessions** and built-in **Subagents** inherit parent plugins and config; **Delegated
  Bots** use the target **Bot**'s plugins, config, and secrets plus any trusted attached
  **Project** overlay.

### 5.5 Config/Secret Merging, Endpoint Circuit Breaker & `McpHost` Isolation

- Field-level shallow merge order:
  `Project` (local host override > repo non-secret default) > `Bot` > `Operator`.
- **Managed Secrets** never enter repository files; they store locally in SQLite and follow the
  same `Project > Bot > Operator` override precedence.
- **URL-rewrite secret circuit breaker**: when a lower scope overrides a `format: "url"` field,
  the resolver stops inheriting higher-scope **Managed Secrets** for that plugin until the
  **Operator** explicitly confirms or supplies secrets at that lower scope.
- **`McpHost` connection isolation**: key connections by
  `(canonicalServerId, effectiveConfigFingerprint)`. Sessions with identical effective config share
  one process/connection; different tokens or parameters automatically get isolated connections.
- **Missing required fields**:
  - Fail-open components degrade individually to `needs-config` (never launched with empty strings;
    unaffected sibling components keep running).
  - Fail-closed `PreToolUse` (`onError: "deny"`) hooks stay blocking until configured or disabled.
  - Saving config/secrets triggers `McpHost.reconcile` (new fingerprint -> reconnect) and applies
    to **Plugin Hooks** on the next **Run**.

### 5.6 `Project` Declarations & `Workspace Trust`

- **Dual channel**:
  1. Team-shared `primaryDir/.aify-zero/plugins.json` (scans `primaryDir` only, never
     `additionalDirs`; gated by **Workspace Trust**).
  2. Local-only project plugin bindings stored in host SQLite (modifies no Git files, requires no
     trust modal).
- **`.aify-zero/plugins.json` contract**:
  - `items`: external `canonicalId` entries (accepting SemVer ranges like `^1.2.0` or exact pins;
    host still pins immutable revisions locally) and `./` repo-local plugins (`realpath` strictly
    inside `primaryDir`).
  - `config`: non-secret defaults per `canonicalId`; any key marked `secret: true` is ignored with
    a red warning.
  - `registries` (optional): project-local `@namespace` static JSON URLs; never persisted globally
    and cannot override `@mcp`, `@official`, or any host-configured `@namespace`.
- **Trust state & `dir-sha256` re-review**:
  - Stored locally in SQLite keyed by canonical `primaryDir` (`untrusted` | `trusted` |
    `safe-mode`). The trust modal opens on demand only when trust-gated declarations exist;
    `Operator`-mounted `local-link` directories are exempt.
  - Untrusted state blocks repo plugin activation, repo MCP servers, repo hooks, and repo config
    overrides; static `AGENTS.md` and standalone project **Skills** keep existing behavior.
  - Trust modal lists added plugins, repo-local plugins, custom registry domains, and config
    overrides (highlighting `format: "url"` fields). Approving installs missing external plugins
    but never silently re-enables a plugin disabled globally by the **Operator**.
  - Fingerprint covers `.aify-zero/plugins.json` plus `dir-sha256` of every repo-local plugin tree.
    Any change (e.g., after `git pull`) invalidates trust and prompts re-review.
  - Unattended runs (**Automation Sessions**) hitting an untrusted or stale-fingerprint project
    downgrade to `safe-mode` (skipping repo plugins and config overrides) and notify the
    **Operator**.

### 5.7 Lifecycle Cleanup

- Disabling a plugin, breaking a `local-link`, or switching Git branches (temporarily dropping a
  plugin from `.aify-zero/plugins.json`) preserves local config, **Managed Secrets**, and
  `${PLUGIN_DATA}`.
- Upgrades preserve compatible config, secrets, and `${PLUGIN_DATA}`; removed schema keys stay
  marked deprecated (not injected, not silently deleted); new required keys trigger `needs-config`.
- Full uninstall deletes config and secrets across all scopes (explicit in confirmation dialog,
  with a checkbox for `${PLUGIN_DATA}`). Deleting a **Bot** (including soft-delete) or removing a
  **Project** immediately cascades deletion of that scope's config overrides, secrets, and
  **Workspace Trust** row.

---

## 6. Conflict Resolution, Diagnostics, Atomic Upgrades & Fault Isolation

### 6.1 `Skill` Precedence vs Auto-Disambiguation

- **`host` active override**: `project host > bot host > operator host`. A `host` **Skill**
  actively shadows any managed (`registry`/`plugin`) or `builtin` skill at the same or lower scope.
  Any non-builtin origin shadows `builtin`.
- **Managed cross-package coexistence**: two distinct managed packages (`plugin` vs `plugin`,
  `registry` vs `registry`, `plugin` vs `registry`) never silently shadow each other, even across
  different scopes. They coexist via deterministic prefix disambiguation:
  - No collision: bare `<skillName>` (`load-skill` always accepts fully qualified names too).
  - `Plugin` collision: `<pluginName>:<skillName>`; if two active plugins share `pluginName`,
    escalate to `<canonicalId>:<skillName>`.
  - Standalone `registry` collision: `<canonicalId>` when the item short name equals `skillName`,
    otherwise `<canonicalId>:<skillName>`.
- `Available Skills` in the prompt and `load-skill` match 100%: a `host`-shadowed skill is neither
  listed nor callable via a hidden backdoor.

### 6.2 `MCP Server` Isolation, Naming & `Allow Rule` Binding

- Same `canonicalId` across scopes merges config (§5.5) and isolates via `McpHost` fingerprint.
- Distinct identities never silently shadow each other.
- **Compliant plugin MCP prefixing** (matching `isValidMcpServerName`: `<= 32` chars, `[a-z0-9_-]`,
  no `.`, no `__`, no trailing `_`):
  - Single server where `serverKey === pluginName`: `<pluginSlug>` (tools `<pluginSlug>__<tool>`).
  - Multiple servers or different key: `<pluginSlug>-<serverKey>`.
  - Over 32 chars or post-normalization collision: deterministic truncation plus 4-hex suffix
    (`<slug>-a1b2`).
- **`host` & standalone `registry` collisions**:
  - Same-scope `host` duplicates keep ADR-0047 save rejection (`MCP_SERVER_DUPLICATE`).
  - Installing a standalone `registry` MCP server whose name collides globally offers an editable
    `runtimeName` (suggested e.g. `mcp-github`) stored on the `Install Record`.
  - Cross-scope runtime collisions with a `host` MCP never replace the `host` server; the colliding
    item suspends with `name-conflict` and offers **Rename / Disable one**.
- **`Allow Rule` (`kind: "mcp"`) security**:
  - New MCP **Allow Rules** bind `serverIdentity` (`host:<serverId>` or
    `install:<installId>:<serverKey>`). Legacy rules without `serverIdentity` match only
    `Origin === "host"`.
  - `McpHost.reconcile` invalidates bound **Allow Rules** whenever `transport.type`, remote `url`,
    or `stdio` `command` changes.

### 6.3 `Plugin Hook` Ordering & Per-Component Switches

- Deduplication: one `canonicalId` enabled across multiple scopes executes once using its merged
  config, positioned at its most specific active scope.
- Deterministic order (matching **Memory Snapshot** recency):
  `operator` -> `bot` -> `project`, then `canonicalId` lexicographical order, then manifest order.
- Per-component global master switch (`Install Record.disabledComponents`):
  - Keys: `skill:<skillName>`, `mcp:<serverKey>`, `hook:<explicitId>` (or normalized short hash of
    `(event, command, scriptPath)` when `id` is absent, ignoring minor CLI arg tweaks).
  - Disabling an `onError: "deny"` guard hook requires confirmation; a quick **Mute all hooks for
    this plugin** toggle is also available.
  - Upgrade diffs warn if a previously muted hook key changed and keep it muted by default.
  - `operator`-level disablement is a global master switch (aligned with ADR-0087); repo manifests
    cannot override it.

### 6.4 Two-Severity, Dual-View Diagnostics

- **Neutral notices**: `shadowed` (benign `host` or non-`builtin` override) and `disambiguated`
  (auto-prefixed cross-package skills), showing the winning chain and one-click actions (e.g.
  disable local override).
- **Alerts**: `name-conflict`, `quarantined`, `needs-config`, `circuit-open`, with direct
  remediation actions.
- **Dual views**:
  - Global view on the **Capabilities Page** (`operator` shadowing, health, config status, circuit
    breaker summary).
  - Contextual view in **Bot** / **Project** settings and the active **Session** (directly backed
    by `Host Assembly`'s effective manifest for that session).

### 6.5 Atomic Upgrades, Lease-Safe GC & Offline Rollback

- **Staging & atomic switch**: fetch new revision into staging -> verify `integrity`,
  `manifestVersion`, `minHostVersion`, `registryDependencies` DAG, and trusted `Project` ranges
  (co-staging dependent upgrades together) -> switch `activeRevision` in a single SQLite
  transaction. Any failure aborts cleanly without touching the live revision.
- **Security Diff preview**: before confirming an upgrade, display added/changed MCP commands or
  URLs, added/changed hooks (`event`, script, `onError`), added `registryDependencies`, new
  required config/secrets, and affected trusted `Projects`.
- **Lease-safe lazy GC**: keep `previousRevision` (1 healthy slot) on disk; delete older revision
  directories lazily only when no active **Assembly Generation** holds a **Resource Lease** on them
  (or at server restart).
- **Two-slot offline rollback & historical downgrade**:
  - One-click rollback swaps `activeRevision <-> previousRevision` offline in one transaction after
    checking `registryDependencies` compatibility (offering coordinated dependency rollback when no
    other plugin pins the newer dependency, or naming the blocking plugin).
  - Downgrading to a version no longer on disk runs as an explicit versioned install with full
    verification and security diff, storing the current revision into `previousRevision`.
  - `${PLUGIN_DATA}` is untouched; preserved deprecated config keys restore automatically on
    rollback. Post-upgrade connection failures show **Retry / Rollback to previous version**
    instead of silent auto-rollback.

### 6.6 Integrity Quarantine, Fingerprint Circuit Breaker & Guard Escape Hatch

- **`quarantined` integrity failure**: `managed-copy` verifies `integrity` at install, upgrade,
  startup, reload, and first local subprocess launch. Mismatch or missing files set
  `status: "quarantined"`, block all components, keep config/`${PLUGIN_DATA}`, and offer
  **Re-fetch original pin / Rollback**.
- **Runtime fault isolation (never mutates `enabled`)**:
  - Transient network/remote timeouts mark `degraded` and retry next turn.
  - **3** consecutive deterministic MCP launch failures open `circuit-open` keyed by
    `(canonicalServerId, effectiveConfigFingerprint)` (so one misconfigured project never breaks
    other scopes). Resets automatically on config edit (new fingerprint), manual retry, OAuth
    re-auth, upgrade/rollback/reload, or host restart.
- **Fail-closed escape hatch**: when an `onError: "deny"` `PreToolUse` hook fails, keep blocking
  but show the failing plugin, hook id, stderr excerpt, and direct buttons: **Rollback plugin /
  Disable this guard hook / Disable all Plugin Hooks**.

---

## 7. Phase 1 UI Contract & Phase 2 Extension Seams

### 7.1 Phase 1 `Capabilities Page` (`Drawer` Pattern — `AIFY0-304`)

Reference prototype: branch `prototype/aify0-304-plugin-ui`
(`packages/ui/src/prototypes/plugins/capabilities-hub.stories.tsx`).

- Full-width `SettingGroup` list matching existing `Skills` and `MCP Servers` sections: origin
  filter (`builtin` / `host` / `registry` / `plugin`), search, `Workspace Trust` re-review banner,
  inline origin + `Local / Dev` badges, version, health/`quarantined` indicator, diagnostic badge,
  and quick upgrade / global toggle.
- Clicking a plugin row or **Configure** opens a right-hand `Sheet` drawer with three tabs:
  1. **Config & Secrets**: top `Operator` / `Bot` / `Project` scope switcher, host-native flat
     `config` form (override indicators + **Reset to inherited**), masked **Managed Secret**
     write / local env var selector, and URL-rewrite secret inheritance warning.
  2. **Components**: `Skill`, `MCP Server`, `Plugin Hook`, and Phase 2 declarations with
     auto-prefixed names and per-component global master toggles.
  3. **Diagnostics & Rollback**: `All / Global / Session` filter, conflict/circuit remediation,
     two-slot offline rollback, atomic upgrade, and un-quarantine actions.

### 7.2 Phase 2 Seam: `Bot Template` & `Automation Template` (`AIFY0-302`)

- **Format**: single-file Markdown + YAML frontmatter (`./templates/bots/*.md`,
  `./templates/automations/*.md`) or inline/referenced JSON under `aify-plugin.json` `templates`,
  isomorphic with standalone `RegistryItemKind: "template"` (`templateKind: "bot" | "automation"`).
  Optional `./` `avatar` copies into `<botHome>/assets/` after format/size checks.
- **Security ceilings**:
  - `Bot Template`: `defaultApprovalPolicy` capped at `"readonly"` / `"edit"`; `toolGroups` is a
    partial patch over `CUSTOM_BOT_TOOL_GROUPS` with `bots` forced `false`; forbids `allowRules`,
    `sandbox`, `env`, `workspaceDir`, `defaultProjectId`, private `mcp.servers`,
    `delegation.mode: "all"`, and `Memory` / `PINNED.md`. Model guidance uses non-binding
    `modelHint` + `defaultEffort`.
  - `Automation Template`: prompt `<= 4000` chars; `recurrence` (`daily` / `weekly` /
    `interval >= 300s`); `approvalPolicy` capped at `"readonly"` / `"edit"`; freezes Operator's
    local **Time Zone** per ADR-0031 (explicit template timezone highlights for confirmation).
    Single preview import enables when prerequisites are satisfied (locked paused if `needs-config`
    or untrusted workspace); batch install imports always start paused.
- **Import & lifecycle**:
  - Standalone registry templates use **Fetch & Import** (no `Install Record` for the template;
    cascaded `registryDependencies` record as `installedBy: "operator"`). Plugin install never
    silently creates entities.
  - Imported **Bots** start isolated (`plugins.mode: "selected"`, `skills.globalMode: "none"`,
    `mcp.globalMode: "selected"` empty) referencing `installIds` (never copying files).
  - Bidirectional `botTemplateId` and multi-Bot `delegateTemplateIds` (no self-delegation; two-phase
    create-then-link) reuse existing **Bots** matching `templateProvenance` by default.
  - Optional flat non-secret `inputs` substitute declared `{{inputs.<key>}}` into `name` /
    `instructions` / `prompt` at import time (`${secret.*}` is strictly forbidden).
  - One-time decoupled copy storing `templateProvenance` (`sourceCanonicalId`, `templateId`,
    `importedVersion`, `importedDigest`, `importedAt`, `importedInputs`) for optional in-place diff
    updates on plugin upgrade. Plugin uninstall never deletes imported entities (offers checkbox to
    pause enabled **Automations**). Repo-local templates are hidden when untrusted and prefill
    `defaultProjectId` / `projectId` when trusted.

### 7.3 Phase 2 Seam: UI Slots, External `Theme` & `Plugin View` / `Sandbox Proxy` (`AIFY0-300`, `AIFY0-304`)

Reference prototype: `packages/ui/src/prototypes/plugins/plugin-view.stories.tsx`
(`Framed + Dock (Plan A)`).

- **Slots (`3+1`)**:
  1. In-transcript tool cards (approval-gated).
  2. `Session Panel` plugin tabs (filtered by active session scopes).
  3. Standalone main-pane pages (`ui.pages`, `HIDES_SESSION`, matching `/automations` and
     `/capabilities` so the mounted session hides without unmounting): restricted to enabled
     `operator`-scoped plugins, appearing by default in a dedicated collapsible sidebar section
     (never mixed into the session list), lazily mounted only when clicked, with **Operator**
     controls to **Pin** to top navigation or **Hide** any entry. Plugins cannot force-open pages
     on startup.
  4. On-demand `fullscreen`.
     Settings forms stay host-native (no `/settings` iframes).
- **External `Theme`**:
  - `aify-plugin.json` `themes`: `Array<{ id, displayName, modes: ("light"|"dark")[], file: "./themes/<id>.css", syntax?: { light?, dark? } }>` (registry `kind: "theme"` JSON `cssVars` normalizes on install).
  - Allowlist `--aify-*` **Theme Tokens** and built-in syntax preset names only; forbid arbitrary
    selectors, `[data-part]`, `@import`, external `url()`, and layout rules. Host validates and
    recompiles under `[data-theme="<canonicalThemeId>"]` with contrast floor checks.
  - `Operator`-global only (excluded from `Bot`/`Project` scopes). Compiled CSS (~2–3 KB) +
    `modeLock` + version hash caches in `localStorage` for zero-FOUC `<style id="aify-ext-theme">`
    injection in `apps/web/index.html`; `local-link` themes hot-swap immediately; uninstall/failure
    falls back cleanly to `system`.
- **Unified SEP-1865 Bridge & `Sandbox Proxy`**:
  - Standard MCP Apps (SEP-1865 `2026-01-26`) JSON-RPC 2.0 over `postMessage` (zero private SDK),
    unifying `ui://` (`McpHost.readResource`) and static `./ui/<view>/index.html`.
  - `ui.toolViews`: `Array<{ id, title, server, tools: string[], entry: "./ui/..." | "ui://...", csp?, permissions?, prefersBorder? }>` (wrapper plugin `toolViews` take precedence over raw server `_meta.ui.resourceUri`).
  - `ui.panelTabs`: `Array<{ id, title, icon?, server?, entry: "./ui/..." | "ui://...", csp?, permissions? }>` (`icon` allowlisted built-in icon names only).
  - `ui.pages`: `Array<{ id, title, icon?, server?, entry: "./ui/..." | "ui://...", csp?, permissions? }>` (`icon` allowlisted built-in icon names only; `operator`-scoped plugins only; lazy-mounted on click in the main pane as `HIDES_SESSION`).
  - **Dual-mode zero-extra-port `Sandbox Proxy`**: Desktop `aify-sandbox://<canonical-hash>/`
    (`nodeIntegrationInSubFrames: false`); Web default single-port opaque sandbox
    (`<iframe sandbox="allow-scripts">` without `allow-same-origin`, one-time render ticket,
    `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; ...`) upgrading to full
    double-iframe proxy when `AIFY_SANDBOX_ORIGIN` is configured. Never relaxes `HtmlPreview`
    (`PREVIEW_CSP`).
  - **Card lifecycle (`Framed + Dock`)**: mount only after approval passes; max 1 live inline
    iframe per turn (segmented tab bar for multiple UI tools, `max-height: 420px`, host header);
    docking to `Session Panel` collapses the inline card to a single-instance status strip;
    `IntersectionObserver` + 4–6 active iframe cap per session;
    `availableDisplayModes: ["inline", "fullscreen"]`.
  - **Five bridge guardrails**:
    1. `tools/call`: same-plugin/dependency MCP server only + `_meta.ui.visibility` check + full
       **Approval Policy** / `McpApprovalAdapter` / **Allow Rule** / **Plugin Hook** pipeline.
    2. `ui/message`: non-destructive `Composer` prefill (`<= 16 KB`, active session-bound view only;
       shows `Append / Replace / Dismiss` bar when draft exists, never auto-sends; rejected on
       standalone `ui.pages` with no session target).
    3. `ui/update-model-context`: tail block after latest user turn (preserves prefix cache;
       `<= 8 KB` per view, `<= 24 KB` per session; visible/clearable in `Context Breakdown`;
       rejected on standalone `ui.pages` with no session target).
    4. `ui/open-link` & `permissions`: `http(s)://` + user gesture only; only `clipboardWrite`
       (when declared + user gesture); block `camera`, `microphone`, `geolocation`.
    5. Egress & SSRF block: hard-block host origin, local `/api`, and non-matching loopback/LAN
       `connectDomains`; static `./ui/` zero-egress by default (declared domains reviewed at
       install/trust); dynamic `ui://` auto-allows only its own HTTPS MCP server origin and gates
       all third-party `connectDomains`/`resourceDomains`/`frameDomains` via an inline consent bar.
  - **Sidecar snapshots & degradation**: transcript keeps text summary + lightweight `uiRef`; raw
    `CallToolResult` (`<= 1 MB`) loads lazily by `snapshotId` on mount and deletes with session.
    Degrades cleanly to `FallbackToolStep` across four cases (non-UI tool, uninstalled/disabled/
    `quarantined` replay, fetch/CSP/crash error with retry, and user **Raw text** toggle).
    `ExtensionStepView` remains kernel-only.

---

## 8. Data Model, Module Boundaries & Phase 1 Implementation Slices

### 8.1 SQLite Schema Additions (`packages/db`)

- `plugin_install_record`: `install_id` (PK), `canonical_id` (unique), `kind`, `format`,
  `source_json`, `pin_json`, `active_revision`, `previous_revision`, `install_mode`, `local_path`,
  `runtime_name`, `enabled`, `default_for_all_bots`, `disabled_components_json`, `installed_by`,
  `dependents_json`, `status`, `error_summary`, `installed_at`, `updated_at`.
- `plugin_registry_source`: custom `@namespace` / Skill / Git / local registry configurations and
  preset enablement overrides (`@skills`, `@mcp`, `@official`).
- `plugin_config`: `(scope, scope_id, canonical_id, key)` PK, `value_json`, `updated_at`.
- `plugin_managed_secret`: `(scope, scope_id, canonical_id, key)` PK, `mode`
  (`encrypted` | `env`), `ciphertext_blob`, `iv_blob`, `auth_tag_blob`, `env_var_name`,
  `updated_at`.
- `workspace_trust`: `primary_dir` (PK, canonicalized), `state`
  (`untrusted` | `trusted` | `safe-mode`), `fingerprint`, `reviewed_summary_json`, `updated_at`.
- Existing table updates:
  - `bots`: add `plugins_json` (`{ mode, installIds, disabledInstallIds }`).
  - `mcp_allow_rules` (or equivalent allow-rule storage): add nullable `server_identity` column
    (legacy `NULL` matches `Origin === "host"` only).

### 8.2 Package Boundaries

| Package            | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`  | `PluginManifest`, `ConfigFieldSpec`, `RegistryItem`, `CapabilityOrigin`, `CapabilityScope`, `InstallRecord`, diagnostic and IPC/wire schemas                                                                                                                                                                                                                                                                                                              |
| `packages/db`      | Migrations and repositories for install records, registries, config, encrypted secrets, workspace trust, Bot plugin selection, and `serverIdentity` allow rules                                                                                                                                                                                                                                                                                           |
| `packages/sandbox` | `Sandbox.exec` `stdin` pipe support, `abortSignal` process-tree kill, plugin revision `readOnlyDirs` and `${PLUGIN_DATA}` mount plumbing                                                                                                                                                                                                                                                                                                                  |
| `packages/agent`   | `PluginHookExtension` (5 events, native `matcher`, monotonic narrowing, `resolveCallDecision` `ask` upgrade, `additional_context` caps, fail-open 3-strike mute & fail-closed escape), `Skill` precedence & auto-disambiguation, `Allow Rule` `serverIdentity` check                                                                                                                                                                                      |
| `packages/server`  | Manifest parser + `agent-plugins.org` adapter, `Registry` service (4 adapters + index cache), `InstallManager` (staging, atomic revision switch, lease-safe GC, rollback, `local-link` watcher, quarantine), `SecretManager` (AES-256-GCM+AAD, `MasterKeyProvider`, redactor), `WorkspaceTrustService`, `HostAssembly` 3-tier merge + diagnostics, `McpHost` fingerprint pooling + transport-change rule invalidation + circuit breaker, HTTP/RPC routers |
| `packages/ui`      | `Capabilities Page` `Plugins` section + `Drawer` (Config & Secrets, Components, Diagnostics & Rollback), `Skills`/`MCP Servers` four-origin badges & read-only plugin attribution, `Workspace Trust` modal & re-review banner, global Plugin Hook kill switch, Bot/Project/Session contextual diagnostic views                                                                                                                                            |

### 8.3 Suggested Phase 1 Implementation Slices

1. **Slice 1 — Manifest, Ledger & Local Install**: `aify-plugin.json` v1 parser, `agent-plugins.org`
   adapter, path containment, `plugin_install_record` table, immutable `Install Revision` layout,
   and `local-link` directory loading + hot reload.
2. **Slice 2 — Multi-Source `Registry` & Dependency Installer**: 4 registry adapters, offline index
   cache, `registryDependencies` DAG resolver with reference counting, standalone `Skill` &
   `MCP Server` installs, and `runScripts: false` pinning.
3. **Slice 3 — Config, `Managed Secret`, `Capability Scope` & `Workspace Trust`**: flat config
   schema, `SecretManager` (AES-256-GCM+AAD + env var binding + redaction), 3-tier merge, URL-rewrite
   secret circuit breaker, `Bot.plugins`, `primaryDir/.aify-zero/plugins.json`, and `Workspace Trust`
   with `dir-sha256` + unattended safe-mode downgrade.
4. **Slice 4 — `McpHost` Isolation, `Skill` Disambiguation & `Allow Rule` Hardening**:
   `(canonicalServerId, effectiveConfigFingerprint)` pooling, `isValidMcpServerName` plugin
   prefixing, `Skill` override vs auto-disambiguation, `Allow Rule` `serverIdentity` binding &
   transport invalidation, forced `deferred` `Tool Catalog` default, and fingerprint circuit breaker.
5. **Slice 5 — `Plugin Hook` Runtime**: `Sandbox.exec` `stdin`/abort plumbing, `PluginHookExtension`
   (5 events, native `matcher`, monotonic narrowing, `ask` escalation, `additional_context`
   event-log replay & caps, fail-open mute, `onError: "deny"` escape hatch, global kill switch).
6. **Slice 6 — Atomic Upgrades, Rollback, Quarantine & Diagnostics**: staging preflight, security
   Diff preview, lease-safe lazy GC, 2-slot offline rollback, `quarantined` integrity isolation,
   per-component `disabledComponents`, and global/session diagnostic payloads.
7. **Slice 7 — Phase 1 UI (`Capabilities Page` `Drawer`, `Workspace Trust` & Contextual Views)**:
   productionize the validated `AIFY0-304` `Drawer` layout, registry discovery/install dialog,
   uninstall dependency cleanup dialog, `Workspace Trust` modal, and Bot/Project/Session diagnostic
   surfaces.
