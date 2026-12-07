# A Shortcut listens in the renderer, and its override lives in user settings

The sidebar shows a Shortcut on the New Session button, but the keys do nothing, and
Settings has no address that lists key combinations. This change adds managed Shortcuts:
New Session (`Mod+Alt+N`) and Open Settings (`Mod+Alt+,`), with a Shortcuts Settings
Section.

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

## Decision: the listener runs in the renderer

The renderer listens. One listener in the shared renderer reads the saved overrides and
acts for both surfaces. The desktop shell does not build a menu or a custom accelerator.
The platform comes from the desktop bridge when it exists, and from the browser navigator
otherwise.

## Where a customization lives

A Shortcut is a preference of the Operator, not of one browser.

- **`localStorage` in the page.** It is one line of code, and it needs no schema. It is
  also one browser profile: a second device on the same server starts with the defaults,
  and clearing site data deletes the bindings.
- **User settings in the local server.** The server already keeps the Operator's
  preferences in the `user.settings` row, and every device reads that row. A Shortcut is
  the same kind of value as the theme or the language.

## Decision: the overrides live in user settings

The overrides live in user settings. The stored map is sparse: a missing key follows the
built-in default, `null` clears the Shortcut, and an object is a custom binding. The
default value is an empty object, so a Shortcut added in a later release gets its default
without a migration.

Read normalization resolves the whole map at once. No two acting Shortcuts may press the
same keys. A cleared Shortcut holds no keys, so another Shortcut can take them. A default
takes the keys from a customization. Between two customizations, the earlier Shortcut in the
registry keeps the keys.

A binding stores logical modifiers (`mod`, `ctrl`, `alt`, `shift`) and one `event.code`
token. It stores no `⌘` and no character, so one saved set acts as Command on macOS and as
Control on Windows and Linux, and the active input method cannot change the key that acts.

A binding cannot combine `mod` and `ctrl`: on Windows and Linux both are the Control key,
and the two modifiers would become one. Conflict detection compares the physical keys that
each binding presses on both platforms, so a pair that collides on only one platform is
still refused.

## Decision: a Reset that would take another Shortcut's keys is refused

Resetting a Shortcut restores its default keys. If another customization holds those keys,
the Settings Section refuses the reset before it writes, and the row names the holder. It
does not send a map the server would reject, and it does not drop the other customization.

This narrows story 23: a single reset succeeds unless it would put two Shortcuts on one key.
The Operator can reset the holder first, or use Reset all.

Read normalization resolves the same tie the other way, because a read has no Operator to
ask: a stored customization that presses another Shortcut's default keys is dropped.

## Considered options

- **Store the full registry with its defaults.** Each new Shortcut then needs a migration,
  and an old row holds a stale copy of a default.
- **Store platform-specific accelerators.** One server serves a macOS device and a Windows
  device. One of them would read the accelerators of the other.
- **Pause every Shortcut inside the terminal.** That keeps the shell's Control keys away
  from the listener, but it also takes `⌥⌘N` from the Operator who is in the terminal
  on macOS.
- **Let a customization keep the keys of another Shortcut's default.** One combination would
  then reach two actions, and no screen would say which one acts.
- **Let the later Shortcut keep the keys.** The last Shortcut in registry order would then
  win, and the first Shortcut in the Shortcuts Settings Section would lose its customization.
- **Send the reset and let the server reject it.** The row would show a request error, not
  the Shortcut that holds the keys.
- **Drop the other customization.** The Operator would lose a Shortcut they did not touch.

## Consequences

- The interface has one listener and one rule. The server checks the same rule on write.
- Read normalization drops an unknown or malformed entry, or a customization that would take
  the keys of another Shortcut's default, and returns the rest.
- A Reset is refused in the Settings Section when its default keys are held by another
  customization. The row names the holder.
- A web browser keeps some combinations: `Cmd+N` in every browser, and `Cmd+,` in a browser
  on macOS. A Shortcut that resolves to one of them does not show and does not listen in a
  browser. The desktop shell gives it to the page.
- The built-in defaults press `Alt` with `Mod`, so every browser gives them to the page. The
  Operator changes a Shortcut in the Shortcuts Settings Section when a saved binding collides
  with a browser command.
- Inside the terminal, a combination that presses Control stays with the shell, on every
  platform. A combination without Control stays global, so `⌥⌘N` acts from the terminal on
  macOS.
- A Composer focus request is a single flag. A navigation that mounts no Session leaves it
  set, so the first Session that mounts while it is not covered takes the caret. Both the
  New Session Shortcut and the sidebar button set it just before they navigate, and a taker
  spends it.
- No extension and no Subagent can add a Shortcut. The registry is code.
