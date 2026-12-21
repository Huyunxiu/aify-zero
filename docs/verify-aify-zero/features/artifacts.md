# Artifacts

An Artifact is a deliverable that the assistant presents from files in the session
workspace. This file covers the Artifacts View, its sibling Artifact Detail Tabs,
revisions, the Gallery, and the HTML preview.

## Sub-features

- A turn that presents an Artifact shows an Artifact Strip. Each card has a title and a
  `v<n>` badge. A card selects the Artifact: the Artifacts View comes forward and the
  matching row is highlighted. It does not open the detail. Clicking the highlighted row
  opens the Artifact Detail Tab.
- The Artifacts View is the full-width list. A row shows the kind and size. Selecting a
  row opens a sibling Artifact Detail Tab in the session panel. The Artifacts tab stays
  open. Selecting the Artifact again reuses its tab.
- An active Artifact Detail Tab follows the latest Artifact Revision after a new
  `present-artifact` call. An inactive tab waits until it becomes active.
- A pin opens an old Artifact Revision: the tab label carries `v<n>`, and the content is
  that revision. Selecting a card for the latest revision clears the pin. A missing
  pinned revision falls back to the latest revision and shows a toast.
- `Preview` and `Source` are toggle buttons. For Markdown, `Source` shows `# Notes` and
  `Preview` shows the rendered text.
- For HTML, `Preview` mounts the preview in a sandboxed iframe. `Source` replaces it with
  the source; `Preview` restores the iframe. The `HTML URL` field shows the iframe URL.
  Enter loads a typed URL, and `Reload` requests the current URL again.
- The Gallery shows one image at a time. `Zoom in` changes to `Reset zoom` with `125%`,
  and the arrow keys move between images.
- The Bot Artifacts page offers `Continue in new session`. The new session lists a copy of
  the Artifact and has no detail tab open. A Fork has the inherited cards; an old card
  selects the Fork's copy and opens the same pinned `v1` after the row click.

## How to get to it (user POV)

Start the `artifact-workbench` scene and open its Sign-in Link. Create a project whose
directory is the scene's `projectDir` from `.e2e/verify/current.json`. The scene seeds
`notes.md` with `first line` and `second line`; add any two PNG files as
`gallery/one.png` and `gallery/two.png` in that directory.

Press `New session in this project` and send `Create the first artifact`. When
`First artifact is ready.` appears, the answer has an Artifact Strip with `E2E Gallery
v1` and `E2E Report v1`.

Press `Files` at the top right, then choose `Artifacts`. The Artifacts tab lists
`E2E Report` (Markdown) and `E2E Gallery`. No detail is open yet. Select `E2E Report`:
an `E2E Report` Artifact Detail Tab opens beside the Artifacts tab and shows the report
text.

Send `Update the artifact` and wait for `Second artifact is ready.`. The active detail
follows v2 and shows the edited text. Press `Source`: `# Notes` shows and the `Source`
button has `aria-pressed="true"`. Press `Preview` to restore the rendered text.

Select the `E2E Report v1` card in the first answer. The Artifacts tab comes forward and
the `E2E Report` row is highlighted; no detail opens yet. Select that row. The tab
label has `v1`, and the old text is shown without the edit. Select the `v2` card and
its highlighted row: the version suffix clears and the edited text returns.

Select the `Artifacts` tab, then the `E2E Gallery` row. The detail shows `1 / 2`.
Press `Zoom in`; the button becomes `Reset zoom` and shows `125%`. Press ArrowRight;
the counter shows `2 / 2`.

## Driving it with the scene

Start the workbench scene:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario artifact-workbench
```

It needs `gallery/one.png` and `gallery/two.png` in the scene's `projectDir`. The
scenario presents the Gallery first and the Markdown report second. Its second turn
edits `notes.md` and presents report v2.

The scene stops after one complete rule set. Stop it and start a fresh scene for
another pass.

For the HTML preview, start a fresh scene:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario artifact-v2-html
```

After `[verify] ready`, add `site/index.html` and `site/styles/theme.css` under the
scene's `projectDir`. The fixture in the second test of
`e2e/artifact-workbench.e2e.ts` loads the local `@ui-sdk/web` script and style, renders
a `ui-tabs` element, and gives the page a `rgb(15, 23, 42)` background. The v2 edit
changes that color to `rgb(20, 83, 45)`.

Create a project for the scene, start a session in it, and send `Create interactive
html`. When `Interactive v1 is ready.` appears, press `Files`, choose `Artifacts`, and
select `E2E Interactive HTML`.

- The sandboxed iframe shows `Overview panel body`. Press the `Details` tab inside
  the iframe: `Details panel body` shows.
- The `HTML URL` textbox has the iframe `src` value. Add `?via=address` to the URL,
  press Enter, and confirm that the iframe `src` and the field both hold the new URL.
- Press `Reload`. The iframe requests the same URL again and the page stays visible.
- Press `Source`: `Source` has `aria-pressed="true"`, the iframe is gone, and the HTML
  text is visible. Press `Preview`: the iframe returns and `Preview` has
  `aria-pressed="true"`.
- Send `Tweak theme css`. When `Interactive v2 is ready.` appears, the iframe URL
  loses `?via=address`, the URL field follows the new `src`, and the page background
  is `rgb(20, 83, 45)`.
- Open the current iframe URL in a new browser tab. The page renders the same content.
  Its `window.origin` is `"null"`, and `localStorage` throws a `SecurityError`.

The same paths as headless cases, each on its own stack:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/artifact-workbench.e2e.ts
```

Useful selectors:

- Artifacts tab panel: `getByRole("tabpanel", { name: /Artifacts/u })`.
- List row: `[data-part="artifact-list"] button`.
- Detail: `[data-part="artifact-detail"]`.
- Artifact Strip: `[data-part="artifact-strip"]`.
- HTML iframe: `[data-part="artifact-html-frame"]`.
- HTML URL: `getByRole("textbox", { name: "HTML URL" })`.

## Gotchas

- A click on an Artifact Strip card does not open a detail. It selects the row and
  highlights it. Click the row to open the Artifact Detail Tab.
- The workbench scenario edits `second line` in `notes.md`. The edit rule does not
  match in an edited file. Start a fresh scene, or restore the seed text before the
  update step.
- The Gallery title can match both a list row and its detail tab. Keep the list
  selectors inside `[data-part="artifact-list"]`, and use `tab` for the detail label.
- A page reload resets the session panel to its initial `New tab`. Artifacts and
  revisions stay stored. Reopen `Files` → `Artifacts` to continue the pass.
- The current `ARTIFACT_UI_FEATURES` values hide `Archive`, `Restore to workspace`,
  the standalone page entry, and the revision pills. The pinned tab label is the only
  visible pin mark. Change this guide and `e2e/artifact-workbench.e2e.ts` in the same
  change if a flag becomes true.
- The HTML fixture must use the local `@ui-sdk/web` URLs from the scene. A missing
  asset leaves the `ui-tabs` element unupgraded and its panel text absent.
- The HTML preview has an opaque sandbox origin by design. A `SecurityError` from
  `localStorage` proves the sandbox is active; do not report it as a product defect.
