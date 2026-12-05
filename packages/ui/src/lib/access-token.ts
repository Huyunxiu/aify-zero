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
import {
  SIGN_IN_TICKET_PARAM,
  SIGN_IN_TOKEN_PARAM,
} from "@workspace/shared/constants";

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
 * Read the Sign-in Ticket this address carries.
 *
 * A ticket is not an Access Token: it expires in ten minutes and buys one
 * exchange. It has its own parameter so it can never be mistaken for a token.
 *
 * @returns The ticket, or `undefined` when the address carries none.
 */
export const readSignInTicketFromUrl = (): string | undefined => {
  const value = new URL(globalThis.location.href).searchParams
    .get(SIGN_IN_TICKET_PARAM)
    ?.trim();

  return value === undefined || value === "" ? undefined : value;
};

/** Remove the ticket parameter from the address bar and from history. */
export const stripSignInTicketFromUrl = (): void => {
  const url = new URL(globalThis.location.href);

  if (!url.searchParams.has(SIGN_IN_TICKET_PARAM)) {
    return;
  }

  url.searchParams.delete(SIGN_IN_TICKET_PARAM);

  try {
    globalThis.history.replaceState(globalThis.history.state, "", url);
  } catch {
    // A document that refuses the rewrite keeps the ticket in its address. The
    // exchange has spent it by now, so the copy is worthless.
  }
};

/** One exchange, with no sharing. `redeemSignInTicket` is the seam callers use. */
const exchangeTicket = async (ticket: string): Promise<string | undefined> => {
  let response: Response;

  try {
    response = await fetch(new URL("api/auth/redeem", document.baseURI), {
      body: "{}",
      cache: "no-store",
      headers: {
        authorization: `Bearer ${ticket}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
  } catch {
    return undefined;
  }

  if (!response.ok) {
    return undefined;
  }

  const payload = (await response.json().catch(() => null)) as {
    token?: unknown;
  } | null;

  return typeof payload?.token === "string" && payload.token !== ""
    ? payload.token
    : undefined;
};

/**
 * Exchanges already started, keyed by the ticket they spend.
 *
 * A ticket buys one exchange, so two callers that ask at the same time must share
 * one request. React runs a mount effect twice, and the second exchange would spend
 * a ticket the first already spent — then report a working link as expired.
 */
const exchanges = new Map<string, Promise<string | undefined>>();

/** The credential an address carried, from either parameter. */
export interface PastedCredential {
  readonly ticket?: string;
  readonly token?: string;
}

/**
 * Read the credential out of an address a person pasted.
 *
 * The desktop window has no address bar: its document origin is `aify-app://`, so
 * the link cannot be opened there. A person copies the address from the server's
 * terminal instead, and this is where it lands. Only the credential matters — the
 * origin in the address belongs to the machine that printed it, and this page
 * already talks to its own server.
 *
 * @param pasted - The whole address, as pasted.
 * @returns The ticket or the token it carried, or `undefined` when it carried
 * neither.
 */
export const readPastedCredential = (
  pasted: string
): PastedCredential | undefined => {
  let url: URL;

  try {
    url = new URL(pasted.trim());
  } catch {
    return undefined;
  }

  const ticket = url.searchParams.get(SIGN_IN_TICKET_PARAM)?.trim();

  if (ticket !== undefined && ticket !== "") {
    return { ticket };
  }

  const token = url.searchParams.get(SIGN_IN_TOKEN_PARAM)?.trim();

  return token === undefined || token === "" ? undefined : { token };
};

/**
 * Exchange a Sign-in Ticket for this device's Access Token.
 *
 * The ticket rides in the header, exactly as a token does, so the server needs no
 * second credential path. Callers that ask for the same ticket share one request.
 *
 * @param ticket - The ticket the address carried.
 * @returns The Access Token, or `undefined` when the exchange refused it.
 */
export const redeemSignInTicket = async (
  ticket: string
): Promise<string | undefined> => {
  const started = exchanges.get(ticket);

  if (started !== undefined) {
    return await started;
  }

  const exchange = exchangeTicket(ticket);

  exchanges.set(ticket, exchange);

  const token = await exchange;

  // A refused exchange is worth another try: the server may have been starting.
  if (token === undefined) {
    exchanges.delete(ticket);
  }

  return token;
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

  const ticket = readSignInTicketFromUrl();

  if (ticket !== undefined) {
    // A ticket is not a token, so it must be exchanged. A refused exchange
    // answers nothing: falling through to another credential would hide why the
    // link did not work.
    const exchanged = await redeemSignInTicket(ticket);

    if (exchanged !== undefined) {
      // The exchange spent it. Leaving it in the address would spend it again on
      // the next attempt and report a working link as expired.
      stripSignInTicketFromUrl();
    }

    return exchanged;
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
