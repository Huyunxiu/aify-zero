/**
 * The sign-in link: where a device opens the app, and what makes that open a
 * sign-in.
 *
 * The link carries an Access Token in its query string. The page stores the token
 * and removes the parameter from the address bar. That token is the same one the
 * device then sends on every request, so one open is the whole sign-in.
 */
import { SIGN_IN_TOKEN_PARAM } from "@workspace/shared/constants";
import {
  resolveDevWebOrigin,
  resolvePublicOrigin,
  resolveWebOrigin,
} from "@workspace/shared/web-origin";
import type { EnvTable } from "@workspace/shared/web-origin";

/** Timeout for the development server probe; a miss must not delay startup. */
const DEV_SERVER_PROBE_TIMEOUT_MS = 300;

/**
 * Does a Vite development server answer on this origin?
 *
 * The probe asks one Vite-only endpoint: too many ordinary HTTP servers answer
 * `200` at their root to tell them apart.
 *
 * @param origin - The development origin.
 */
const hasDevServer = async (origin: string): Promise<boolean> => {
  try {
    const response = await fetch(new URL("/@vite/client", origin), {
      signal: AbortSignal.timeout(DEV_SERVER_PROBE_TIMEOUT_MS),
    });

    return response.ok;
  } catch {
    return false;
  }
};

/**
 * The origin a sign-in link lands on.
 *
 * An explicit setting wins. Otherwise the development server decides when it is
 * running, and the server itself answers when it is not. The probe depends only on
 * what is running, not on whether `apps/web/dist` exists: that directory survives a
 * build, so its presence would point a development link at a stale page.
 *
 * @param apiOrigin - The API server origin.
 * @param env - The environment table.
 */
export const resolveWebAppOrigin = async (
  apiOrigin: string,
  env: EnvTable = process.env
): Promise<string> => {
  const configured = resolveWebOrigin(env);

  if (configured !== undefined) {
    return configured;
  }

  // A remote deployment always serves both from one origin; only a local run has
  // a separate development server to find.
  if (resolvePublicOrigin(env) !== undefined) {
    return apiOrigin;
  }

  const devOrigin = resolveDevWebOrigin(env);

  return (await hasDevServer(devOrigin)) ? devOrigin : apiOrigin;
};

/**
 * Build the address that signs one device in.
 *
 * @param options - The web origin, and the token to carry.
 */
export const buildSignInUrl = ({
  webOrigin,
  token,
}: {
  readonly webOrigin: string;
  readonly token: string;
}): string => {
  const url = new URL("/", webOrigin);
  url.searchParams.set(SIGN_IN_TOKEN_PARAM, token);

  return url.href;
};
