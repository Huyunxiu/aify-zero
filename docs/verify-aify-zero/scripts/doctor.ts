/**
 * Read-only proof that the recorded scene is worth driving.
 *
 * It answers one question: is this scene still the scene I think it is? It
 * checks the recorded process, the API health route with the recorded token, the
 * web origin that the Sign-in Link points at, and the evidence directory.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
 */
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const STATE_PATH = join(REPO_ROOT, ".e2e", "verify", "current.json");
const EVIDENCE_ROOT = join(REPO_ROOT, ".e2e", "verify", "evidence");

type SceneState = {
  readonly scenario: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly loginUrl: string;
  readonly apiUrl: string;
  readonly token: string;
  readonly projectDir: string;
  readonly runDir: string;
};

/** A failed check. The message is the whole report. */
class CheckFailedError extends Error {
  readonly name = "CheckFailedError";
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const status = async (
  url: string,
  headers: Record<string, string> = {},
  method = "GET"
): Promise<number> => {
  try {
    const response = await fetch(url, {
      ...(method === "GET" ? {} : { body: "{}" }),
      headers: { "content-type": "application/json", ...headers },
      method,
      redirect: "follow",
    });
    return response.status;
  } catch {
    return 0;
  }
};

const readState = (): SceneState => {
  if (!existsSync(STATE_PATH)) {
    throw new CheckFailedError(
      `no scene at ${STATE_PATH}; start one with scene.ts --scenario <name>`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(STATE_PATH, "utf-8"));
  } catch {
    throw new CheckFailedError(
      `${STATE_PATH} is not valid JSON; stop the scene and start a new one`
    );
  }
  return parsed as SceneState;
};

const main = async (): Promise<void> => {
  const state = readState();

  if (!isAlive(state.pid)) {
    throw new CheckFailedError(
      `scene process ${state.pid} is gone; remove ${STATE_PATH} and start a new scene`
    );
  }
  console.log(`ok    scene process ${state.pid} (${state.scenario})`);

  const apiStatus = await status(`${state.apiUrl}/health`, {
    authorization: `Bearer ${state.token}`,
  });
  if (apiStatus !== 200) {
    throw new CheckFailedError(
      `API health returned ${apiStatus || "no response"}; logs: ${state.runDir}/logs/api.log`
    );
  }
  console.log(`ok    API health with the recorded token (${apiStatus})`);

  // `/health` answers anyone: the shell probes an origin before it holds a
  // token. A protected route is the one that proves the check is on.
  const unauthStatus = await status(`${state.apiUrl}/api/rpc/lang`, {}, "POST");
  if (unauthStatus !== 401) {
    throw new CheckFailedError(
      `a protected route without a token returned ${unauthStatus}; the token check is off`
    );
  }
  console.log(`ok    API refuses a request without a token (${unauthStatus})`);

  const webOrigin = new URL(state.loginUrl).origin;
  const webStatus = await status(webOrigin);
  if (webStatus !== 200) {
    throw new CheckFailedError(
      `web origin ${webOrigin} returned ${webStatus}; logs: ${state.runDir}/logs/web.log`
    );
  }
  console.log(`ok    web origin ${webOrigin} (${webStatus})`);

  const loginStatus = await status(state.loginUrl);
  if (loginStatus !== 200) {
    throw new CheckFailedError(
      `Sign-in Link page returned ${loginStatus}; logs: ${state.runDir}/logs/web.log`
    );
  }
  console.log(
    `ok    Sign-in Link page answers (${loginStatus}); a spent ticket answers too`
  );

  try {
    mkdirSync(EVIDENCE_ROOT, { recursive: true });
    accessSync(EVIDENCE_ROOT, constants.W_OK);
  } catch {
    throw new CheckFailedError(
      `evidence directory ${EVIDENCE_ROOT} is not writable`
    );
  }
  console.log(`ok    evidence directory ${EVIDENCE_ROOT}`);

  console.log(`[doctor] ready: ${webOrigin}`);
};

try {
  await main();
} catch (error) {
  console.error(
    `[doctor] FAIL ${error instanceof CheckFailedError ? error.message : String(error)}`
  );
  process.exit(1);
}
