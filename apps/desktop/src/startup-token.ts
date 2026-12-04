/**
 * Tell the embedded server which Access Token this shell holds.
 *
 * The server mints a replacement only when that token no longer resolves. A shell
 * that holds none — a new profile, a deleted file — asks outright. A shell whose
 * token the server refuses — the device was revoked, or the database moved on
 * without the file — is the case the old rule missed: the flag then said "this
 * shell has a token", so nothing was minted, and the window presented a credential
 * that answered 401.
 *
 * The shell runs on the same machine as the server and keeps its token in a `0600`
 * file, so carrying the token to the child crosses no boundary the file did not
 * already cross. A browser or a phone has no such standing and still needs a
 * Sign-in Link.
 */

import {
  MINT_ACCESS_TOKEN_ENV,
  SHELL_ACCESS_TOKEN_ENV,
} from "@workspace/shared/constants";

/** The environment addition that lets the child server decide whether to mint. */
export const startupTokenEnvironment = (
  storedToken?: string
): Record<string, string> =>
  storedToken === undefined
    ? { [MINT_ACCESS_TOKEN_ENV]: "1" }
    : { [SHELL_ACCESS_TOKEN_ENV]: storedToken };
