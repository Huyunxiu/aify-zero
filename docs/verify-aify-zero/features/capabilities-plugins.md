# Capabilities plugins

The Capabilities Page is the home for everything a Session can be given: Plugins (with their
Skills, MCP servers, Hooks, and configuration), standalone Skills, and MCP Servers. Every
row names where it came from (Capability Origin): Built-in, Host, Registry, or Plugin.

## Sub-features

- `Capabilities` in the sidebar opens the `Plugins` section. The top segmented control
  switches between `Plugins`, `Skills`, and `MCP Servers`.
- `Plugins`: origin filter (`All` / `Built-in` / `Plugin` / `Registry`), search, and the global
  `Plugin Hooks` switch. Local-link Plugins show `Local / Dev` and a `Reload now` action.
- `Store`: a static JSON catalogue, an MCP registry, a skill source, or a direct Git/local
  path. Adding a source then browsing shows the items; `Install` opens the unified
  confirmation with the dependency DAG, guard hooks, and required configuration keys.
- The right-hand Drawer has three tabs: `Config & Secrets` (flat config plus masked,
  encrypted Managed Secrets that never echo plaintext), `Components` (fail-closed
  `onError: "deny"` guards need a second confirmation to disable), and `Diagnostics & Rollback`
  (effective-chain diagnostics, upgrade security diff, two-slot offline rollback).
- `Skills` and `MCP Servers` list host, registry, and Plugin contributions together. A
  Plugin-origin skill jumps back into its Drawer; managed MCP servers carry the direct
  exposure switch backed by `UserSettings.directExposureMcpIds`.
- Workspace Trust: a project that declares project plugins shows a review banner. The
  dialog highlights URL config overrides; editing a repo-local plugin or its manifest moves
  the trust fingerprint to `stale-fingerprint` and brings the review banner back.
- Bot Settings has a `Plugins` group at `/bots/$botId/settings/plugins` for the Bot's
  plugin assignment. The Project dialog lists project-local plugin bindings.

## How to get to it (user POV)

Open `Capabilities` in the sidebar. `Plugins` is the default section; switch to `Skills` or
`MCP Servers` with the segmented control. In `Plugins`, use `Local link` for an existing
directory or `Store` for a registry source. Click a Plugin row to open the Drawer.

## Driving it with the guide helper

```bash
vp exec tsx docs/verify-aify-zero/scripts/drive-plugins.ts
```

The driver starts its own stack with the `slow-answer` scenario, writes one screenshot per
state and a final `results.json` under `.e2e/verify/evidence/<stamp>-plugin-capabilities/`,
and checks persisted side effects through the API. A non-zero exit names the first failed
state. The seeded browser case `e2e/plugin-capabilities.e2e.ts` covers the same Slice 7
journey and runs in CI when the Capabilities UI changes.

## Gotchas

- A Session is mounted but hidden behind Capabilities; the composer is still in the DOM.
- `onError: "deny"` guards stay fail-closed until an explicit confirmation or the global
  `Plugin Hooks` switch pauses all hooks.
- The `Store` closes when a unified install confirmation opens; two modal dialogs must
  never be open together.
