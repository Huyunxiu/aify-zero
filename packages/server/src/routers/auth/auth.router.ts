import { z } from "zod";

import { ACCESS_TOKEN_NAME_MAX_LENGTH } from "../../auth";
import { publicProcedure } from "../../index";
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
 */
export function createAuthRouter(runtime: ServerRuntime) {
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
   * Mint one Access Token.
   *
   * The clear value appears in this response and nowhere else: the row stores a
   * hash. The caller must show it once and let the user copy it or scan it.
   */
  const mintToken = publicProcedure
    .route({ method: "POST", path: "/auth/tokens" })
    .input(mintSchema)
    .handler(
      async ({ input }) => await runtime.auth.mintAccessToken(input.name)
    );

  /**
   * Mint one Sign-in Ticket.
   *
   * The clear ticket appears in this response and nowhere else. It expires in ten
   * minutes and buys one exchange, so a copy of the sign-in link stops working on
   * its own.
   */
  const mintTicket = publicProcedure
    .route({ method: "POST", path: "/auth/tickets" })
    .input(mintSchema)
    .handler(async ({ input }) => {
      const minted = await runtime.auth.mintSignInTicket(input.name);

      return { id: minted.id, ticket: minted.token };
    });

  /** Revoke one Access Token. The next request from that device answers 401. */
  const revokeToken = publicProcedure
    .route({ method: "POST", path: "/auth/tokens/revoke" })
    .input(revokeSchema)
    .handler(async ({ input }) => {
      await runtime.auth.revokeAccessToken(input.id);

      return { ok: true as const };
    });

  return { listTokens, mintTicket, mintToken, revokeToken, whoami };
}
