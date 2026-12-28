# Side sessions

A Side Session is a full session that belongs to a host session. A person asks a side
question with `/btw`, keeps working in the host, and can promote the side work into an
ordinary session. This file covers the two surfaces: the Composer command and the Side
Session View in the panel.

## Sub-features

- `/btw <question>` in a host starts a Side Session and sends the question as its first
  turn. The host run continues; the side run starts beside it.
- The Side Session View opens in the panel. Its header lists the host's Side Sessions in the
  switcher; `New side session` is a menu item there, and the chooser page carries it as a
  button.
- A side conversation takes follow-up turns in place. It has no Model, project, or
  approval-policy picker: it follows the host.
- A side conversation that Run Guard stops as `interrupted` shows the same interrupted
  notice and `Continue` bar as a main session. Continue resumes it under the same side id.
- `/compact` stays available in a side Composer; `/btw` does not, because a Side Session
  is one level deep.
- `Promote` turns the side session into a top-level session in place. The panel tab leaves,
  the address moves to the promoted session, and the history stays.
- `Delete` removes the side session and releases the view to the next one.
- Closing the tab only hides it; the switcher still lists the Side Session.
- The address names the side (`?side=<id>`), so a reload returns to the same tab. A
  notification-style `/sessions/<sideId>` redirects to the host and focuses that tab.

## How to get to it (user POV)

Open a session, or start one, and send a message. While the answer streams (or before
sending anything), type `/btw` in the composer. From the `/` menu pick `btw`, add the
question, and press Enter. The Side Session View opens on the right, and the question
appears there, not in the host transcript.

Ask a second question in the side Composer. The switcher at the top of the panel lists
every Side Session under this host with its live status. Pick `Promote` on a side session
to keep it as its own top-level session.

## Driving it with the scene

The host answer must still be streaming when the side question goes in, so the scene's
host rule waits six seconds before its first chunk. The side rule answers fast.

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario docs/verify-aify-zero/scenes/side-session.json
# second terminal, after `[verify] ready`:
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature side-session
```

The driver asserts, in this order: the scene holds no session, `New Session` opens a
draft, the host message starts a run, `/btw` from the menu opens a Side Session beside
it, the side answer and the host answer both settle, the API row is `kind=side` under
the host and absent from `listSessions`, the mid-run side owns its own turns and inherits
nothing (the host had no settled answer yet), a second side started from the switcher
after the host settled inherits the host's turn ids through the pointer (not a copy), the
done side session is marked read, `Promote` moves the address to `/sessions/<sideId>`
and the row to `kind=main` with no host, the main list holds it, and the host's side
list no longer holds it.

The same path as a headless case, on its own stack, in both themes:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/side-session.e2e.ts
```

## Gotchas

- The host may be running or hold background work when `/btw` is submitted: neither blocks
  the start. A draft has no session yet, so `/btw` there answers "send a message first". With
  the default scenarios the host settles before the side starts; use this scene, whose host
  rule waits six seconds, to prove a side started mid-run inherits nothing.
- The `/` menu consumes Enter while it is open. Pick `btw` from the menu, or dismiss the
  menu before pressing Enter on raw `/btw …` text.
- A Side Session has no model picker. If the side Composer shows one, the wrong surface
  is open.
- `Promote` is only on a side session; a promoted session has no Promote button. A second
  promote answers `SESSION_NOT_SIDE`.
- A host delete is refused with `SESSION_BUSY` while one of its unpromoted Side Sessions
  runs. Stop the side run, or promote it, before deleting the host.
- A Side Session is hidden from the session list. It appears in the sidebar only after
  `Promote`.
- The inherited point is the latest settled assistant turn, including a Run Guard
  `interrupted` turn. An interrupted side stays `interrupted`; reading it does not change it
  to `idle`. Continue it to run again, or promote it.
