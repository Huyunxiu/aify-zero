# Plugin canvas foundation separates always-on Deliverables from swappable Built-in Plugins

Aify Zero splits session outputs into two distinct responsibilities: always-on kernel
**Deliverables** (static file outputs classified with an OS two-layer model) and interactive
creative canvases delivered as **Built-in Plugins** (such as `@aify/artifacts`) on top
of one shared **Plugin View** and **Sandbox Proxy** platform. This refines ADR-0089, which kept
Artifacts inside the kernel **Extension** layer.

## Architecture Decisions

- **Separate always-on kernel `Deliverable` from swappable interactive `Built-in Plugin`.**
  Kernel **Deliverables** stay always enabled so Operators always see session-generated
  files (CSV tables, PDFs, images, audio, video, code, or read-only static HTML reports).
  Interactive creative apps (React/HTML now, and future Whiteboard, Slides, Docs, or Sheets
  formats) move into **Built-in Plugins** declared with standard `aify-plugin.json`
  manifests. Disabling `@aify/artifacts` yields the interactive canvas to third-party
  **Plugins** such as `open-artifacts` without disrupting basic file awareness.
- **One host canvas built on SEP-1865 (`2026-01-26`) and `Sandbox Proxy`.**
  Third-party **Plugins** and **Built-in Plugins** share one JSON-RPC 2.0 `postMessage` bridge and
  one isolated **Sandbox Proxy**. Desktop serves views from `aify-sandbox://<canonical-hash>/` with
  `nodeIntegrationInSubFrames: false`. Web uses a single-port opaque sandbox and upgrades to a
  double-iframe proxy when `AIFY_SANDBOX_ORIGIN` is configured. The host provides a `3+1` slot
  layout: in-transcript `ui.toolViews` (`Framed + Dock` plus `input-streaming` progress cards),
  `Session Panel` `ui.panelTabs`, `operator`-scoped `ui.pages`, and on-demand fullscreen.
  `aify-plugin.json` reserves `ui.fileViewers` (matching file extensions and MIME types) so future
  plugins can claim preview or editing inside kernel **Deliverables** and `Files View`.
- **Two-tier sandbox trust model (`plugin` vs `untrusted-content`).**
  Every **Plugin View** declares `trust: "plugin" | "untrusted-content"` (default `"plugin"`).
  Views marked `"untrusted-content"` (such as AI-generated web apps) enforce no network egress
  (`default-src 'none'`, `connect-src 'none'`, no third-party domain consent override), an opaque
  origin without `allow-same-origin`, no embedded credentials, and an explicit per-view
  `tools/call` allowlist on top of the full **Approval Policy**, **Allow Rule**, and **Plugin
  Hook** pipeline.
- **Plugin-agnostic `Inline View` placement (`aify-view`).**
  Any assistant turn may embed any **Plugin View** between prose paragraphs using a plain
  `aify-view` fenced Markdown block (`<id>` or `id` / `height` lines). The host deduplicates
  embedded views against bottom tool-view cards and enforces a session-scoped cap on active
  inline iframes with viewport-proximity lazy loading. Direct streaming-DSL fences (such as
  future `openui` or `json-render`) remain separate additive renderers.
- **In-process MCP transport and generic session context for `Built-in Plugins`.**
  Bundled **Built-in Plugins** (`Origin: builtin`) validate the same `aify-plugin.json` manifest
  as external **Plugins** but run over an in-process MCP transport (no extra subprocesses), may
  declare `exposure: "direct"` for bundled core tools, cannot be uninstalled, and can be disabled
  globally on the **Capabilities Page** or per **Bot**. The host passes generic read-only session
  context (`sessionId`, `ancestorSessionIds`, `botId`, `projectId`, `workspaceDir`) so plugins
  handle Fork ancestry without kernel-specific reference tables.

## Considered Options

- **Keep interactive Artifacts inside the kernel and add a second `postMessage` bridge.**
  Rejected because it duplicates the SEP-1865 **Sandbox Proxy** planned for Plugins and keeps
  third-party Artifact **Plugins** subordinate to built-in ones.
- **Move all static file outputs (`CSV`, `PDF`, `Image`) into a disableable Artifact plugin.**
  Rejected because disabling `@aify/artifacts` to switch to `open-artifacts` would hide ordinary
  session file outputs.
- **Spawn child `stdio` processes for `Built-in Plugins`.**
  Rejected because extra subprocesses complicate Desktop packaging, add startup latency, and force
  extra discovery turns when core tools could run in-process with `exposure: "direct"`.
- **Encode runtime names inside the inline fence header (for example `aify-view(react)`).**
  Rejected because the fence is a runtime-agnostic frame pointing to a resolved view handle;
  changing the rendering engine inside a **Plugin View** must never change prose placement syntax.

## Consequences

- ADR-0089's rule keeping Artifacts inside kernel **Extensions** is superseded for interactive
  creative apps; kernel static file delivery stays always-on as **Deliverables** (to be aligned to
  the OS two-layer model in the `@aify/artifacts` Wave 1 milestone).
- `McpManager` and `McpConnection` accept a runtime-only in-process MCP transport (never added to
  persisted `mcpServerSchema`) and preserve MCP tool `_meta` plus resource reading for SEP-1865.
- `apps/desktop` registers `aify-sandbox` alongside `aify-app` in the single
  `protocol.registerSchemesAsPrivileged` call, keeps `aify-sandbox://` out of `isTrustedDocument`,
  and adds subframe navigation guards.
- Dynamic `ui/update-model-context` tail entries live behind a `priority: 120` instructions
  section with `excludeFromPrefixDigest: true` so they never break prompt prefix caching.
