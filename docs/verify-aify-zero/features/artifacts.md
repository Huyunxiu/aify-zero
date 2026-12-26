# Outputs and Interactive Artifacts

Aify Zero splits static file delivery and interactive creative Artifacts into two
separate layers:

- **Outputs** (kernel **Deliverable** via `present-deliverable`): always-on static
  files and bundles (9 OS categories: `image`, `audio`, `video`, `document`,
  `spreadsheet`, `presentation`, `code`, `bundle`, `file`) rendered through the shared
  Extension/MIME **Viewer Registry** in **Outputs** and **Files View**.
- **Artifacts** (official Built-in Plugin `@aify/artifacts` via `present_artifact`):
  swappable interactive React (`react-v1`) and `@ui-sdk/web` HTML apps with inline
  `aify-view` embedding, immutable revisions, opt-in `window.aify.storage`, Fork
  Copy-on-Write isolation, and portable `.html` export.

## Sub-features

- A turn that calls `present-deliverable` shows an **Output Strip** (`v<n>` badge).
  Selecting a card opens the **Outputs View** with that row highlighted; selecting the
  row opens a sibling Output Detail Tab.
- **Outputs View** and **Files View** share the same **Viewer Registry**: image and
  multi-image gallery, HTML5 audio, video, PDF, Markdown, CSV/TSV table, read-only
  static HTML through the host Sandbox Proxy (`sandbox="allow-scripts"`, never
  `allow-same-origin`), code view, and generic download card.
- Disabling `@aify/artifacts` hides its tools, `artifacts` Skill, `Artifacts` panel
  tab, and sidebar `Artifacts` Library page. Kernel **Outputs** stays available.
- `@aify/artifacts` serves pre-bundled offline `react-v1` and `@ui-sdk/web` assets
  under `/api/plugin-sandbox/builtin-assets/@aify/artifacts/` with strict
  `untrusted-content` CSP (`connect-src 'none'`).
- Interactive Artifacts opt into persistent JSON storage with
  `capabilities: ["storage"]`. Forked sessions inherit Artifacts and storage
  read-only and copy lazily on write.

## How to get to it (user POV)

Start the `artifacts-and-deliverables` scene and open its Sign-in Link. Create a
project pointing to `projectDir` from `.e2e/verify/current.json`, then start a session.

- For **Outputs**: send `Create static outputs`, open `Files` → `Outputs`, and inspect
  the `.csv` table, `.mp3` player, and read-only `.html` report.
- For **@aify/artifacts**: send `Build habit tracker artifact` and interact with the
  inline `aify-view` card. Reload to confirm storage persistence, export `.html`, or
  Fork to confirm Copy-on-Write isolation.
- To verify decoupling: disable `builtin:@aify/artifacts` in Capabilities, reload, and
  confirm `Outputs` remains visible while `Artifacts` disappears.

## Driving it with the scene

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario artifacts-and-deliverables
```

The end-to-end test file is:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/artifacts-and-deliverables.e2e.ts
```

Useful selectors:

- Outputs tab panel: `getByRole("tabpanel", { name: /Outputs/u })`.
- Output list row: `[data-part="deliverable-list"] button`.
- Output detail: `[data-part="deliverable-detail"]`.
- Output Strip: `[data-part="deliverable-strip"]`.
- Static HTML iframe: `[data-part="deliverable-html-frame"]`.
- Plugin View iframe: `[data-part="plugin-view-iframe"]`.

## Gotchas

- Direct `/api/deliverable/.../*.html` requests intentionally omit `allow-scripts`
  (`sandbox; default-src 'none'; ...`). Interactive and read-only rendered HTML
  previews go through `/api/plugin-sandbox/render/:ticket` with `connect-src 'none'`.
- Nested `srcdoc` iframes inside `@aify/artifacts` rely on the
  `<meta name="aify-builtin-assets">` tag injected by the Sandbox Proxy route so
  `react-v1` imports resolve against the active host origin.
- `DELIVERABLE_UI_FEATURES` currently hides `Archive`, `Restore to workspace`, the
  standalone Output Page trigger, and revision pills while keeping their backing routes
  and unit tests intact.
