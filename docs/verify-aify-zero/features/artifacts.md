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
  Copy-on-Write isolation, and single-file `.html` export. Wave 2 adds pin comments,
  live model context, gated AI completions, offline `.html` export, and `ui.fileViewers`.

## Sub-features

### Outputs and the shared viewer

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

### Artifacts and the Workbench

- Interactive Artifacts opt into persistent JSON storage with
  `capabilities: ["storage"]`. Forked sessions inherit Artifacts and storage
  read-only and copy lazily on write.
- The inline preview shell is the card in the reply. The **Artifacts** workbench is a
  Session panel tab: it lists the Session's Artifacts, opens one revision, and offers
  the same comment and export actions as the inline preview. The sidebar **Artifacts**
  Library page lists Artifacts across Sessions.

### Wave 2 interactions

- **Pinned comments** exist in both the inline preview and the Workbench. In Comment
  mode, clicking an element picks the anchor and opens the comment input. `Add pin` or
  Enter creates the numbered pin with a CSS selector, short quote, and percentage
  coordinates. Pin comments belong to one `(sessionId, artifactKey, revision)`. A Fork
  inherits ancestor pins and writes to its own copy on change. A pin can be open, sent, or
  resolved. **Send to chat** batches only open pins through `ui/message`, wraps the
  selectors, quotes, and coordinates in `<artifact_pin_feedback>` and `<pin_target>`,
  and marks them sent. It fills the Composer as a draft and never sends the message.
  Sent pins stay sent after a reload and are not in the next batch.
- **Live model context** lets an Artifact show its current state to the next model
  turn. `window.aify.setContext(value)` has the highest priority. The
  `@ui-sdk/react/agent` snapshot and subscribe layer is next. The native DOM collector
  is the fallback: it reads visible form values, active items, visible headings, and
  scroll percentage, but skips passwords, hidden/file inputs, `data-agent-secret`, and
  `data-agent-hidden`. The host accepts an update only after user interaction, only
  while the view is visible, and with a 500 ms per-view throttle. Entry cap is 8 KB and
  Session cap is 24 KB with oldest-update eviction.
- **Gated AI completions** require both the Plugin View's `aiComplete` permission and
  the Artifact revision's `capabilities: ["ai"]`. `window.aify.ai.complete(input)`
  and the alias `window.claude.complete(input)` ask the trusted host. The first call
  opens the host dialog **Allow AI completions?** with the model and limits. Cancel
  denies the call; **Allow AI** returns text; the grant bar shows usage and **Revoke**
  makes the next call ask again. Limits are 16 KB input, 2048 output tokens, 10 calls
  per minute, 50 calls per `(sessionId, canonicalId, scopeKey)` (where `scopeKey` is
  `artifactKey` or `viewId`), and one concurrent call per Session. Completions use the
  Session's Bot model or the global default model. The standalone Library page rejects
  AI completions.
- **Offline HTML export** is the default **Export .html** action in the inline preview,
  Workbench, and Library. The file contains pre-transpiled React or local
  `@ui-sdk/web` assets and renders from `file://` with network disabled and zero
  `http(s)` requests. **CDN .html** is the lighter secondary export. **Raw** returns
  the source. The data checkbox is **Data** in the inline preview and **Include data**
  in the Workbench and Library; it appears only for a storage-capable Artifact.
- **`ui.fileViewers`** lets an installed Plugin declare file viewers with extensions
  and MIME types. The Viewer Registry prefers the longest extension (`.slides.md` over
  `.md`), then MIME. A matching plugin shows **Open with** beside the dedicated
  built-in viewer; the plugin becomes the default for generic file-card or code
  previews. Files View line links default to the built-in viewer; `Open with` still
  allows a plugin switch. The chosen viewer is stored per extension in localStorage. A
  file-viewer ticket binds one authorized file and serves it at `/__file`;
  `ui/notifications/file-opened` gives its name, path, media type, byte count, and URL.
  Disabling the Plugin restores the built-in view and removes the switcher.
- **Visibility and containment**: a hidden keep-mounted Plugin View rejects bridge
  actions, including tool calls, `ui/message`, context updates, AI calls, display-mode
  requests, downloads, links, and clipboard writes. A file ticket serves only its bound
  file. For an `untrusted-content` view, `connect-src` is limited to that ticket's
  `/__file`; a `plugin`-trust view can also allow approved domains or its server origin.

## How to get to it (user POV)

