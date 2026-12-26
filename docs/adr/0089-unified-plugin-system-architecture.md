# Unified plugin system uses a native manifest, a managed install ledger, and sandboxed extension seams

Aify Zero exposes one external extension package model, **Plugin**, instead of splitting
**Agent Plugins** from **App Plugins** or opening internal kernel **Extensions** to third-party
code. Every **Plugin** declares a native `aify-plugin.json` **Plugin Manifest** at its root, while
a lossless compatibility adapter loads `agent-plugins.org` (`plugin.json`) packages into the same
internal representation.

## Architecture Decisions

- **Kernel `Extension` stays internal; external capabilities compose as `Plugin` packages.**
  Internal modules (`Memory`, `Artifact`, `Compaction`, `Subagent`, `ToolCatalog`, `McpExtension`,
  and `PluginHookExtension`) remain kernel **Extensions**. _(Note: ADR-0091 supersedes this clause
  so interactive creative canvases move to swappable **Built-in Plugins** such as `@aify/artifacts`,
  while always-on static file outputs remain kernel **Deliverables**.)_ Third parties cannot define
  **Extensions** or replace kernel adapters (`Memory Adapter`, `Sandbox Adapter`, model
  **Providers**, or IM channels); Operators who want an external alternative disable the built-in
  switch and install a **Plugin**. `aify-plugin.json` reserves a top-level `hostModules` key for a
  future architecture map, and Phase 1 ignores it with a warning.
- **Native `aify-plugin.json` leads; `agent-plugins.org` enters through an adapter.** When both
  files sit side by side, Aify Zero loads `aify-plugin.json` and may fall back to sibling
  `skills/`, `mcp.json`, and `hooks.json` when omitted. All package-relative `./` paths must
  resolve inside `realpath(pluginRoot)`.
- **One `Registry` abstraction and one read-only `Install Record` ledger.** Four adapter classes
  (Aify `@namespace` static JSON stores, Official MCP Registry `v0.1`, standard Skill sources
  including `skills.sh` / GitHub repos / Well-Known indexes, and direct Git repositories or local
  directories) share `discover` and `resolve`. Whole **Plugins** and standalone **Registry Items**
  share one host-managed ledger with three-way physical separation: immutable **Install Revision**
  directories on disk (`~/.aify-zero/plugins/<installId>/<revision>/`), persistent `${PLUGIN_DATA}`
  (`~/.aify-zero/plugin-data/<installId>/`), and host SQLite metadata. Remote installs pin
  immutable versions and integrity digests, run offline, disable lifecycle scripts, prohibit
  `headersHelper` shell auth, and never auto-upgrade silently. Managed items do not support Eject
  or Copy-to-Local; `registryDependencies` share one single-version install per `canonicalId` with
  reference counting.
- **Sandboxed `Plugin Hooks` and monotonic `Approval Policy` narrowing.** A single built-in
  `PluginHookExtension` bridges five lifecycle events (`SessionStart`, `UserPromptSubmit`,
  `PreToolUse`, `PostToolUse`, `Stop`) to short-lived subprocesses inside the session **Sandbox**.
  Hooks can never weaken an **Approval Policy** (`allow` becomes `continue`, `updatedInput` is
  disabled, and manifests cannot set `autoApprove`). Plugin MCP servers default to `deferred`
  **Exposure** in the **Tool Catalog** until the **Operator** promotes them to `direct`.
- **Host-managed configuration, `Managed Secrets`, three-tier `Capability Scope`, and
  `Workspace Trust`.** Flat declarative `config` schemas render natively in the host UI and unify
  with MCP `InputSpec`. Secrets never leave the server in plaintext: they live in SQLite encrypted
  with AES-256-GCM plus scope/plugin AAD (or bind to an allowlisted local environment variable) and
  inject only through explicit `${secret.<key>}` placeholders. A single local install library
  activates across `operator`, `bot`, and `project` scopes; overriding a `format: "url"` endpoint
  breaks secret inheritance, and `McpHost` isolates connections by
  `(canonicalServerId, effectiveConfigFingerprint)`. Repository declarations in
  `primaryDir/.aify-zero/plugins.json` require **Workspace Trust** backed by a `dir-sha256`
  fingerprint and downgrade to safe mode in unattended runs when untrusted or stale.
