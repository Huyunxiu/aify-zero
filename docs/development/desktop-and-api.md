# The desktop shell and the API

How the application runs: who listens on a port, when the desktop starts a server itself, how a
device signs in, and where migrations are applied. The everyday commands are in the root
[README](../../README.md).

## Document source

The packaged application loads `aify-app://app/`. The Electron `protocol.handle` handler serves the
built renderer files from disk and forwards the `/api` namespace to the API server, which is a real
HTTP origin. In development it proxies document requests to Vite, so HMR keeps working.
`AIFY_APP_PROTOCOL=0` loads the Vite URL directly; that is the way out when something is wrong.

## API server modes

The API lives in `apps/server` (`@workspace/server-app`) and is the only listener. The desktop picks
one of three modes with `AIFY_SERVER_MODE`:

| Mode             | Behaviour                                                                                                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto` (default) | Use `AIFY_API_ORIGIN` when it is set; otherwise probe `AIFY_API_HOST:AIFY_API_PORT` (default `127.0.0.1:18086`, with a short retry in development) and attach when a server answers `GET /health`; otherwise start the bundled server. |
| `owned`          | Always start the bundled server in a `utilityProcess` (`.vite/build/server-entry.js`). `AIFY_API_ORIGIN` is ignored in this mode.                                                                                                      |
| `attach`         | Never start a bundled server; require an external server at `AIFY_API_ORIGIN` or at the default origin.                                                                                                                                |

The bundled server uses an operating-system-assigned port by default, because the renderer always
goes through the main process. The main process learns the real port from the Ready Message the
child sends over `process.parentPort`. Setting `AIFY_API_PORT` forces a fixed port.
`AIFY_APP_PROTOCOL=0` needs a fixed `AIFY_API_PORT` (or `AIFY_API_ORIGIN`), because the Vite proxy is
configured before the server starts.

The window appears while the bundled server is still starting. The `aify-app://` handler holds API
requests for that window and forwards them once the server is ready; only when it really is not
available does it answer `503` with `retry-after`. A bundled server that exits unexpectedly after
`ready` restarts up to three times with a backoff; a transient `503` during that window is retried by
the query client for a few seconds. The main process also pushes `server-status` to the renderer,
which shows a small bar while the server starts or reconnects.

## System notifications (macOS, during development)

Development uses `node_modules/electron/dist/Electron.app`. Some mirrors ship that bundle with an
invalid signature (a missing `_CodeSignature`, an `Info.plist` with no binding), and macOS refuses
its notifications: `Notification` reports `failed` with `UNErrorDomain error 1`, and nothing appears
on screen. The desktop acknowledges only after the system confirms `show`, so those rows stay in the
outbox and are not counted as delivered.

The Forge `preStart` hook (`apps/desktop/forge.config.ts`) runs
`scripts/ensure-electron-signature.ts` before every `electron-forge start`: it verifies the signature
and re-signs ad-hoc when the check fails, and skips everything outside macOS. To check or repair by
hand, the two commands are the same:

```bash
codesign --verify --deep --strict node_modules/electron/dist/Electron.app
codesign --force --deep --sign - node_modules/electron/dist/Electron.app
```

Reinstalling dependencies overwrites the signature; the next `vp run dev:desktop` signs it again.
Once the signature is good, confirm that **Electron** is allowed in **System Settings →
Notifications**, then trigger a run again: a refused row is not shown later, it is marked expired at
startup. A packaged application uses its own bundle and signature and does not take this path.

## Sign-in and credentials

A device holds its own Access Token. A request carries it as `Authorization: Bearer <token>`; a
WebSocket upgrade carries it as the subprotocol `Sec-WebSocket-Protocol: bearer, <token>`, because a
browser cannot set a header on an upgrade and the subprotocol is the only carrier it has. There is no
cookie, so there is no CSRF.

A server started from a terminal mints one **Sign-in Ticket** on every start and prints the address
that carries it:

```
[auth] sign in: http://…/?ticket=<ticket>
```

The ticket is not a token. It expires ten minutes after it is minted and one exchange spends it, so a
copy of that line stops working soon after it is read. The page exchanges the ticket at
`POST /api/auth/redeem`, stores the Access Token that comes back in `localStorage`, and removes the
parameter from the address bar. Later requests carry the header themselves.

To sign another device in, press "New link" in **Settings → General** on a device that is already
signed in, and open that address on the other device. An Access Token never expires on its own and
can only be revoked.

