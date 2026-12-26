# Plugin local-link

`local-link` connects one local directory as a Plugin or standalone Skill. The Install
Record stores the absolute directory path, and the host watches its manifest, skill, MCP,
and hook files. A broken manifest keeps the Install Record and `${PLUGIN_DATA}` and
recovers after the files are fixed.

## Sub-features

- `plugin/linkLocal` accepts a directory with `aify-plugin.json`, an `agent-plugins.org`
  `plugin.json`, or a standalone root `SKILL.md`.
- A linked Plugin lists its Skills and active MCP Servers in `plugin/get` and `plugin/list`.
- The watcher applies Skill edits on the next Run. MCP edits reconcile through `McpHost`.
- `plugin/reload` and `plugin/reloadAll` reload without a file change.
- A broken record keeps its ledger row and `${PLUGIN_DATA}` and returns to `active` when
  the manifest is fixed.
- Escaping symlinks and `..` references are rejected.

## How to get to it (user POV)

Open `Capabilities` in the sidebar and stay on the `Plugins` section. Select `Local link`,
enter an absolute directory path, and choose `Link directory`. The new Plugin opens in the
right-hand Drawer with the `Local / Dev` badge; `Reload now` reloads it after a disk edit,
and `Enable`/the switch toggles it. A project that needs a trust review shows a Workspace
Trust banner above the Plugin list.

The `plugin/*` RPC routes remain the API behind that page. The verification helpers drive
both the browser path (`docs/verify-aify-zero/scripts/drive-plugins.ts`) and the ledger
path (`docs/verify-aify-zero/scripts/plugin-local-link.ts`).

## Driving it with the guide helper

```bash
vp exec tsx docs/verify-aify-zero/scripts/plugin-local-link.ts
```

The helper starts its own stack with `docs/verify-aify-zero/scenes/plugin-local-link.json`
and writes evidence under `.e2e/verify/evidence/<stamp>-plugin-local-link/`.

It creates a native Plugin directory, an `agent-plugins.org` directory, a standalone
`SKILL.md` directory, and one directory with an escaping `SKILL.md` symlink. It links the
three valid directories through the public RPC and asserts that the ledger has three
`local-link` rows with absolute `local_path`, no managed-copy directory, and one real
`plugin-data/<installId>` directory per row. The malicious directory must return
`PLUGIN_PATH_CONTAINMENT_VIOLATION` and leave the ledger unchanged.

The helper then runs chat turns through the fake provider. The first Run must list all
three Skills and load the alpha body. It edits the alpha `SKILL.md`; the next Run in the
same session must show the new description, and a fresh session must load the new body.
It writes a sentinel into `${PLUGIN_DATA}`, corrupts the native manifest, and asserts
that the record is `broken`, all three ledger rows survive, and the sentinel stays. After
it restores the manifest, the record must be `active` and a new Run must load the alpha
body again.

The packaged-server host-version smoke is separate. Run
`vp run verify:server-package` after `vp run @workspace/server-app#build`.

## Gotchas

- The `load-skill` tool takes `skill`, not `name`.
- A Session remembers a loaded skill. Use a fresh Session to prove an edited skill body.
- The fake provider needs a separate non-stream rule for each Session title.
- Poll `plugin/get` for the watcher result. Do not rely on a fixed sleep.
