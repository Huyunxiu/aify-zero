/**
 * Start or stop one live verification scene for the Aify Zero app.
 *
 * A scene holds a temporary HOME, database, and project, one fake provider, the
 * real API process, and the Vite dev server. `start` prints the Sign-in Link and
 * holds until a signal arrives. `stop` ends the scene that `.e2e/verify/current.json`
 * names. Both keep the run logs under `.e2e/runs/`.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
 *   vp exec tsx docs/verify-aify-zero/scripts/scene.ts --fresh --scenario edit-then-answer
 *   vp exec tsx docs/verify-aify-zero/scripts/scene.ts link
 *   vp exec tsx docs/verify-aify-zero/scripts/scene.ts stop
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { startStack } from "../../../e2e/harness";

/** Repository root: this file lives under `docs/verify-aify-zero/scripts/`. */
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** One scene at a time: the driver and the doctor read this file. */
const STATE_DIR = join(REPO_ROOT, ".e2e", "verify");
const STATE_PATH = join(STATE_DIR, "current.json");

type SceneState = {
  readonly scenario: string;
  readonly pid: number;
  readonly startedAt: string;
  /** Sign-in Link: opening it sets the session cookie. */
  readonly loginUrl: string;
  readonly apiUrl: string;
  readonly token: string;
  /** Git repository that the scene's project points at. */
  readonly projectDir: string;
  /** Directory that holds `logs/api.log`, `logs/web.log`, and the database. */
  readonly runDir: string;
  /**
   * The data directory this scene owns.
   *
   * `sessions/<session id>/requests/<sha256>` under it holds the body each step
   * really sent, which is where a feature reads the model and the tools of a
   * run when the transcript carries only their digests.
   */
  readonly dataDir: string;
};

const argv = process.argv.slice(2);

const valueOf = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
};

const writeState = (state: SceneState): void => {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(STATE_PATH, `${JSON.stringify(state, undefined, 2)}\n`);
};

const readState = (): SceneState => {
  if (!existsSync(STATE_PATH)) {
    throw new Error(
      `no scene is recorded in ${STATE_PATH}; start one with scene.ts --scenario <name>`
    );
  }
  return JSON.parse(readFileSync(STATE_PATH, "utf-8")) as SceneState;
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const stopRecordedScene = async (): Promise<void> => {
  const state = readState();
  if (!isAlive(state.pid)) {
    rmSync(STATE_PATH, { force: true });
    console.log(
      `[verify] scene ${state.pid} already gone; removed stale state`
    );
    return;
  }

  process.kill(state.pid, "SIGTERM");
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && isAlive(state.pid)) {
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }

  if (isAlive(state.pid)) {
    throw new Error(
      `scene ${state.pid} did not stop; it still holds its ports`
    );
  }
  console.log(`[verify] stopped; logs stay in ${state.runDir}`);
};

/**
 * Mint a fresh Sign-in Link for the recorded scene.
 *
 * A ticket expires after ten minutes and buys one exchange, so the link that
 * `start` printed goes stale during a long pass. This command writes a new link
 * into the state file.
 */
const refreshLink = async (): Promise<void> => {
  const state = readState();

  if (!isAlive(state.pid)) {
    throw new Error(
      `scene process ${state.pid} is gone; start a new scene with scene.ts --scenario <name>`
    );
  }

  const response = await fetch(`${state.apiUrl}/api/openapi/auth/tickets`, {
    body: JSON.stringify({ name: "verify pass" }),
    headers: {
      authorization: `Bearer ${state.token}`,
      "content-type": "application/json",
    },
    method: "POST",
  });

  if (!response.ok) {
    throw new Error(
      `the API refused to mint a link: ${response.status} ${await response.text()}`
    );
  }

  const { url } = (await response.json()) as { url: string };

  writeState({ ...state, loginUrl: url });
  console.log(`[verify] login=${url}`);
};

if (argv[0] === "stop") {
  await stopRecordedScene();
} else if (argv[0] === "link") {
  await refreshLink();
} else {
  const scenario = valueOf("scenario") ?? "edit-then-answer";

  // `--fresh` stops the previously recorded scene first. Only the pid that the
  // state file names is signalled, so a stale file never kills another process.
  if (argv.includes("--fresh") && existsSync(STATE_PATH)) {
    await stopRecordedScene();
  }

  // A shell export must not point the scene at the real data directory or the
  // real database. The harness sets HOME and DATABASE_URL for the children.
  delete process.env.AIFY_DATA_DIR;

  const stack = await startStack({ scenario });
  const state: SceneState = {
    scenario,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    loginUrl: stack.loginUrl,
    apiUrl: stack.apiUrl,
    token: stack.token,
    projectDir: stack.projectDir,
    runDir: dirname(stack.projectDir),
    dataDir: stack.dataDir,
  };
  writeState(state);

  console.log(`[verify] scenario=${state.scenario}`);
  console.log(`[verify] runDir=${state.runDir}`);
  console.log(`[verify] login=${state.loginUrl}`);
  console.log(`[verify] api=${state.apiUrl}`);
  console.log("[verify] ready");

  let stopping: Promise<void> | undefined;
  const stop = (): void => {
    stopping ??= stack
      .stop({ keep: true })
      .then(() => {
        rmSync(STATE_PATH, { force: true });
        console.log(`[verify] stopped; logs stay in ${state.runDir}`);
        process.exit(0);
      })
      .catch((error: unknown) => {
        console.error(error);
        process.exit(1);
      });
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  // Hold the process open. The child processes keep it alive; a signal or `stop`
  // ends it.
  await new Promise<void>((resolve) => {
    process.once("SIGTERM", resolve);
  });
}
