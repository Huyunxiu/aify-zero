# External Open

External Open opens a local Workspace file, Workspace directory, or materialized
**Deliverable** in an installed operating-system application, or reveals it in the OS file
manager. It is separate from the in-app **Viewer Registry** (`Open with`) switcher that
selects a Plugin file viewer.

## Sub-features

- **Split button**: Files View header, Review View header, Outputs detail toolbar
  (`DeliverableExportControls`), Output Page, and FileCardPreview. The primary button
  shows the preferred or default app icon and opens the target in one click. The dropdown
  lists up to about six primary apps, an **Other apps** submenu for overflow, and
  **Show in Finder** / **Show in folder** at the bottom.
- **Smart header target**: Files View and Review View target the selected file when a file
  is active, otherwise the Workspace root directory.
- **Tree context menu**: right-click a file or folder node in Files View or Review View to
  open that exact node with matching apps or reveal it. The menu stays inside the viewport
  when it opens near an edge, grows after asynchronous discovery, or expands Other apps.
  On open it focuses the first menu item; ArrowDown, ArrowUp, Home, End, and Escape work.
- **Discovery**: queries by descriptor (`kind`, `filename`, optional `mediaType`), not by a
  materialized path. On macOS, LaunchServices (`NSWorkspace` + `UTType`) returns type-matched
  apps; `.ts`/`.tsx`/`.mts`/`.cts` and extensionless `Dockerfile`/`Makefile`/`.env` files use
  semantic text/source UTIs instead of MPEG-2 video. Apps deduplicate by bundle ID, prefer
  `/Applications` and `/System/Applications`, and show distinct 32 px `NSWorkspace` icons
  (Electron `app.getFileIcon` is the fallback). Windows and Linux return the system default
  action and Show in folder behind the same provider seam.
- **Preferences**: the last chosen app is stored in `localStorage` under
  `external-open-app-prefs` per extension (`ext:.ts`, `ext:.md`, ...), with one shared `text`
  key for extensionless text files and a dedicated `directory` key for folders. The
  preference survives a reload.
- **Deliverable materialization**: External Open resolves a Deliverable path lazily through
  `deliverable.prepareLocalOpen` when the operator clicks open or reveal. It never passes
  `localEntryPaths` (an extensionless SHA-256 object path) to the OS.
- **Guards**: Web without the desktop bridge and Desktop attached to a non-loopback server
  hide the External Open UI. Every External Open IPC checks `assertTrustedFrame` (main frame
  and trusted document; rejects `aify-sandbox://` and subframes), accepts only app IDs
  registered by main-process discovery, launches with `execFile` argument arrays and `--`,
  rejects direct execution of executables and installers (only an explicit non-terminal app
  or reveal is allowed), and surfaces failures with `toast.error` instead of copying a path
  to the clipboard.

## How to get to it (user POV)

Open the app in the desktop shell attached to a loopback server, create a project and a
session, then open `Files` in the session panel. The split button sits in the Files View
header. Select a file in the tree to change its target; right-click any file or folder for
the context menu. Switch to `Changes` to use the same controls in Review View. Open `Outputs`
and choose a Deliverable to see the toolbar split button. Choose another app from the
dropdown to change the remembered app; click **Show in Finder** to reveal the target.

## Driving it with the scene and repeatable E2E

The repeatable browser proof injects a deterministic desktop bridge and starts its own
stack:

```bash
vp run e2e e2e/external-open.e2e.ts
```

It covers Files View and Review View split buttons, the smart header target, per-extension
preference persistence across reload, the restricted `.dmg` dropdown, tree context menus
(in viewport, keyboard, reveal, cold async discovery near the bottom edge), and Outputs lazy
Deliverable materialization (`prepareLocalOpen`).

For the real macOS desktop shell, use the shared desktop scene helper. `--smoke` checks the
trusted document, the bridge methods, and one directory discovery, then stops:

```bash
vp exec tsx docs/verify-aify-zero/scripts/desktop-scene.ts --scenario edit-then-answer --smoke
```

Without `--smoke` the helper holds the scene until SIGINT or SIGTERM. It prints `runDir`
(the workspace is `runDir/project`) and the evidence directory. Use the real Electron window
to check LaunchServices lists, distinct app icons, real launches, and Show in Finder. See
[Desktop acceptance](../../development/desktop-acceptance.md) for the exported helper API
and gotchas.

Stable selectors:

- Split button root: `[data-part="external-open-button"]`; dropdown trigger `Choose app to
open`; primary button accessible name `Open with <app>` or `Show in Finder`.
- Menus: `[data-part="menu"]`; on tree context menus the root also carries
  `data-file-tree-context-menu-root="true"`.
- Outputs detail: `[data-part="deliverable-detail"]`; tree items: `role="treeitem"`.
- Preferences: `localStorage["external-open-app-prefs"]`.

## Gotchas

- `window.aifyDesktop` is frozen in the Electron preload. Use the main-process inspector
  from `desktop-scene.ts` to observe `shell.showItemInFolder`; do not redefine bridge
  methods in the renderer.
- The tree context menu portals to `document.body`. Inside the `@pierre/trees` shadow DOM,
  the tree key handler blocks Arrow/Home/End and the React wrapper does not focus the menu
  on open, so the menu owns its native key listener and initial focus.
- Discovery is asynchronous. The menu re-measures and clamps when the app list or Other
  apps submenu changes height; do not clamp only on open.
- `.ts` files on macOS default to MPEG-2 transport stream without semantic UTI
  normalization. Keep the classifier's source/text UTI candidates before extension lookup.
- Use `deliverable.prepareLocalOpen` for Deliverables. `localEntryPaths` points at an
  extensionless SHA-256 blob and is not a user file path.
- The acceptance run is `electron-forge start` development mode, not a packaged/notarized
  `.app`. Windows/Linux live behavior is not covered; only the fallback adapter unit tests
  exist.
- Pre-existing unrelated notes: Electron attach mode can return 401 for `/api/workspace/file`
  previews; remote-attached sessions can show "The requested chat was not found" while the
  guard still hides controls and rejects IPCs.
