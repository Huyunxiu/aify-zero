# Glossary Map

This repository uses a multi-context layout. Each term has one definition in one context,
and the other contexts use the same word.

## Contexts

- [packages/ui](./packages/ui/GLOSSARY.md): the session panel and its views (files, changes,
  terminal, artifacts).
- [packages/agent](./packages/agent/GLOSSARY.md): the model loop in a session, and the
  tools, MCP servers, and extensions that enter that loop.
- [packages/server](./packages/server/GLOSSARY.md): bots, settings, projects, session rows, and
  credentials; this file defines Bot, Default Bot, Bot Home, Bot Workspace, model, and provider;
  how the browser gets the credential of the local API.
- [packages/db](./packages/db/GLOSSARY.md): the table structure and its version history;
  migration, migration history, and baseline in the database context follow this file.
- [packages/sandbox](./packages/sandbox/GLOSSARY.md): where a tool runs, and which files it
  reads and writes; only this file defines the difference between the sandbox and the
  sandbox adapter.
- [apps/desktop](./apps/desktop/GLOSSARY.md): the window, the tray, and the system notice; this
  file defines Icon Role, App Icon, Tray Icon, and Logo Source.

## Relationships

- **packages/server → packages/ui**: `Side Session` and `Promote` are defined in
  `packages/server/GLOSSARY.md`. The panel shows one in its `Side Session View`, and it
  does not make a second word for it.
- **packages/ui ↔ packages/server**: the server counts changes and baselines with the same
  words. The vocabulary is only in `packages/ui/GLOSSARY.md`, and the server does not make
  its own word. (Note: "baseline" here means the baseline of a change comparison. It is not
  the database "baseline" in `packages/db`.)
- **packages/ui ↔ packages/server**: `Shortcut` is defined in `packages/ui/GLOSSARY.md`.
  The server keeps only the overrides that the Operator saved, inside user settings. It
  does not make a second word for a key combination.
- **packages/agent → packages/ui**: the names of the transcript, the tools, and the MCP tools
  appear in the session panel. The panel shows them with the same words and does not make a
  new word. "Approval Policy", "Approval Judge", and "Allow Rule" follow
  `packages/agent/GLOSSARY.md`, and the interface does not make a "permission mode" or
  "auto mode".
- **packages/ui ↔ packages/agent-client ↔ packages/agent**: `packages/agent-client` defines
  the value set of the approval policy. The interface uses this set for its options, the
  server uses it to guard the input, and the agent package uses it to decide.
  `packages/db` does not depend on the protocol package: that column keeps the same literals,
  and its comment names the object that it aligns with.
- **packages/agent ↔ packages/server**: the "authorization token" of MCP belongs to a
  third-party server. The Access Token of the local API belongs to this machine, and every
  device holds one. Do not mix these words.
- **packages/server ↔ packages/agent**: the runner starts a run, and the run executes in a
  session. Turn, transcript, run, inbox, inbox item, outbox, delivery, runner, and paused all
  follow `packages/agent/GLOSSARY.md`. The inbox is the inbound side; do not mix it with the
  outbox.
- **apps/desktop ← packages/agent**: the desktop does one thing: it changes one "delivery"
  into one system notification. It does not call an outbox item a "notification".
  "Notification" stays with the "completion notice" of `packages/agent`. The desktop names only
  its own shell: App Icon, Tray Icon, and Logo Source.
- **packages/db ← packages/server**: the server applies the migrations at startup, and it
  does not serve if a migration fails. "Migration" and "migration history" follow only
  `packages/db/GLOSSARY.md`. "Baseline" follows that file in the database context, and
  `packages/ui/GLOSSARY.md` in the change-comparison context.
- **packages/server → packages/agent**: "time zone" has its definition only in
  `packages/server/GLOSSARY.md`. The rule of a schedule holds a copy, and that copy does not
  follow the setting after it is written.
- **packages/agent → packages/sandbox**: a tool knows only the sandbox, not a specific
  environment. If the sandbox lacks a capability, the matching tool does not register; it
  does not register and then report an error.
- **packages/sandbox ↔ packages/server**: the server decides which adapter a session uses,
  and when it reuses that adapter. "Sandbox" and "sandbox adapter" follow only
  `packages/sandbox/GLOSSARY.md`, and they are not "provider": that word already belongs to
  the model in `packages/server/GLOSSARY.md`.
