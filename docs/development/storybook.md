# Storybook

The workbench shows one block from plain values, with no network and no router. The rules
that keep it that way are in
[ADR-0058](../adr/0058-storybook-is-a-local-workbench-in-the-ui-package.md). This page says
how to run the workbench and how to look at one story.

## Run the workbench

```bash
vp run storybook
```

It answers on `http://localhost:6006`. The toolbar switches the Palette, the mode, and the
language. A story sits next to the block that it demonstrates, and its id is in the workbench
URL after `/story/`, or in `http://localhost:6006/index.json`.

The workbench is a developer tool. It is not in `vp run ready`. One CI smoke test starts
it for the desktop update stories:

```bash
vp run e2e:storybook
```

The test checks the 18 update stories, the interactive click flow, the worst-case
layouts, one English light-mode view with the system theme, and one Chinese dark-mode
view with the Slate theme. The rest of the workbench stays local.

The same command runs the Filter Bar story checks: keyboard and focus, multi-select,
narrow-viewport flipping, wrapping, and light, dark, and optical themes.

It also runs every story with a `play` function and fails when Storybook reports a
console or page error.

## Screenshot a story

`scripts/shot-story.ts` renders one story to a PNG. It needs a running workbench:

```bash
vp run storybook                                    # one terminal
vp exec tsx scripts/shot-story.ts \
  --story blocks-composer--empty \
  --out /tmp/empty.png
```

`--globals` passes the toolbar values, so a screenshot shows the case that a person must
prove:

```bash
vp exec tsx scripts/shot-story.ts \
  --story blocks-sessioncomposer--worst-case \
  --globals "language:zh-CN;mode:light" \
  --out /tmp/worst-case-zh-light.png
```

The script finds the browser and its libraries under `.e2e/`, in this checkout or in the main
checkout of the same repository. A machine without root therefore needs no variable at the
call site. The header of the script lists the other options.

Chinese labels draw only when the machine has a Chinese font. The install is in
[docs/testing/e2e.md](../testing/e2e.md#chinese-text-needs-a-font).
