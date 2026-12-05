/**
 * The origin a Sign-in Link lands on.
 *
 * The link carries a Sign-in Ticket in its query string, and the page exchanges
 * that ticket for an Access Token. A device that opens the link must reach the
 * app, not the API, so this answers the origin of the web document — which is a
 * development server, an explicit setting, or the API server itself.
 */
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
