# Capabilities Page separates capability kind from origin

The **Capabilities Page** (`/capabilities`) organizes shared capabilities by **kind** (`Plugins`,
`Skills`, and `MCP Servers`) in a declarative section registry inside the main pane
(`HIDES_SESSION`), while tagging each item with its four-value **Capability Origin** (`builtin`,
`host`, `registry`, or `plugin`) plus an orthogonal `Local / Dev` state for `local-link` installs
(see ADR-0089). Global **Skill** disablement is stored as `disabledGlobalSkills` in User Settings
and filters only the host global scan layer, keeping Bot selections, Bot-private Skills, Project
Skills, and **Built-in Skills** intact.

## Considered Options

- **Keep global MCP Servers in Settings and add a separate global Skills tab in Settings.** That
  approach hides shared capabilities behind an overlay dialog (`COVERS_SESSION`) and duplicates
  navigation when **Plugins** arrive.
- **Copy plugin-provided or registry-installed Skills and MCP Servers into user configuration on
  install.** Copying creates stale duplicates, breaks clean uninstall, and hides which **Plugin**
  or **Registry** item owns a colliding name.
- **Organize by kind with explicit origin attribution (chosen).** The unified `Plugins` section
  manages whole **Plugin** installs, upgrades, configuration, and rollbacks, while the `Skills`
  and `MCP Servers` sections display `builtin`, `host`, standalone `registry` (manageable in
  place), and read-only `plugin` contributions side by side with shadowing and conflict
  diagnostics.
- **Mutate per-Bot `selected` lists when globally disabling a Skill.** That destroys the
  Operator's saved assignments; a separate global master switch lets re-enabling restore every Bot
  automatically.

## Consequences

- Legacy `/settings/mcp` redirects to `/capabilities/mcp`, and Settings no longer lists MCP.
- `Capabilities` reads Bot assignments through a narrow projection (`listCapabilityAssignments`)
  and updates global MCP inheritance through `updateGlobalMcp`, so private `mcp.servers` and `env`
  credentials never leave the server for global assignment actions.
- `disabledGlobalSkills` suppresses only `category === "global"` inside `SkillManager.scan`, so
  disabling a global override of a **Built-in Skill** restores the built-in copy (ADR-0071).
- `McpHost` remains the single authority for uniqueness checks and reconciliation before save
  (ADR-0047).
