# Shortcuts

Two Shortcuts act from the keyboard: New Session and Open Settings. The Shortcuts Settings
Section records a combination, clears one, or resets one or all of them.

## Sub-features

- `New Session` (default `Ctrl+Alt+N`, `⌥⌘N` on macOS): a new Session under the Default Bot,
  with the Composer focused.
- `Open Settings` (default `Ctrl+Alt+,`, `⌥⌘,` on macOS): opens the Settings overlay, on the
  `General` Section when it is closed; pressing it again keeps it open.
- The Shortcuts Settings Section holds one row per Shortcut with `Record Shortcut`,
  `Clear Shortcut`, and `Reset`, plus `Reset all` at the top while some Shortcut differs from
  its default.
- A cleared Shortcut shows `Not set` and stores `null`. Another Shortcut can then take its
  keys.
- A recorded combination that another Shortcut holds is refused with a sentence that names
  the holder. A reserved combination is refused with its own sentence.
- A Shortcut that resolves to a combination the browser keeps does not show and does not
  listen in a browser; the desktop shell gives it to the page. The built-in defaults press
  `Alt` with `Mod`, so every browser passes them.
- The sidebar badges follow the saved bindings and disappear when a Shortcut is cleared.

## How to get to it (user POV)

Press `Settings` at the bottom left, then `Shortcuts`. The Section sits after `Appearance`.
From anywhere else, press `Ctrl+Alt+,` (or `⌥⌘,`).

Hover `New Session` or `Settings` in the sidebar to read the current badge.

## Driving it with the scene

Any scenario works; the fake model is not needed.

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
# second terminal, after `[verify] ready`:
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

Manual path:

1. Hover `New Session` and `Settings`: the badges read `Ctrl+Alt+N` and `Ctrl+Alt+,` and
   appear only on hover.
2. Press `Control+Alt+n`: a Session opens and the Composer takes the caret.
3. Press `Control+Alt+,`: Settings opens at `/settings/general`; press it again and the URL
   stays.
4. Press `Shortcuts`: two rows read `Ctrl+Alt+N` and `Ctrl+Alt+,`.
5. Press `Record Shortcut` on New Session, then `Alt+k`: the row reads `Alt K`.
6. Press `Alt+k` in a Session: a new Session opens, the Composer takes the caret, and the
   sidebar badge reads `Alt K`.
7. Reload: the row still reads `Alt K`.
8. Press `Record Shortcut` again, then `Control+c`: the row says
   `This key combination is reserved.` and stays in `Press keys…`. Press `Escape`: it reads
   `Alt K` again.
9. Record `Alt+k` for Open Settings: the row says
   `This key combination is used by New Session.`
10. Press `Clear Shortcut` on Open Settings: the row reads `Not set`, the badge disappears,
    and `Control+Alt+,` does nothing.
11. With Open Settings cleared, record `Control+Alt+,` for New Session: the row reads
    `Ctrl+Alt+,`, the binding survives a reload, and `Control+Alt+,` starts a Session.
12. Press `Reset` on Open Settings in that state: the row says
    `Reset would take the keys of New Session.` and stays `Not set`. Press `Reset all`: both
    rows return to their defaults and the sentence goes.

Right for a pass: the row, the sidebar badge, and the read-back below agree after each step.

Read the saved map from the server:

```bash
API=$(python3 -c "import json;print(json.load(open('.e2e/verify/current.json'))['apiUrl'])")
TOKEN=$(python3 -c "import json;print(json.load(open('.e2e/verify/current.json'))['token'])")
curl -s -X POST "$API/api/rpc/setting/get" -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"json":null}' \
  | python3 -c "import json,sys;print(json.load(sys.stdin)['json']['shortcuts'])"
```

Expected: a custom binding gives `{"new-session":{"key":"KeyK","modifiers":["alt"]}}`, a
cleared Shortcut gives `"open-settings": null`, and defaults give `{}`.

The same path as headless cases:

```bash
vp run e2e --grep "Shortcuts start a Session|A cleared Shortcut frees"
```

## Gotchas

- A Shortcut whose default keys are held by another Shortcut's customization cannot be reset;
  the row names the holder and stays cleared. `Reset all` resolves it.
- On Windows and Linux Control is `Mod`; a macOS `⌃` binding reads as `Ctrl` here.
- A saved binding that the browser keeps does not show and does not listen in a browser tab;
  the desktop shell gives it to the page. The defaults include `Alt`, which browsers pass.
- The recorder stays in `Press keys…` after a refusal. Press `Escape` to leave it.
- `Reset all` is drawn only while some Shortcut differs from its default.
- The Shortcut state lives in user settings, so two browsers on one server share it.
