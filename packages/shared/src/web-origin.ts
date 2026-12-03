/**
 * Where the web app is served.
 *
 * The server prints a sign-in address and the settings screen shows a QR code, so
 * both need the same answer to "which origin does a device open?" — the Vite
 * development server, an explicitly configured web origin, or the API server
 * itself when it hosts the built files.
 *
 * Nothing here reads a database or a file, so a browser bundle can import it.
 */
import { formatOrigin } from "./api-endpoint";
import {
  DEFAULT_WEB_PORT,
  SIGN_IN_TICKET_PARAM,
  WEB_PORT_ENV,
} from "./constants";

/** The origin a device reaches from outside, for example `https://aify.example.com`. */
export const PUBLIC_ORIGIN_ENV = "AIFY_PUBLIC_ORIGIN";

/** The origin of the web document; during development it is Vite. */
export const WEB_ORIGIN_ENV = "AIFY_WEB_ORIGIN";

/** The location of `apps/web/dist`; when unset the repository layout decides. */
export const WEB_ROOT_ENV = "AIFY_WEB_ROOT";

/** An environment table; tests pass their own object. */
export type EnvTable = Readonly<Record<string, string | undefined>>;

const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * Read one environment variable as a canonical origin.
 *
 * Only a bare `scheme://host[:port]` is accepted: an address with a path or a
 * query makes the sign-in address ambiguous, so failing at startup is better than
 * guessing.
 *
 * @param raw - The raw value.
 * @param name - The variable name, for the error message.
 * @returns The canonical origin, for example `https://aify.example.com`.
 */
const parseOrigin = (raw: string, name: string): string => {
  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute origin such as https://host`);
  }

  if (
    !HTTP_PROTOCOLS.has(url.protocol) ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error(
      `${name} must be a bare origin without path or credentials`
    );
  }

  return url.origin;
};

const readEnv = (env: EnvTable, name: string): string | undefined => {
  const raw = env[name]?.trim();

  return raw === undefined || raw === "" ? undefined : raw;
};

/** The externally reachable origin, or `undefined` when nobody configured one. */
export function resolvePublicOrigin(env: EnvTable = process.env) {
  const raw = readEnv(env, PUBLIC_ORIGIN_ENV);

  return raw === undefined ? undefined : parseOrigin(raw, PUBLIC_ORIGIN_ENV);
}

/** The web document origin, or `undefined` when nobody configured one. */
export function resolveWebOrigin(env: EnvTable = process.env) {
  const raw = readEnv(env, WEB_ORIGIN_ENV);

  return raw === undefined ? undefined : parseOrigin(raw, WEB_ORIGIN_ENV);
}

/**
 * The development Vite origin.
 *
 * It reads the same port variable as `apps/web/vite.shared.ts`, so neither
 * process has to guess where the other one landed.
 */
export function resolveDevWebOrigin(env: EnvTable = process.env): string {
  const raw = readEnv(env, WEB_PORT_ENV);
  const port = raw === undefined ? DEFAULT_WEB_PORT : Number(raw);

  return formatOrigin(
    "127.0.0.1",
    Number.isInteger(port) && port > 0 ? port : DEFAULT_WEB_PORT
  );
}

/**
 * Build the address that signs one device in.
 *
 * The server prints it and the settings screen shows it, so both spell it here.
 *
 * @param options - The web origin, and the Sign-in Ticket to carry.
 */
export const buildSignInUrl = ({
  webOrigin,
  ticket,
}: {
  readonly webOrigin: string;
  readonly ticket: string;
}): string => {
  const url = new URL("/", webOrigin);
  url.searchParams.set(SIGN_IN_TICKET_PARAM, ticket);

  return url.href;
};
