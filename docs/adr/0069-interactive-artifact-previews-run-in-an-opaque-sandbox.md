# Interactive artifact previews run in an opaque sandbox

The workspace byte outlet (`/api/workspace/file`) enforces `Content-Security-Policy: sandbox; default-src 'none'`
so arbitrary HTML or SVG cannot run scripts on the API origin. Interactive HTML and Generative UI
**Artifacts** need scripts, styles, sibling bundle assets, and read-only external libraries such as
CDN chart or styling scripts, while remaining unable to reach the main application DOM, stored
Access Tokens, or authenticated `/api` endpoints.

Interactive **Artifact** previews render inside an opaque-origin `<iframe sandbox="allow-scripts">`
and never receive `allow-same-origin`. A dedicated read-only byte route
(`GET /api/artifact/:sessionId/:revisionId/*`) looks up `(sessionId, revisionId, relativePath)` in
the database allowlist and serves immutable objects with `X-Content-Type-Options: nosniff`,
`Cache-Control: private, max-age=31536000, immutable`, `Access-Control-Allow-Origin: *` (with no
credentials), a preview CSP allowing bundle assets and read-only `https:`/`data:`/`blob:` resources
with `form-action 'none'`, and HTTP `Range` (`206 Partial Content`) streaming so video previews seek
without buffering whole files. `/api/workspace/file` keeps its strict CSP unchanged.

The `Artifacts View` owns the session deliverable list and revision controls while sharing its
rich-media preview renderers with `Files View`. The `Artifact Strip` at the bottom of an assistant
turn surfaces new or updated artifacts without auto-opening a closed panel; when the `Artifacts View`
is already open, it follows the latest revision automatically. V1 renders six browser-native formats
in-app (images and SVG with gallery navigation, interactive HTML with preview/source toggle, video,
rendered Markdown, PDF, and CSV) and keeps Office documents (`.pptx`, `.docx`, `.xlsx`) as versioned
cards with download and desktop OS open.

## Considered Options

- **Relax CSP on `/api/workspace/file`**: weakens the security boundary for arbitrary workspace HTML
  and SVG opened from `Files View`.
- **Add `allow-same-origin` to the preview iframe**: lets generated scripts read main-app storage,
  including Access Tokens, and call authenticated API routes directly.
- **Block all external CDN requests**: prevents Generative UI pages from loading common chart or
  icon libraries unless inlined in full.
- **Embed heavy in-app Office renderers in V1**: adds large parser dependencies with fragile layout
  fidelity for complex slides and documents.
- **Auto-open the panel on every artifact**: disrupts code-first or text-first turns when the
  Operator intentionally closed the panel.

## Consequences

- Stored Access Tokens and authenticated `/api` routes stay unreachable from previewed HTML.
- `/api/workspace/file` keeps its `default-src 'none'` sandbox without regression.
- Video playback supports instant seeking via HTTP `Range` (`206 Partial Content`).
- Interactive HTML previews cannot rely on same-origin storage (`localStorage`) or local API calls.
