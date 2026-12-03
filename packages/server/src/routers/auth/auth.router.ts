import { buildSignInUrl } from "@workspace/shared/web-origin";
import type { EnvTable } from "@workspace/shared/web-origin";
import { z } from "zod";

import { ACCESS_TOKEN_NAME_MAX_LENGTH } from "../../auth";
import { publicProcedure } from "../../index";
import { resolveWebAppOrigin } from "../../login-link";
import type { ServerRuntime } from "../../runtime";

const mintSchema = z.object({
  name: z.string().trim().max(ACCESS_TOKEN_NAME_MAX_LENGTH),
});

const revokeSchema = z.object({
  id: z.string().min(1),
});

/**
 * The device-token procedures bound to one server runtime.
 *
 * Every call already arrived through the authentication middleware, so this router
 * needs no identity check of its own: the only Operator is the caller.
 *
 * @param runtime - The runtime that owns the identity service.
 * @param env - The environment table that names the web origin.
 */
export function createAuthRouter(runtime: ServerRuntime, env: EnvTable) {
  /** The device this request came from; the settings screen marks it as "this one". */
  const whoami = publicProcedure
    .route({ method: "GET", path: "/auth/whoami" })
    .handler(({ context }) => ({
      tokenId: context.auth.tokenId,
      userId: context.auth.userId,
    }));

  /** Every Access Token, oldest first. The clear token is never returned here. */
  const listTokens = publicProcedure
    .route({ method: "GET", path: "/auth/tokens" })
    .handler(async ({ context }) => ({
      currentTokenId: context.auth.tokenId,
      tokens: await runtime.auth.listAccessTokens(),
    }));

  /**
   * Mint one Sign-in Ticket.
   *
   * The clear ticket appears in this response and nowhere else. It expires in ten
   * minutes and buys one exchange, so a copy of the sign-in link stops working on
   * its own.
   *
   * The answer carries the whole Sign-in Link, not just the ticket. The caller may
   * be the desktop shell, whose document origin (`aify-app://`) is an address no
   * other device can open, so the server names the web origin itself.
   */
  const mintTicket = publicProcedure
    .route({ method: "POST", path: "/auth/tickets" })
    .input(mintSchema)
    .handler(async ({ context, input }) => {
      const minted = await runtime.auth.mintSignInTicket(input.name);
      const webOrigin = await resolveWebAppOrigin(context.origin, env);

      return {
        id: minted.id,
        ticket: minted.token,
        url: buildSignInUrl({ ticket: minted.token, webOrigin }),
      };
    });

  /** Revoke one Access Token. The next request from that device answers 401. */
  const revokeToken = publicProcedure
    .route({ method: "POST", path: "/auth/tokens/revoke" })
    .input(revokeSchema)
    .handler(async ({ input }) => {
      await runtime.auth.revokeAccessToken(input.id);

      return { ok: true as const };
    });

  return { listTokens, mintTicket, revokeToken, whoami };
}
