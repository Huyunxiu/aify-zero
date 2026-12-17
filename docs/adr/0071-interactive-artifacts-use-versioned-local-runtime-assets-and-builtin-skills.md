# Interactive artifacts use versioned local runtime assets and built-in skills

Interactive HTML **Artifacts** run inside an opaque-origin `<iframe sandbox="allow-scripts">`
(ADR 0069) and often need UI primitives (`@ui-sdk/web`) without a workspace bundler step. Pointing
generated HTML at external CDN URLs (`https://ui-sdk.dev/...`) breaks offline usage and allows
unpinned aliases to drift across historical **Artifact Revisions**, while embedding authoring
guides directly in the `present-artifact` tool schema inflates context occupancy on every model
step.

The API server hosts a build-time bundled, version-pinned `@ui-sdk/web` JavaScript and CSS runtime
under an unauthenticated, CORS-open, immutable public asset route
(`/api/artifact-assets/ui-sdk-web@<version>/web.js` and `web.css`) directly from embedded server
assets. Interactive HTML authoring instructions live in an on-demand **Built-in Skill**
(`artifact-html`) that supplies the exact pinned asset paths, while a unit test locks the serialized
`present-artifact` tool definition below 3 KB.

## Considered Options

- **Reference external `ui-sdk.dev` CDN scripts**: fails offline or behind restricted networks and
  can break if a floating tag changes upstream.
- **Inline the full `@ui-sdk/web` bundle into every HTML snapshot**: duplicates hundreds of
  kilobytes into every HTML **Artifact Revision** and clutters `source` view inspection.
- **Read `@ui-sdk/web` from `node_modules` on disk at request time**: breaks single-file server
  bundles (`apps/server` and packaged Desktop `server-entry.cjs`).
- **Keep HTML authoring guides inside `present-artifact` tool descriptions**: charges prompt tokens
  on every turn even when the session never creates HTML **Artifacts**.

## Consequences

- Interactive HTML **Artifacts** render offline in both browser and Desktop shells with
  deterministic, version-pinned `@ui-sdk/web` behavior.
- Single-file HTML downloads opened directly via `file://` cannot resolve server-relative
  `/api/artifact-assets/...` URLs unless a self-contained export mode is added later.
- **Built-in Skills** rank below project, Bot, and global skills (`project > bot > global > builtin`)
  so users can override `artifact-html` while still keeping it available when `globalMode` is
  `none`.