Start the `artifacts-and-deliverables` scene, open its Sign-in Link, create a project
pointing to `projectDir` from `.e2e/verify/current.json`, then start a session. The
scene creates only `notes.md`, so put `sales.csv`, `briefing.mp3` (a short MPEG
frame), and `report.html` in `projectDir` before the Outputs step.

- For **Outputs**: send `Create static outputs`, open `Files` → `Outputs`, and inspect
  the `.csv` table, `.mp3` player, and read-only `.html` report.
- For **@aify/artifacts**: then send `Build habit tracker artifact` and interact with
  the inline `aify-view` card. Click `Comment`, pick an element, and add a pin to
  check the prefill path. Reload to confirm storage persistence, click `Export .html`,
  or Fork to confirm Copy-on-Write isolation.
- For the **Workbench**: open `Files` and choose `Artifacts` from the tab chooser (or
  `Add a tab` → `Artifacts` when another panel tab is open). Select the Artifact row
  to open its revision.
- For **file viewers**: open `Capabilities` → `Local link` and link
  `e2e/fixtures/file-viewer-plugin`. The Wave 2 E2E writes `deck.slides.md` and sends
  `Present slides deck`; then use **Open with** in Outputs and in Files View
  (`Add a tab` → `Files` → `deck.slides.md`). A manual scene needs a matching
  presentable file in its project; the shared Wave 1 scene does not create it. The
  fixture viewer shows `Slides Fixture` after it reads `/__file`. To disable it by
  hand, use `Capabilities` → `Plugins`, choose `File Viewer Fixture`, disable it, and
  reload.
- The shared `artifacts-and-deliverables` scene does not produce an `ai` Artifact or
  the live-context next-turn script. Use the self-contained Wave 2 E2E for those
  paths and for the file-viewer fixture.
- To verify decoupling: disable `builtin:@aify/artifacts` in Capabilities, reload, and
  confirm `Outputs` remains visible while `Artifacts` disappears.

## Driving it with the scene and repeatable E2E

The manual scene and Doctor:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario artifacts-and-deliverables
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

The repeatable browser proofs start their own API, web server, and fake provider.
They do not use the recorded `scene.ts` process:

```bash
TMPDIR=/private/tmp vp run e2e e2e/artifacts-wave2.e2e.ts
TMPDIR=/private/tmp vp run e2e e2e/artifacts-and-deliverables.e2e.ts
```

`drive.ts` does not map this feature. Use the scene manually, or use the two E2E files.
To keep a successful trace, screenshot, and scene, set `E2E_KEEP_ARTIFACTS=1`. For one
case:

```bash
TMPDIR=/private/tmp E2E_KEEP_ARTIFACTS=1 vp exec playwright test \
  --config e2e/playwright.config.ts e2e/artifacts-wave2.e2e.ts \
  --grep "sends live Artifact context"
```

Stable selectors:

- Outputs tab panel: `getByRole("tabpanel", { name: /Outputs/u })`.
- Output list row: `[data-part="deliverable-list"] button`.
- Output detail: `[data-part="deliverable-detail"]`.
- Output Strip: `[data-part="deliverable-strip"]`.
- Static HTML iframe: `[data-part="deliverable-html-frame"]`.
- Plugin View iframe: `[data-part="plugin-view-iframe"]`; Workbench iframe title
  `Artifacts`; an opened Artifact preview iframe has the Artifact title.
- Pin controls: `Comment`, `Comment (n)`, input placeholder
  `Describe what to change here...`, `Add pin`, and `Send to chat (n)`.
- Composer prefill bar: `[data-part="plugin-view-prefill-bar"]` with `Replace`,
  `Append`, and `Dismiss`.
- AI consent: `[data-part="plugin-ai-consent-dialog"]` with `Cancel` and `Allow AI`;
  grant bar `[data-part="plugin-ai-grant-bar"]` with `Revoke`.
- File viewer switcher: `[data-part="file-viewer-open-with"]` with `Built-in` and the
  Plugin viewer title. The fixture viewer iframe title is `Slides Fixture`.

### Evidence

The Wave 2 E2E is the repeatable proof. Each case starts a fresh stack and asserts a
failure-sensitive observation:

- **Pins and prefill**: after the first pin, an existing draft stays intact, the user
  message count stays one, and Replace produces exactly one wrapper pair containing
  the selector, quote, and percentage coordinates. A pin body with injected closing
  and opening boundary tags is sanitized: the raw payload is absent and only one
  wrapper pair remains. Reload keeps the sent state. A Workbench batch adds two open
  pins and sends only those two; the earlier sent pin is absent. The Workbench input
  exists only after Comment mode and an element click; both Enter and `Add pin`
  submit it, then it disappears.
