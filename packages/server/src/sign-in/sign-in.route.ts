/**
 * The exchange that turns a Sign-in Ticket into an Access Token.
 *
 * A ticket is a credential with two differences from an Access Token: it expires
 * in ten minutes and it buys one request. This route is that request. It sits
 * behind the same authentication as every other `/api/*` route, so the ticket is
 * checked and spent by the middleware before the handler runs — the endpoint is
 * not public, and there is no second credential path in the system.
 *
 * A device token cannot be exchanged here. Rotating a device is an explicit act
 * from a signed-in screen, not a side effect of calling an endpoint.
 */
import type { Hono } from "hono";

import { ACCESS_TOKEN_NAME_MAX_LENGTH } from "../auth";
import type { HonoEnv } from "../hono-env";
import type { ServerRuntime } from "../runtime";

/** Where a device exchanges its Sign-in Ticket. */
export const SIGN_IN_REDEEM_PATH = "/api/auth/redeem";

/**
 * Only a name travels in the body; the credential is in the header.
 *
 * The identity service owns the trimming and the limit, so this only rejects a
 * body that names something other than a string.
 */
const readName = (body: unknown): string | undefined => {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }

  const candidate = (body as { name?: unknown }).name;

  return typeof candidate === "string" &&
    candidate.length <= ACCESS_TOKEN_NAME_MAX_LENGTH
    ? candidate
    : undefined;
};

/**
 * Register the exchange route.
 *
 * @param app - The HTTP app, already past the authentication middleware.
 * @param runtime - The runtime that owns the identity service.
 */
export const registerSignInRoutes = (
  app: Hono<HonoEnv>,
  runtime: ServerRuntime
): void => {
  app.post(SIGN_IN_REDEEM_PATH, async (c) => {
    const { tokenId } = c.get("auth");
    const body: unknown = await c.req.json().catch(() => null);
    const name = readName(body);
    const minted = await runtime.auth.redeemSignInTicket({
      ...(name === undefined ? {} : { name }),
      tokenId,
    });

    if (minted === undefined) {
      return c.json({ error: "not a sign-in ticket" }, 403);
    }

    // The body carries a credential, so nothing may store it.
    c.header("cache-control", "no-store");

    return c.json(minted);
  });
};
