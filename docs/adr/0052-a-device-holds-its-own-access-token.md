# A device holds its own Access Token

Extended by [ADR-0053](0053-a-ticket-buys-one-device-once.md): a device joins through a Sign-in Ticket, which buys one Access Token.

ADR-0005 chose one Sign-in Ticket per process, exchanged for an HttpOnly cookie. That served a
single browser that arrives through a link. It does not serve a token the Operator carries to a
phone, a browser and the desktop shell: a cookie belongs to one browser and cannot be moved.

The identity path is now Better Auth with the `apiKey` plugin. One Operator, one Access Token per
device, no cookie. This supersedes ADR-0005.

## Decision

- **Better Auth is the only identity source.** Better Auth owns the credential, the Operator row and
  the signing secret. `packages/server/src/auth.ts` is the whole integration; it is never mounted as
  HTTP routes. Sign-up, password, OAuth callback and cookie are all off, so every call happens
  in-process through `auth.api`. The public route surface an auth library normally adds does not
  exist, which was ADR-0005's main objection to Better Auth.
- **One Access Token per device.** Each is named, never expires on its own, and is revoked alone.
  The server stores its SHA-256, so a copy of the database file yields no working credential.
- **A request presents `Authorization: Bearer <token>`.** There is no cookie, so there is no CSRF to
  defend against, and the `Origin` / `Sec-Fetch-Site` check and the Trusted Origin Set are gone.
- **A WebSocket upgrade presents the token as a subprotocol.** A browser cannot set a header on an
  upgrade, and a token in the query string reaches logs and history. The client offers
  `["bearer", token]`; the server answers `bearer`. The upgrade is still refused before it becomes a
  socket.
- **The two byte channels answer without a credential.** `/api/asset` and `/api/attachment` are
  `<img src>` addresses and a browser cannot attach a header to an image request. Writes to
  `/api/asset` stay behind authentication.
- **The desktop shell is a device.** It subscribes to the outbox while the window is hidden, so it
  holds its own token in the Electron user data directory. The main process adds no credential when
  it forwards `aify-app://` requests: the renderer sends its own header.
- **The signing secret is a file, not a keychain.** It signs what Better Auth signs; it does not key
  the stored token hash, so replacing it leaves every Access Token working. There is no rotation: an
  attacker who can read the file can read the database too.
- **`/health` is public.** The shell probes an origin before it attaches, and it has no token for a
  server it did not start.

## Considered Options

- **Keep ADR-0005 and add scoped tokens beside it.** The cookie already works and the ticket already
  carries a device. But the `apiKey` plugin drags in Better Auth's `user` table, so this leaves two
  identity tables that must not drift.
- **A hand-written token table.** About 150 lines beside the existing 1081, reusing the same hashing
  and constant-time compare. This keeps ADR-0005 intact. It buys nothing for an organisation, a
  second Operator or an identity provider later, and the hand-written credential path stays a
  maintenance cost with no owner.
- **Cookie for browsers, bearer for everything else.** This is the usual product shape, and it
  protects the token with `HttpOnly`. It does not survive `aify-app://`: a custom scheme has no cookie
  jar, so the credential would move back into the main process, which is what this change removes.
- **Better Auth as the identity source (chosen).** Five tables, two of which stay empty because this
  product has no OAuth account and no verification flow.

## Consequences

- `auth_account` and `auth_verification` exist and stay empty. Table count goes from 3 to 5.
- The token is in page storage, so a script injected into the page can read it. The application has
  no `dangerouslySetInnerHTML` and React escapes by default, so the exposure is the markdown and
  rich-text renderers rather than the app itself.
- A revoked token stops working on the next request, but nothing pushes the client a reason. The page
  reads 401 and asks for a new link.
- A new signing secret does not invalidate existing tokens, because Better Auth hashes a token with a
  plain SHA-256 and never with the secret. The secret only matters if a cookie session is added back.
- `enableSessionForAPIKeys` treats the long-lived token as the identity. That is right for one
  Operator on one machine: anyone who can read this machine's files can read the database anyway.
  It stops being right the moment a second Operator appears, and then the token must be exchanged
  for a short-lived session.
- The desktop shell and the browser are the same class of client. The shell no longer has a
  privilege the browser lacks.
- ADR-0005 is superseded. `docs/development/desktop-and-api.md` describes the new flow.