- **packages/server → packages/agent, packages/ui**: `Automation`, `Automation Session`,
  `Output Mode`, `Recurrence Rule`, and `Firing Window` are defined in
  `packages/server/GLOSSARY.md`. The `automation-*` tools, the
  Automations page, and the sidebar folder use those words, and they do not make "schedule"
  or "recurring timer" a second name. `Timer` stays one one-shot wake-up in
  `packages/agent/GLOSSARY.md`.
- **packages/server → packages/agent, packages/ui**: `Bot`, `Default Bot`, `Bot Home`, and
  `Bot Workspace` are defined in `packages/server/GLOSSARY.md`. They are distinct from the
  model loop (`packages/agent/GLOSSARY.md`), and UI views use `Bot` rather than `Agent`.
- **packages/server → packages/agent, packages/ui**: `Memory`, `Memory Scope`, `Pinned Memory`,
  `Memory Index`, `Memory Note`, `Memory Adapter`, `Dreaming`, and `Memory Model` are defined in
  `packages/server/GLOSSARY.md`. `Memory Snapshot`, `Transcript Recall`, and `Memory Tool` are
  defined in `packages/agent/GLOSSARY.md`. The memory extension and the Context Breakdown's `Memory`
  category follow these terms, and the server keeps the storage engine behind the `Memory Adapter`.
- **packages/agent → packages/ui, packages/server**: `Artifact`, `Artifact Revision`, and
  `Deliverable` are defined in `packages/agent/GLOSSARY.md`. The `Outputs View`, `Output Strip`,
  `Output Detail Tab`, `Output Page`, and `Viewer Registry` (`packages/ui/GLOSSARY.md`) and the
  server's deliverable routes use `Deliverable` (`Outputs`); `Artifact` stays reserved for
  interactive creative canvases provided by `@aify/artifacts` or third-party **Plugins**.
- **packages/agent ↔ packages/server → packages/ui**: `Skill`, `Built-in Skill`, `MCP Server`,
  `Extension`, and `Plugin Hook` live in `packages/agent/GLOSSARY.md`; `MCP Host`, `Plugin`,
  `Built-in Plugin`, `Plugin Manifest`, `Registry`, `Registry Item`, `Install Record`,
  `Install Revision`, `Capability Origin`, `Capability Scope`, `Managed Secret`,
  `Workspace Trust`, `Bot Template`, and `Automation Template` live in `packages/server/GLOSSARY.md`.
  The `Capabilities Page`, `Theme`, `Plugin View`, `Inline View`, and `Sandbox Proxy` live in
  `packages/ui/GLOSSARY.md`. `Extension` remains kernel-internal only; external capabilities enter
  solely through `Plugin` or `Registry` and never mix with `Tool Catalog`, `Provider Key`,
  `Authorization Token`, `Access Token`, or `Artifact Revision`.
- **packages/agent ↔ packages/agent-client ↔ packages/server → packages/ui**: `Run Guard` and
  `Equivalent Tokens` are defined in `packages/agent/GLOSSARY.md`. `packages/agent-client`
  holds the settings schemas, cascade resolver, and `InterruptReason` literals; the server
  persists overrides across Global settings, Bots, and Automations (`packages/db` aligns via
  comments); the UI renders localized interruption status and budget inputs with the same
  terms.
- **packages/agent ↔ packages/agent-client ↔ packages/server → packages/ui**: `Trace`,
  `Span`, and `View Projection` are defined in `packages/agent/GLOSSARY.md`, and `Trace View`
  is defined in `packages/ui/GLOSSARY.md`. The Session Event Log remains the only truth;
  `packages/server` maintains derived SQLite span, step-facet, and step-tag indexes and serves
  both the UI `Trace View` and read-only Assistant trace tools from one query service.
- **packages/server ↔ packages/sandbox → packages/agent, packages/ui**: `Computer`,
  `Local Computer`, `Remote Computer`, `Pairing Code`, and `Computer Token` are defined in
  `packages/server/GLOSSARY.md`; `Worker` and `Isolation Tier` are defined in
  `packages/sandbox/GLOSSARY.md`. The server control plane owns sessions, Bots, Memory, and
  approvals, while each `Computer` runs one `Worker` that supplies the session `Sandbox`,
  workspace file reads, Git review commands, interactive terminal PTY, and computer-local or
  project-local `stdio` MCP execution.
