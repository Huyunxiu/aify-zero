/**
 * Ask the embedded server for an Access Token when this shell holds none.
 *
 * The server mints one only while its database holds no token at all, so a shell
 * that lost its copy — a new profile, a deleted file, a database that outlived
 * the profile — is locked out: the window has nothing to present, so it shows the
 * sign-in wall, and the outbox upgrade answers 401. No run prints a sign-in link
 * either, because a link carries a token and this run minted none.
 *
 * The shell runs on the same machine and can read the same database, so it is the
 * device the first mint was for. It asks again instead of waiting for a flag that
 * nobody can see. A browser or a phone has no such standing and still needs a
 * sign-in link.
 */

import { MINT_ACCESS_TOKEN_ENV } from "@workspace/shared/constants";

/** The environment addition that makes the child server mint one token. */
export const startupTokenEnvironment = (
  storedToken?: string
): Record<string, string> =>
  // The first run keeps its token, so later runs ask for nothing.
  storedToken === undefined ? { [MINT_ACCESS_TOKEN_ENV]: "1" } : {};
