---
name: artifacts
description: Build interactive React (react-v1) and HTML (@ui-sdk/web) Artifacts with inline aify-view placement, theme inheritance, and opt-in persistent storage.
---

# Interactive Artifacts (`@aify/artifacts`)

Use `@aify/artifacts` (`present_artifact`) for interactive creative applications, dashboards, calculators, trackers, and 2D/3D visualizations.

## Boundary vs Kernel Outputs (`present-deliverable`)

- Use `present-deliverable` for static files and bundles (CSV/TSV, PDF, images, audio, video, code files, Office documents, or read-only static HTML reports).
- Use `present_artifact` for interactive React or HTML applications.

## Formats

- `react` (`react-v1`): single-file `.tsx`/`.jsx` (or multi-file bundle) with default export component, transpiled offline by `sucrase` and styled by local `@tailwindcss/browser`.
- `html` (`ui-sdk-web@0.1.0-beta.25`): interactive HTML using locally hosted `@ui-sdk/web` components (stable alias `/api/plugin-sandbox/builtin-assets/@aify/artifacts/ui-sdk-web/web.js` and `web.css`, or versioned `/api/plugin-sandbox/builtin-assets/@aify/artifacts/ui-sdk-web@0.1.0-beta.25/web.js`).

## Inline Placement (`aify-view`)

After calling `present_artifact`, embed the interactive card between prose paragraphs using a plain `aify-view` fenced block with the returned view handle:

````markdown
```aify-view
v-1234abcd
```
````

## Offline `react-v1` Libraries (`importmap`)

Only these pre-bundled libraries are available offline:

- `react`
- `react-dom`
- `@ui-sdk/react` (import subpaths such as `@ui-sdk/react/tabs`, `@ui-sdk/react/dialog`)
- `lucide-react`
- `recharts`
- `d3`
- `three`
- `papaparse`

## Theme Tokens and Custom Design

Generated Artifacts inherit the host's active light/dark mode and `--aify-*` Theme Tokens by default (`bg-background`, `text-foreground`, `bg-card`, `text-primary`, `bg-muted`, `border-border`). Custom styles or an explicit `DESIGN.md` direction override those defaults.

## Opt-In Persistent Storage (`storage`)

Pass `capabilities: ["storage"]` when an Artifact must persist user data across reloads and UI revisions (`v1` -> `v2`). Use `window.aify.storage`:

- `await window.aify.storage.get(key)`
- `await window.aify.storage.set(key, jsonValue)`
- `await window.aify.storage.delete(key)`
- `await window.aify.storage.list(prefix?)`

Quotas: normalized relative key (`<= 256` chars, no `..`), valid JSON only, `<= 256 KB` per record, `<= 200` records per Artifact, and `<= 4 MB` total per Artifact.

## Incremental Revisions

Reuse the same `key` when iterating. Pass `carryFromPrevious: true` with changed `files` (or `code`), optional `removePaths`, and `baseRevision` for optimistic concurrency. Omitting `capabilities` with `carryFromPrevious: true` inherits the previous revision's capabilities.