The desktop window has no address bar — its document origin is `aify-app://` — so it cannot open a
Sign-in Link. The wall it shows has a field for one instead: paste the address the server printed and
press Sign in. The page reads the ticket out of the paste and exchanges it there. That is how a
desktop attached to another server signs in, and how one recovers when the server refuses the token
it kept.

A server that a parent process started is the desktop shell's own: it mints an Access Token for the
shell, hands it over the Ready Message, and prints nothing, because a credential in a log is a
credential in a log. The shell tells that server which token it holds — `AIFY_SHELL_ACCESS_TOKEN`,
or `AIFY_MINT_ACCESS_TOKEN=1` when it holds none — and the server mints a replacement only when the
token it was given no longer resolves. That covers a new profile, a deleted file, a database that
moved on without the file, and a device the Operator revoked: in each case the window would otherwise
present a credential that answers 401. A browser or a phone has no such standing and still needs a
Sign-in Link.

The server stores only the SHA-256 of a token. The signing secret is at `~/.aify-zero/auth-secret`
(`0600`) and `AIFY_AUTH_SECRET` overrides it. The secret signs what Better Auth signs; it does not
key the stored hash, so replacing it leaves every device working.

The desktop shell is one of the devices. It subscribes to the outbox, so it holds a token of its own,
in `access-token` under the Electron user data directory. On the first run that token arrives with
the Ready Message and the main process writes it down; later runs read the file. The main process
adds no credential when it forwards an `aify-app://` request: the renderer sends its own.

The token a child process minted stays in memory only while that process runs. A restarted or
attached server mints its own, so the shell drops the old token when the child stops or exits.

The renderer cannot mint a token of its own. On a first run it asks the main process, which waits for
the server to report ready and hands over the token that run minted, and keeps it in the file above.
A run that minted nothing hands over the stored token instead, so clearing page storage does not lock
the window out.

`/api/asset` and `/api/attachment` are `<img src>` addresses and register before authentication, so
they answer without one. `POST` and `DELETE /api/asset` still require a credential. `/health` answers
without one too: the desktop probes an origin before it attaches, and at that moment it has no token
for that server.

## Single instance and switching servers

Only one desktop instance runs at a time: a second launch focuses the existing window instead of
starting another server or opening the same database again. To move a running desktop off the bundled
server, call `aifyDesktop.useServer("http://127.0.0.1:18086")` in the renderer or in DevTools: the
main process checks `/health`, stops the child it owns, switches the `aify-app://` forwarder and
reloads the page. A runtime switch accepts loopback addresses only; a remote server must be
configured through `AIFY_API_ORIGIN` before startup, and its devices sign in on its own pages.

## Migrations

The migration files are the only source of the table structure, and every server start applies them.
A packaged application migrates `~/.aify-zero/aify-zero.db` from the migrations shipped in
`Resources/migrations` (see `packagerConfig.extraResource`). `dev:server`, `dev:desktop` and a
standalone packaged `apps/server` migrate `local.db` in the current checkout, one per worktree. A
failed migration stops startup; the server never serves a database whose structure has drifted.

So a schema change needs a migration: run `vp run db:generate`, read the generated SQL, and commit
it. `vp run ready` runs `db:check`, which fails when the schema changed and no migration was
generated. A database that has tables but no migration history cannot start; it predates this rule.
Run `vp run db:baseline` once to mark the existing structure as applied without replaying SQL, or
delete the file and let startup build it again. The drizzle commands (`db:baseline`, `db:migrate`,
`db:studio`) act on the checkout's `local.db` by default; point `DATABASE_URL` elsewhere to work on
another database.

## Database file

`migrateDb` puts a file database in WAL before it applies any migration (ADR-0054). Reads and writes
then run side by side: while a turn writes its steps in a transaction, the UI polls and the auth
checks no longer queue behind it.

The cost is two extra files in the data directory, `<name>.db-wal` and `<name>.db-shm`. **A copy of
the `.db` file alone is no longer a backup**; use `VACUUM INTO` for a copy. WAL does not work on a
network share either: the data directory is local. One server process still owns one file.

## Environment variables

The process entry points load the environment variables, not the library modules: `apps/server` reads
`apps/server/.env` and then the repository root `.env`, and the desktop passes its own environment to
the bundled child. A relative `DATABASE_URL` in `.env` therefore resolves against the process working
directory — prefer an absolute path or the default.