- **Controlled Phase 2 UI seams with strict isolation.** External **Themes** allow only
  `--aify-*` **Theme Tokens** (plus built-in syntax preset names) and are recompiled by the host
  under `[data-theme="<canonicalThemeId>"]`; `[data-part]` stays exclusive to host `surfaces.css`
  (refining ADR-0067 for external themes). Interactive **Plugin Views** unify MCP Apps (`ui://`,
  SEP-1865 `2026-01-26`) and bundled `./ui/` assets behind an isolated **Sandbox Proxy** with a
  strict `default-src 'none'` CSP (never relaxing ADR-0071's `HtmlPreview` rules). Allowed slots
  cover in-transcript tool cards, `Session Panel` tabs, on-demand fullscreen, and standalone
  main-pane pages (`ui.pages`, `HIDES_SESSION`) appearing by default in a dedicated collapsible
  sidebar section for enabled `operator`-scoped plugins (lazy-mounted on click, with Operator Pin
  and Hide controls). Settings forms stay host-native; third-party `/settings` iframes, startup
  popups, and unsolicited injection into the session list are disallowed.

## Considered Options

- **Keep `agent-plugins.org` `plugin.json` as primary and place Aify Zero features under
  `com.aify-zero/`.** Rejected because Aify-native capabilities (`config`, `registryDependencies`,
  native hook `matcher`, `themes`, `ui`, `templates`) become second-class nested payloads while
  still needing an adapter for third-party `agent-plugins.org` packs.
- **Split third-party packages into `Agent Plugins` and `App Plugins`.** Rejected because real
  integrations combine Skills, MCP Servers, Hooks, Templates, and interactive views in one
  lifecycle and one configuration surface.
- **Allow Eject / Copy-to-Local for managed `Skills` and `Themes`.** Rejected because detaching
  copies creates orphaned state and upgrade drift; users who want a local override create a `host`
  **Skill** of the same name instead.
- **Allow external `Themes` to author arbitrary CSS or `[data-part]` rules, or allow custom
  `/settings` iframes.** Rejected because arbitrary selectors can obscure **Approval Cards** or
  break across DOM refactors, and settings iframes risk **Managed Secret** exposure.
- **Support Claude Code `.claude-plugin/marketplace.json` catalogs.** Rejected because Claude
  marketplaces bundle proprietary capabilities (`lspServers`, `outputStyles`, `agents`, and legacy
  `commands`) that Aify Zero does not execute, which would create partial installs and mislead
  Operators. Standard packages enter through Aify `@namespace` static JSON stores, `skills.sh`,
  Well-Known indexes, direct Git URLs, or local directories.
- **Allow `Plugin Hooks` to bypass `Approval Policy` or mutate tool inputs (`updatedInput`).**
  Rejected because a hook must never weaken the **Operator**'s policy or execute arguments that
  differ from what the **Approval Card** displayed.

## Consequences

- ADR-0087 evolves so the **Capabilities Page** adds a unified `Plugins` section and uses the
  four-value **Capability Origin** (`builtin`, `host`, `registry`, `plugin`) with an orthogonal
  `Local / Dev` badge for `local-link` development directories.
- `McpHost` (ADR-0047) expands its connection pool key to
  `(canonicalServerId, effectiveConfigFingerprint)` and binds new MCP **Allow Rules** to
  `serverIdentity`, invalidating them on transport or endpoint changes.
- `Plugin` upgrades become atomic across immutable **Install Revisions** with lease-safe lazy
  garbage collection tied to **Assembly Generations**, two-slot offline rollback, and
  `quarantined` isolation on integrity failure.
- Phase 1 implements the unified manifest, multi-source `Registry`, `Skill` / `MCP Server` /
  `Plugin Hook` runtime, host-managed config and `Managed Secrets`, three-tier `Capability Scope`,
  `Workspace Trust`, conflict diagnostics, and rollback. Phase 2 builds external `Themes`,
  `Bot Templates` / `Automation Templates`, and `Plugin View` / `Sandbox Proxy` on top of the
  reserved manifest fields and seams locked here.
