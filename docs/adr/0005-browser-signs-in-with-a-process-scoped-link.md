# The browser signs in with a process-scoped link

> Superseded by [ADR-0052](0052-a-device-holds-its-own-access-token.md): a device holds its own Access
> Token, and there is no cookie, no Sign-in Ticket and no Trusted Origin Set.

The browser no longer depends on a proxy injecting the Access Token. The server prints a sign-in link
on every start (`/?token=…`, on the web origin), the page POSTs the ticket to `/api/auth/login`,
receives an HttpOnly `SameSite=Lax` `aify_session` cookie, and removes the parameter from the address
bar. Every later HTTP request and WebSocket handshake relies on that cookie. The ticket does not
expire by time; it binds only to the process run that issued it. After a restart the old link stops
working. Within one run it can be used again, and it can serve several devices. The Access Token is
left to the desktop main process, the CLI, and scripts.

The reason: the browser must be able to open the app over a local network and from a remote host, and
proxy injection requires two processes to share one token file — which was the original pain. What the
URL carries is not a long-lived Access Token but a ticket that belongs to this process run alone: a
restart rotates it, and a leaked link can be withdrawn by restarting. The cost is that anyone who has
the link before the restart can sign in, and that one link can be used on several devices. That is the
trade accepted for "open it and it works". A cookie is the only carrier that covers `fetch`,
`<img src>` and WebSocket at once, because a browser does not let a page set a header on the last two.

The cost: the browser holds a credential for the first time, so "the page never sees a token" now
holds only for the desktop. A browser sends a cookie by itself, so the authentication middleware must
check `Origin` and `Sec-Fetch-Site` on every cookie request — `SameSite` stops cross-site requests but
not same-site ones on another port. The terminal also stops restricting itself to loopback addresses:
any working sign-in session can start a shell.

## Considered Options

- **A long-lived token in the URL**: no session table, but over a local network or the internet this
  hands the server to whoever holds the link.
- **Better Auth**: it can do accounts, passwords and OAuth. This case has no password and no second
  user, so issuing a sign-in session is all that remains, at the cost of four tables and a set of
  public routes that must be locked down again.
- **A process-scoped ticket exchanged for a cookie (chosen)**: two tables and one public entry point,
  alongside the Access Token; the ticket expires only with a restart.

## Consequences

- Over plain HTTP on a local network the ticket and the cookie are both in clear text; anything beyond
  a trusted network needs HTTPS.
- One link can serve several devices. If it is lost, restart the server for a new one, or issue
  another from the settings of a signed-in page.
- The link lands on the web origin: `AIFY_WEB_ORIGIN` when it is set, otherwise the development
  server when it is running, otherwise the server itself, which hosts the built files.
  `AIFY_PUBLIC_ORIGIN` decides the origin for a public deployment and whether the cookie carries
  `Secure`.
- The ticket appears in the address bar and in history, and it stays valid until the next restart:
  whoever has the link can sign in. The page removes the parameter as soon as it has the cookie, but
  that only changes the application's own URL; the link in the terminal still works.
- A ticket row belongs to a process through `instance`, and an old row stops matching after a
  restart. There is no time-based cleanup.
- The session cookie is sent again on every HTTP response that carries a sign-in session. Sliding the
  database row alone would not renew the copy in the browser.
