# A ticket buys one device, once

ADR-0052 gave every device a long-lived Access Token and minted one only while the table was empty.
Three consequences followed. A device that missed that mint could not join at all: the only recovery
was an environment variable the window never mentions. A sign-in link carried a long-lived
credential, so a copy of a link stayed a working credential forever. And a standalone server wrote
that credential into its own log.

The link must be cheap to leave behind, and joining must work on every start. This ADR keeps the
Access Token of ADR-0052 and adds the credential that buys it.

## Decision

- **A Sign-in Ticket is an Access Token that expires and buys one exchange.** It is a row in
  `auth_api_key` with `expiresAt` ten minutes after it is minted and `remaining: 1`. The server
  stores its SHA-256 like any other credential.
- **Expiry is what tells the two apart.** An Access Token never expires on its own; a ticket always
  does. The two mint functions own that rule and nothing else passes `expiresIn`, so a row with an
  expiry is a ticket by construction.
- **The exchange sits behind the same authentication as everything else.** `POST /api/auth/redeem`
  is registered after `app.use("/api/*", requireAuth)`. The middleware checks the ticket and spends
  its one request; the handler refuses a credential that has no expiry and mints the device's Access
  Token. There is no public auth route, which was ADR-0005's objection to an auth library.
- **A standalone server mints a ticket on every start and prints the link.** A server a parent
  process owns mints an Access Token for the desktop shell instead, hands it over the Ready Message,
  and prints nothing: a credential in a log is a credential in a log.
- **`AIFY_NEW_ACCESS_TOKEN` becomes `AIFY_MINT_ACCESS_TOKEN`.** It now answers one question: does the
  caller hold a token? "Mint another one" is no longer a thing a person does.
- **The device list shows Access Tokens only.** A ticket is not a device; it is gone in ten minutes.

## Considered Options

- **Our own table with an atomic `usedAt` claim.** Cleaner wording, but it adds a second credential
  table, a migration, a second hash implementation, and a public route. Better Auth already performs
  the same guarded update on `remaining`, so this buys nothing.
- **A signed, self-describing ticket that verifies without a lookup.** No row, no table. It cannot be
  used once: "one use" is a stored fact, and a value that carries only an expiry can always be
  replayed until it expires.
- **A longer life, or `remaining` above one.** The link is meant to be spent and forgotten. Ten
  minutes covers carrying it to a phone; anything longer is a credential nobody is tracking.
- **Keep one long-lived credential and print that.** This is what the branch did before, and it is
  how a copied link stays a working credential.

## Consequences

- A link is safe to leave in a terminal or a chat log. It stops working when it is used or when ten
  minutes pass, whichever comes first.
- The middleware spends the ticket before the handler runs, so the page must redeem before it probes.
  A refused exchange cannot fall back to another credential, because that would hide why the link
  failed.
- `keyExpiration.minExpiresIn` drops to ten minutes. The floor only applies to a key that asks for an
  expiry, so an Access Token is unaffected.
- Better Auth owns the ticket as well: one table, one verification path, one hash. It deletes an
  expired row on the way through a failed request, so tickets do not accumulate.
- One exchange yields one token. If minting fails after the ticket was spent, the person restarts the
  server for a new link. The alternative — retrying an exchange — would let one ticket mint two
  tokens.
- The desktop shell never sees a ticket. It asks the server it started for a token, which is the same
  device on the same machine.
- The address carries `?ticket=`. An address minted before this decision carries `?token=` and still
  works: it signs that device in once, and the token it carries can be revoked like any other.
