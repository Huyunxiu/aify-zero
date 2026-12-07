# A Shortcut listens in the renderer, and its override lives in user settings

The sidebar shows a Shortcut on the New Session button, but the keys do nothing, and
Settings has no address that lists key combinations. This change adds managed Shortcuts:
New Session (`Mod+N`) and Open Settings (`Mod+,`), with a Shortcuts Settings Section.

Two decisions have more than one candidate: where the listener runs, and where a
customization lives.

## Where the listener runs

The application runs in two places: as a web page, and inside the desktop shell. A Shortcut
must act in both.

- **The shared UI renderer.** One listener in `packages/ui` serves both, because the
  desktop shell loads the same document.
- **The Electron application menu.** The main process can hold an accelerator. It cannot
  reach the web page, so the web page still needs its own listener. Two implementations
  must then agree on the reserved list, the platform mapping, and the conflict rule. A
  custom binding must also travel to the main process and arrive in the menu. That menu is
  a native surface that this interface does not show.

## Decision

The renderer listens. One listener in the shared renderer reads the saved overrides and
acts for both surfaces. The desktop shell does not build a menu or a custom accelerator.
The platform comes from the desktop bridge when it exists, and from the browser navigator
otherwise.

## Where a customization lives

A Shortcut is a preference of the Operator, not of one browser.

- **`localStorage` in the page.** It is one line of code, and it needs no schema. It is
  also one browser profile: a second device on the same server starts with the defaults,
  and a reader who clears site data deletes the bindings.
- **User settings in the local server.** The server already keeps the Operator's
  preferences in the `user.settings` row, and every device reads that row. A Shortcut is
  the same kind of value as the theme or the language.

## Decision

The overrides live in user settings. The stored map is sparse: a missing key follows the
built-in default, `null` clears the Shortcut, and an object is a custom binding. The
default value is an empty object, so a Shortcut added in a later release gets its default
without a migration.

A binding stores logical modifiers (`mod`, `ctrl`, `alt`, `shift`) and one `event.code`
token. It stores no `⌘` and no character, so one saved set acts as Command on macOS and as
Control on Windows and Linux, and the active input method cannot change the key that acts.

A binding cannot combine `mod` and `ctrl`: on Windows and Linux both are the Control key,
and the two modifiers would become one. Conflict detection compares the physical keys that
each binding presses on both platforms, so a pair that collides on only one platform is
still refused.

## Considered options

- **Store the full registry with its defaults.** Each new Shortcut then needs a migration,
  and an old row holds a stale copy of a default.
- **Store platform-specific accelerators.** One server serves a macOS device and a Windows
  device. One of them would read the accelerators of the other.
- **Let the terminal keep every Control combination.** The shell uses Control combinations,
  so a global listener would take the keys of the shell. Only Command combinations stay
  global. On Windows and Linux, the terminal keeps `Ctrl`, and the reader changes the
  Shortcut if they want it there.

## Consequences

- The interface reads one listener and one rule. The server checks the same rule on write,
  and read normalization drops an unknown or malformed entry instead of failing.
- A web browser owns some combinations: `Cmd+N` in each browser, and `Cmd+,` in Safari. A
  web reader changes those Shortcuts in the Shortcuts Settings Section.
- Inside the terminal, a combination that presses Control stays with the shell, on every
  platform. A combination without Control stays global, so `⌘N` acts from the terminal on
  macOS.
- A Composer focus request is one flag, not a queue. A navigation that mounts no Session
  leaves the flag set, so the next Session that mounts takes the caret. The request is set
  only immediately before a navigation.
- No extension and no Subagent can add a Shortcut. The registry is code.