- **Live context**: the case waits for `POST /api/rpc/plugin/canvas/updateModelContext`
  to return success after filling an input. The next fake-model turn answers
  `Context received: context-proof-77.` only when the value is in the prompt; the
  fallback answer is `Context missing.`.
- **AI consent**: the dialog is in the top-level host document, not inside the
  sandbox. Cancel displays a denial, Allow returns the fake-model text and shows
  `AI enabled (1/50 calls)`, Revoke removes the grant, and the next call asks again.
  The standalone Library path returns the disabled-completion error.
- **Offline export**: the default `Export .html` download is opened by a fresh browser
  context with network disabled at `file://`. The React counter changes from 0 to 1,
  and the collected `http(s)` request list is empty.
- **File viewers**: Outputs and Files View each make a `GET .../__file` that returns
  200 with the file body. Switching to `Built-in` removes the fixture iframe.
  Disabling the fixture and reloading removes `Open with` while the built-in Markdown
  content remains.
- **Wave 1**: `artifacts-and-deliverables.e2e.ts` covers the static Outputs, the
  read-only HTML sandbox, storage persistence, Fork CoW, and the disappearing
  `Artifacts` panel tab while Outputs survives. Server tests cover the hidden tools,
  Skill, and Library page after disable.

The browser case proves the native input context sync and next-turn delivery. Unit
tests cover `setContext`, agent snapshots, secret filtering, and throttle retries.
The browser case proves the consent copy, deny/allow/revoke, and standalone Library
rejection. Unit tests cover quota exhaustion, concurrency, the missing permission,
and the 16 KB cap. Hidden-view bridge guards have a unit test; the Wave 2 E2E does not
mount a hidden tab.

`E2E_KEEP_ARTIFACTS=1` leaves traces and screenshots in `.e2e/results/` and scenes in
`.e2e/runs/`. Manual proof belongs under `.e2e/verify/evidence/<stamp>/`. A pass must
name the observation that would differ if the behavior were absent.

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
- The scene seeds only `notes.md`. `Create static outputs` needs the three fixture files
  in `projectDir`; send the Outputs phrase before `Build habit tracker artifact` because
  the script consumes rules in order.
- The artifact sandbox does not grant `allow-forms`. Pin controls submit through the
  visible button or Enter, never through native form submission.
- Pin text is user feedback. The Composer must keep `<artifact_pin_feedback>` and
  `<pin_target>` as literal text; do not pass prefill text through an HTML parser.
- A hidden keep-mounted view cannot prefill, change context, use AI, call a tool,
  open a link, download a file, or write the clipboard.
- Live context is absent before interaction and throttled. A manual test must wait
  for the context request before it sends the next message. Password, file, hidden,
  and marked-secret fields never enter the native snapshot.
- AI needs a Bot model or global default model before the call. The Wave 2 E2E sets
  `defaultModel` through `/api/rpc/setting/update`. A standalone Library page has no
  AI completion path even for an `ai` Artifact.
- `Export .html` is the offline file; `CDN .html` is not offline and its React path
  references CDN URLs. The zero-request proof covers the simple React counter
  fixture. The exporter inlines bundled and local assets, but it does not remove
  arbitrary external URLs from authored HTML or code. Check each exported artifact.
- The `fileViewers` fixture is test-only. Link
  `e2e/fixtures/file-viewer-plugin` through `Local link`; disable it and reload to see
  the fallback. A dedicated built-in viewer (for example Markdown) stays the default;
  the plugin is available through **Open with**.
- A pin body with boundary tags is sanitized. The proof is one wrapper pair after
  Replace and the absence of the raw payload, not a claim that the user text is
  unchanged.
- An empty Composer draft is filled directly, so no prefill bar appears. To see the
  `Replace` and `Append` bar, type a draft first. `Send to chat` marks the pins sent
  when `ui/message` is accepted, before the user sends. `Dismiss` drops the pending
  prefill and does not reopen those pins.
- The Workbench comment input is absent until Comment mode and an element click.
  After `Add pin` or Enter, the input disappears again.
- After a page reload, `Files` opens a new-tab chooser. Choose `Artifacts` directly;
  `Add a tab` appears only when another panel tab is already open.
