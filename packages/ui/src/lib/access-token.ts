/**
 * This device's Access Token.
 *
 * The token lives in page storage. It is the whole credential: every request
 * carries it in an `Authorization` header, and the WebSocket carries it as a
 * subprotocol. There is no cookie, so nothing arrives here from the browser on its
 * own.
 *
 * A fresh install gets its first token two ways: a sign-in link that carries
 * `?token=...`, or — inside the desktop shell — the token the main process kept
 * from the run that minted it.
 */
import { SIGN_IN_TOKEN_PARAM } from "@workspace/shared/constants";

/** Where this device keeps its token. One key, so a reset is one call. */
const STORAGE_KEY = "aify.access-token";

/** The bridge the desktop shell injects; absent in a browser. */
interface DesktopBridge {
  accessToken?: () => Promise<string | undefined>;
}

const bridge = (): DesktopBridge | undefined =>
  (globalThis as { aifyDesktop?: DesktopBridge }).aifyDesktop;

/** The stored token, or `undefined` when this device has none. */
export const readAccessToken = (): string | undefined => {
  try {
    const value = globalThis.localStorage?.getItem(STORAGE_KEY)?.trim();

    return value === undefined || value === "" ? undefined : value;
  } catch {
    return undefined;
  }
};

/** Store the token for this device. */
export const storeAccessToken = (token: string): void => {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, token);
  } catch {
    // A storage that refuses the write leaves the session anonymous; the gate
    // then asks for a new link rather than pretending to be signed in.
  }
};

/** Forget this device's token. The server still holds the row: revoke it there. */
export const forgetAccessToken = (): void => {
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to do: the request that follows answers 401.
  }
};

/**
 * Take the token out of the address bar, then tidy the URL.
 *
 * The parameter stays while the token is unconfirmed, so a refresh can try again;
 * the caller strips it once it is stored.
 *
 * @returns The token the address carried, when it carried one.
 */
export const readAccessTokenFromUrl = (): string | undefined => {
  const value = new URL(globalThis.location.href).searchParams
    .get(SIGN_IN_TOKEN_PARAM)
    ?.trim();

  return value === undefined || value === "" ? undefined : value;
};

/** Remove the token parameter from the address bar and from history. */
export const stripAccessTokenFromUrl = (): void => {
  const url = new URL(globalThis.location.href);

  if (!url.searchParams.has(SIGN_IN_TOKEN_PARAM)) {
    return;
  }

  url.searchParams.delete(SIGN_IN_TOKEN_PARAM);

  try {
    globalThis.history.replaceState(globalThis.history.state, "", url);
  } catch {
    // A document that refuses the rewrite keeps the token in its address. The
    // gate has already stored it, so the session works; only the address is
    // untidy, and staying signed in matters more than that.
  }
};

/**
 * The token to send, taking the first one from the address bar or the shell.
 *
 * It is synchronous about what it already has, and only awaits the desktop bridge
 * on a fresh install.
 *
 * @returns The token, or `undefined` when this device has none yet.
 */
export const ensureAccessToken = async (): Promise<string | undefined> => {
  const stored = readAccessToken();

  if (stored !== undefined) {
    return stored;
  }

  const fromUrl = readAccessTokenFromUrl();

  if (fromUrl !== undefined) {
    return fromUrl;
  }

  const accessToken = bridge()?.accessToken;

  if (accessToken === undefined) {
    return undefined;
  }

  const fromShell = await accessToken();

  return fromShell === undefined || fromShell === "" ? undefined : fromShell;
};

/**
 * The headers that present this device's token.
 *
 * Empty when there is no token, so a request that cannot be authenticated still
 * reaches the server and gets an honest 401.
 */
export const accessTokenHeaders = (): Record<string, string> => {
  const token = readAccessToken();

  return token === undefined ? {} : { authorization: `Bearer ${token}` };
};
