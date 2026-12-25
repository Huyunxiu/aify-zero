/**
 * Drive one mapped feature against the recorded scene and save proof.
 *
 * The scene must already run (`scene.ts start`). This script mints its own
 * Sign-in Link, opens it in a headless Chromium, walks the feature path, writes one
 * screenshot per state into `.e2e/verify/evidence/<stamp>/`, and checks the
 * persisted side effect through the API. A ticket buys one exchange and expires in
 * ten minutes, so the recorded link goes stale during a long pass.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature session-lifecycle
 *
 * The scene's fake provider script must match the feature. Choose the scenario in
 * `scene.ts start`; this script names the one it needs and stops with the exact
 * command when the scene runs another one.
 */
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Locator, Page } from "@playwright/test";
import { FORBIDDEN_SUBAGENT_TOOLS } from "@workspace/agent";
import { SUBAGENT_NOTICE_STEP_SOURCE } from "@workspace/agent-client";

import { waitFor, postRpc } from "../../../e2e/harness";
import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

configurePlaywrightEnv();
// Configure the browser paths before `@playwright/test` loads.
const { chromium, expect } = await import("@playwright/test");

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const STATE_PATH = join(REPO_ROOT, ".e2e", "verify", "current.json");

/** The composer takes its accessible name from its placeholder text. */
const COMPOSER_NAME = "What would you like to know?";

type SceneState = {
  readonly scenario: string;
  readonly pid: number;
  readonly loginUrl: string;
  readonly apiUrl: string;
  readonly token: string;
  /** Where the scene keeps the recorded request bodies this pass reads. */
  readonly dataDir: string;
  /** The scene's own directory: its logs, its database, and its data. */
  readonly runDir: string;
};

type DriveContext = {
  readonly page: Page;
  readonly state: SceneState;
  readonly evidenceDir: string;
};

/** A failed step. The message names the step that broke. */
class DriveFailedError extends Error {
  readonly name = "DriveFailedError";
}

const argv = process.argv.slice(2);
const valueOf = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
};

/** Every recorded line, saved as `drive.log` when the pass ends. */
const log: string[] = [];

/** When this pass started, so each line says how far in it happened. */
const passStartedAt = Date.now();

/** Where this pass saves proof; set before the first step. */
let evidenceDir: string | undefined;

const record = (line: string): void => {
  const seconds = ((Date.now() - passStartedAt) / 1000).toFixed(1);
  const stamped = `+${seconds.padStart(6, " ")}s  ${line}`;
  log.push(stamped);
  console.log(stamped);
};

const flush = (): void => {
  if (evidenceDir !== undefined) {
    writeFileSync(join(evidenceDir, "drive.log"), `${log.join("\n")}\n`);
  }
};

const readState = (): SceneState => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(STATE_PATH, "utf-8"));
  } catch {
    throw new DriveFailedError(
      `no scene at ${STATE_PATH}; run scene.ts start first`
    );
  }
  return parsed as SceneState;
};

/**
 * Mint a fresh Sign-in Link for this pass.
 *
 * A ticket buys one exchange and expires after ten minutes, so a pass must not
 * depend on the link the scene recorded.
 */
const mintLoginUrl = async (state: SceneState): Promise<string> => {
  const response = await fetch(`${state.apiUrl}/api/openapi/auth/tickets`, {
    body: JSON.stringify({ name: "verify drive" }),
    headers: {
      authorization: `Bearer ${state.token}`,
      "content-type": "application/json",
    },
    method: "POST",
  });

  if (!response.ok) {
    throw new DriveFailedError(
      `the API refused to mint a Sign-in Link: ${response.status} ${await response.text()}`
    );
  }

  const { url } = (await response.json()) as { url: string };

  return url;
};

/** One user turn, in the shape the transport expects. */
const userTurn = (id: string, text: string) => ({
  id,
  type: "user",
  createdAt: 0,
  status: "done",
  content: [
    {
      id: `${id}-step`,
      type: "user",
      createdAt: 0,
      status: "done",
      content: [{ type: "text", text, createdAt: 0 }],
    },
  ],
});

const screenshot = async (
  context: DriveContext,
  name: string
): Promise<void> => {
  const path = join(context.evidenceDir, `${name}.png`);
  await context.page.screenshot({ path });
  record(`shot ${name}.png`);
};

/**
 * Session lifecycle: create, settle one turn, delete, then prove the session is
 * absent in the list, after a reload, and through the API.
 *
 * Needs the `session-delete` scenario: it titles the first session `Session one`.
 */
const driveSessionLifecycle = async (context: DriveContext): Promise<void> => {
  const { page, state } = context;

  if (state.scenario !== "session-delete") {
    throw new DriveFailedError(
      `scene runs scenario "${state.scenario}"; run scene.ts stop, then scene.ts --scenario session-delete`
    );
  }

  // A scene serves one pass: a failed pass leaves its session behind, and the
  // next run would then delete the wrong row and never reach the empty state.
  const before = await postRpc(state, "session/listSessions", {
    direction: "desc",
  });
  const leftover =
    (before.json as { json?: { sessions?: unknown[] } }).json?.sessions ?? [];
  if (leftover.length > 0) {
    throw new DriveFailedError(
      `the scene holds ${leftover.length} session(s); a pass needs a fresh scene: scene.ts stop, then scene.ts --scenario session-delete`
    );
  }

  await page.goto(await mintLoginUrl(state));
  const newSession = page.getByText("New Session", { exact: true });
  await expect(newSession).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "01-home");

  await newSession.click();
  const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
  await expect(composer).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "02-new-session");

  await composer.click();
  await page.keyboard.type("First message");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const settled = page.locator(
    '[data-slot="assistant-message"][data-turn-status="done"]'
  );
  await expect(settled).toHaveCount(1, { timeout: 60_000 });
  const row = page.getByRole("button", { name: /Session one/u });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "03-settled");

  // The API names the session id; the UI only shows the title.
  const listed = await postRpc(state, "session/listSessions", {
    direction: "desc",
  });
  const sessions = (
    listed.json as { json?: { sessions?: { id: string; title: string }[] } }
  ).json?.sessions;
  const target = sessions?.find((item) => item.title === "Session one");
  if (target === undefined) {
    throw new DriveFailedError(
      `the API list has no "Session one" row: ${JSON.stringify(listed.json)}`
    );
  }
  record(`session ${target.id}`);

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByText("Delete session", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await screenshot(context, "04-confirm");

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Start a session", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("Session one", { exact: true })).toHaveCount(0);
  await screenshot(context, "05-deleted");

  await page.reload();
  await expect(newSession).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Session one", { exact: true })).toHaveCount(0, {
    timeout: 20_000,
  });
  await screenshot(context, "06-after-reload");

  // Persisted side effect: the API refuses a new Inbox Item for the deleted id.
  const refused = await postRpc(state, "session/enqueueInboxItem", {
    sessionId: target.id,
    dedupeKey: "verify-after-delete",
    mode: "followup",
    turn: userTurn("verify-turn", "after delete"),
    model: { providerId: "fake", modelId: "fake-fast" },
  });
  const code = (refused.json as { json?: { code?: string } }).json?.code;
  if (refused.status !== 404 || code !== "SESSION_NOT_FOUND") {
    throw new DriveFailedError(
      `enqueue after delete returned ${refused.status} ${code ?? "no code"}; expected 404 SESSION_NOT_FOUND`
    );
  }
  record(
    "API refuses an Inbox Item for the deleted session (404 SESSION_NOT_FOUND)"
  );

  const after = await postRpc(state, "session/listSessions", {
    direction: "desc",
  });
  const afterSessions = (
    after.json as { json?: { sessions?: { id: string }[] } }
  ).json?.sessions;
  if (afterSessions?.some((item) => item.id === target.id) === true) {
    throw new DriveFailedError(`the API list still holds ${target.id}`);
  }
  record("API list does not hold the deleted session");
};

/** The model the scene starts on, and the one the continuation must move to. */
const FIRST_MODEL = "fake-fast";
const SECOND_MODEL = "fake-deep";

const FIRST_MESSAGE = "Start a subagent that reads the notes";

/** One more sentence for the parent, on the second model. */
const SECOND_MESSAGE = "One more question while the subagent works";

/** The parent's answer to the delegation: it ends the turn the child outlives. */
const FIRST_ANSWER = "Started AGENT-1. It will report when it is done.";

/** The parent's answer on the second model: it is what moves the session on. */
const SECOND_ANSWER = "Answered on the second model.";

/** The sentence that waits for the child's next run. */
const QUEUED_SENTENCE = "Now report the second line.";

/** The child's answer to the queued sentence, in its second run. */
const CONTINUATION_ANSWER = "The second line says: second line.";

/** The script's answer to a completion notice; one turn per settlement. */
const WAKE_ANSWER = "Noted.";

/** The marker of a completion notice (`subagentNotice.marker`). */
const NOTICE_MARKER = "Subagent finished";

/**
 * The line the `explore` definition puts in a child's prompt.
 *
 * The scene must not delegate with `general`: that is the fallback for a child
 * whose type is lost, so a rebuild that dropped the type would write the same
 * prompt and keep the same tools, and the check could not fail.
 */
const SUBAGENT_TYPE_LINE = "You are the exploration subagent.";

/** One part of a stored step: a text part, or a tool call with its result. */
type StoredPart = {
  readonly type: string;
  readonly text?: string;
};

/** The facts one model call recorded: its model, its policy, and its bodies. */
type StoredRequest = {
  readonly model: string;
  readonly approvalPolicy: string;
  readonly prompt: { readonly sha256: string };
  readonly tools: { readonly sha256: string };
};

/** One step of a stored turn. Only a model step carries the request facts. */
type StoredStep = {
  readonly type: string;
  /** Where the words came from: a notice names its own kind here. */
  readonly source?: string;
  readonly content: readonly StoredPart[];
  readonly request?: StoredRequest;
};

/** A model step, whose request facts the caller may read. */
type RequestedStep = StoredStep & { readonly request: StoredRequest };

/** One stored turn of a session, in the shape the turns route returns. */
type StoredTurn = {
  readonly type: string;
  readonly status: string;
  readonly content: readonly StoredStep[];
};

/** Read the turns of one session through the API. */
const turnsOf = async (
  state: SceneState,
  sessionId: string
): Promise<StoredTurn[]> => {
  const answer = await postRpc(state, "session/listSessionTurns", {
    sessionId,
  });

  return (answer.json as { json?: StoredTurn[] }).json ?? [];
};

/** Every text part of one turn, as the reader sees it. */
const textOf = (turn: StoredTurn): string =>
  turn.content
    .flatMap((step) => step.content)
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");

/** The settled model steps of one session, in order. */
const assistantStepsOf = (turns: readonly StoredTurn[]): RequestedStep[] =>
  turns
    .filter((turn) => turn.type === "assistant" && turn.status === "done")
    .flatMap((turn) => turn.content)
    .filter(
      (step): step is RequestedStep =>
        step.type === "assistant" && step.request !== undefined
    );

/**
 * Read one body a step recorded, by its digest.
 *
 * A child shares the parent's directory, so both sessions' bodies sit under the
 * parent session id.
 */
const recordedBody = (
  state: SceneState,
  parentSessionId: string,
  sha256: string
): string =>
  readFileSync(
    join(state.dataDir, "sessions", parentSessionId, "requests", sha256),
    "utf-8"
  );

/** The tool names of one recorded tool list, in the order it stores them. */
const recordedToolNamesOf = (body: string): string[] =>
  (JSON.parse(body) as { name: string }[]).map((entry) => entry.name);

/**
 * The subagent continuation: one queued sentence waits for a running child, and
 * the run that reads it assembles the parent session again.
 *
 * Needs the `subagent-continuation` scenario: two models, a child whose first
 * answer waits twenty-five seconds, and a second parent turn that moves the
 * session to the other model. The sentence is a queued Inbox Item, the same row the
 * composer's Queue mode writes, because a run-boundary row is the one a running
 * turn leaves alone. The run that follows the child's settlement must carry the
 * parent's latest model with the child's frozen Approval Policy, its own
 * subagent type, and its own tool list.
 */
const driveSubagentContinuation = async (
  context: DriveContext
): Promise<void> => {
  const { page, state } = context;

  // A scene serves one pass: a failed pass leaves its session behind, and the
  // next run would then read the wrong child.
  const before = await postRpc(state, "session/listSessions", {
    direction: "desc",
  });
  const leftover =
    (before.json as { json?: { sessions?: unknown[] } }).json?.sessions ?? [];
  if (leftover.length > 0) {
    throw new DriveFailedError(
      `the scene holds ${leftover.length} session(s); a pass needs a fresh scene: scene.ts stop, then scene.ts --scenario subagent-continuation`
    );
  }

  await page.goto(await mintLoginUrl(state));
  const newSession = page.getByText("New Session", { exact: true });
  await expect(newSession).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "01-home");

  await newSession.click();
  const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
  await expect(composer).toBeVisible({ timeout: 20_000 });

  // The model picker is a combobox with no name of its own: the model it holds
  // is its text, so the tile is found by the model it shows.
  const modelTile = (name: string) =>
    page.getByRole("combobox").filter({ hasText: name });
  await expect(modelTile(FIRST_MODEL)).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "02-new-session");

  // 1. The parent delegates. Its turn ends while the child still works.
  await composer.click();
  await page.keyboard.type(FIRST_MESSAGE);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  await expect(page.getByText(FIRST_ANSWER)).toBeVisible({ timeout: 60_000 });
  await expect(
    page.locator('[data-slot="assistant-message"][data-turn-status="done"]')
  ).toHaveCount(1, { timeout: 20_000 });
  await expect(page.locator('[data-slot="surfaced-subagent"]')).toBeVisible({
    timeout: 20_000,
  });
  await screenshot(context, "03-parent-run-ended");

  // The API names the session and the child the parent started.
  const listed = await postRpc(state, "session/listSessions", {
    direction: "desc",
  });
  const parentId = (listed.json as { json?: { sessions?: { id: string }[] } })
    .json?.sessions?.[0]?.id;
  if (parentId === undefined) {
    throw new DriveFailedError(
      `the API list has no session: ${JSON.stringify(listed.json)}`
    );
  }
  record(`session ${parentId}`);

  const child = await waitFor(async () => {
    const transcript = await postRpc(state, "session/listSessionTranscript", {
      sessionId: parentId,
      limit: 20,
    });
    const statuses = (
      transcript.json as {
        json?: { subagentStatuses?: Record<string, string> };
      }
    ).json?.subagentStatuses;
    const [found] = Object.entries(statuses ?? {});
    return found === undefined ? undefined : { id: found[0], status: found[1] };
  }, "the subagent the parent started");

  if (child.status !== "running") {
    throw new DriveFailedError(
      `the subagent is ${child.status}, not running: the pass reached it after it settled; the scene's first child rule needs a longer wait`
    );
  }
  record(`subagent ${child.id} is running while the parent run is done`);

  // 2. Queue one sentence for the child while it runs. A running turn leaves a
  //    run-boundary row alone, so it waits for the run the settlement opens.
  const queued = await postRpc(state, "session/enqueueInboxItem", {
    sessionId: child.id,
    dedupeKey: "verify-continuation",
    mode: "followup",
    turn: userTurn("verify-continuation", QUEUED_SENTENCE),
    // The model on the row is not what a continuation runs on. This pass keeps
    // the old one here, so the model the next run reports can only come from
    // the parent session.
    model: { providerId: "fake", modelId: FIRST_MODEL },
  });
  if (queued.status !== 200) {
    throw new DriveFailedError(
      `the API refused the queued sentence: ${queued.status} ${JSON.stringify(queued.json)}`
    );
  }
  const row = (queued.json as { json?: { item?: { deliverAt?: string } } })
    .json;
  if (row?.item?.deliverAt !== "run-boundary") {
    throw new DriveFailedError(
      `the row waits for ${row?.item?.deliverAt ?? "nothing"}, not the next run; a step-boundary row enters the running turn`
    );
  }
  record(`queued the sentence for ${child.id} at the run boundary`);

  // Tighten the session's posture. The child copied its own at creation, so the
  // continuation must still run under that one.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitemradio", { name: /^Read-only/u }).click();
  await expect(
    page.getByRole("button", { name: "Read-only", exact: true })
  ).toBeVisible({ timeout: 20_000 });
  record("the session posture is now readonly");
  await screenshot(context, "04-queued-and-tightened");

  // 3. Move the session to the second model and speak again, so the payload a
  //    continuation resolves is this one. The child must still be running.
  await modelTile(FIRST_MODEL).click();
  await page.getByRole("option", { name: SECOND_MODEL }).click();
  await expect(modelTile(SECOND_MODEL)).toBeVisible({ timeout: 20_000 });
  await composer.click();
  await page.keyboard.type(SECOND_MESSAGE);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(SECOND_ANSWER)).toBeVisible({ timeout: 60_000 });
  record(`the session ran one turn on ${SECOND_MODEL}`);
  await screenshot(context, "05-latest-model-and-posture");

  // 4. The child settles, then reads the queued sentence in a run of its own.
  const steps = await waitFor(
    async () => {
      const found = assistantStepsOf(await turnsOf(state, child.id));
      return found.length >= 2 ? found : undefined;
    },
    "the subagent's continuation",
    90_000
  );
  const childTurns = await turnsOf(state, child.id);
  const queuedTurn = childTurns.find(
    (turn) =>
      turn.type === "user" &&
      turn.content.some((step) =>
        step.content.some((part) => part.text === QUEUED_SENTENCE)
      )
  );
  if (queuedTurn === undefined) {
    throw new DriveFailedError(
      `the child's transcript holds no turn for the queued sentence: ${QUEUED_SENTENCE}`
    );
  }
  record("the child holds the queued sentence as a turn of its own");

  const [firstRun, continuation] = steps as [RequestedStep, RequestedStep];
  record(
    `child run 1: model=${firstRun.request.model} policy=${firstRun.request.approvalPolicy}`
  );
  record(
    `child run 2: model=${continuation.request.model} policy=${continuation.request.approvalPolicy}`
  );

  const childText = continuation.content
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");
  if (childText !== CONTINUATION_ANSWER) {
    throw new DriveFailedError(
      `the continuation answered "${childText}", not the queued sentence's answer`
    );
  }
  record(`the continuation read the queued sentence: ${childText}`);

  if (continuation.request.model !== SECOND_MODEL) {
    throw new DriveFailedError(
      `the continuation ran on ${continuation.request.model}, not the session's latest model ${SECOND_MODEL}`
    );
  }
  if (continuation.request.model === firstRun.request.model) {
    throw new DriveFailedError(
      `the continuation kept the model of the child's first run (${firstRun.request.model})`
    );
  }
  record(`the continuation used the parent's latest model (${SECOND_MODEL})`);

  if (continuation.request.approvalPolicy !== "edit") {
    throw new DriveFailedError(
      `the continuation ran with ${continuation.request.approvalPolicy}; the child froze edit`
    );
  }
  const session = await postRpc(state, "session/getSession", {
    sessionId: parentId,
  });
  const rowPolicy = (
    session.json as { json?: { session?: { approvalPolicy?: string } } }
  ).json?.session?.approvalPolicy;
  if (rowPolicy !== "readonly") {
    throw new DriveFailedError(
      `the session row reads ${rowPolicy ?? "nothing"}, not the readonly this pass set`
    );
  }
  record(
    "the child kept its frozen edit policy while the session moved to readonly"
  );

  // The rebuild kept the child's own type: its prompt still carries the line
  // that definition writes, and it is the very prompt the first run sent.
  const prompt = recordedBody(
    state,
    parentId,
    continuation.request.prompt.sha256
  );
  if (!prompt.includes(SUBAGENT_TYPE_LINE)) {
    throw new DriveFailedError(
      `the continuation prompt lost the subagent type line: ${prompt.slice(0, 200)}`
    );
  }
  if (continuation.request.prompt.sha256 !== firstRun.request.prompt.sha256) {
    throw new DriveFailedError(
      "the continuation prompt differs from the one the child's first run sent"
    );
  }
  record("the continuation kept the child's subagent type and prompt");

  // 5. The rebuild assembled the child's own tools, not the parent's and not an
  //    empty set: a disposed parent would have sent no tool at all.
  const tools = recordedToolNamesOf(
    recordedBody(state, parentId, continuation.request.tools.sha256)
  );
  record(`continuation tools: ${tools.join(", ")}`);
  if (tools.length === 0 || !tools.includes("read-file")) {
    throw new DriveFailedError(
      `the continuation declared ${tools.length} tool(s); a live child declares its own set`
    );
  }
  const parentOnly = tools.filter((name) => FORBIDDEN_SUBAGENT_TOOLS.has(name));
  if (parentOnly.length > 0) {
    throw new DriveFailedError(
      `the continuation declared ${parentOnly.join(", ")}, which only a parent may call`
    );
  }
  if (continuation.request.tools.sha256 !== firstRun.request.tools.sha256) {
    throw new DriveFailedError(
      "the continuation declared a different tool list from the child's first run"
    );
  }
  record(`the continuation kept the child's own ${tools.length} tools`);

  // Each settlement reaches the parent as one notice, and each notice opens a
  // turn. A pass that stopped at "two notices" would miss a wake that never ran.
  await expect(page.getByRole("note", { name: NOTICE_MARKER })).toHaveCount(2, {
    timeout: 60_000,
  });
  const wake = await waitFor(async () => {
    const turns = await turnsOf(state, parentId);
    // Only the four turns this pass is about: the notice a settlement wrote,
    // and the reply turn it opened. A step count would pass a retry inside one
    // turn, so the check is on turns, and on their alternation.
    // A turn that opened and never settled must not count: the reader shows
    // partial text while a turn runs, so text alone proves nothing.
    const wanted = turns.filter(
      (turn) =>
        turn.status === "done" &&
        ((turn.type === "user" &&
          turn.content.some(
            (step) => step.source === SUBAGENT_NOTICE_STEP_SOURCE
          )) ||
          (turn.type === "assistant" && textOf(turn) === WAKE_ANSWER))
    );

    return wanted.length === 4 ? wanted : undefined;
  }, "the parent's answer to each settlement");
  const alternates = wake.every(
    (turn, index) => turn.type === (index % 2 === 0 ? "user" : "assistant")
  );
  if (!alternates) {
    throw new DriveFailedError(
      `the settlements and replies do not alternate: ${wake.map((turn) => turn.type).join(", ")}`
    );
  }
  record("the parent answered 2 settlements, each in a turn of its own");
  await screenshot(context, "06-continuation-settled");
};

/** The scenario file this pass needs, relative to the repository root. */
const SIDE_SCENARIO = "docs/verify-aify-zero/scenes/side-session.json";

const HOST_QUESTION = "Explain the release process";
const SIDE_QUESTION = "What does the changelog say?";
const HOST_ANSWER = "Host answer.";
const SIDE_ANSWER = "Side answer.";

type SessionRow = {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly parentSessionId: string | null;
};

const sessionsOf = (response: { json: unknown }): SessionRow[] =>
  (
    response.json as {
      json?: { sessions?: SessionRow[] };
    }
  ).json?.sessions ?? [];

const transcriptIdsOf = (response: { json: unknown }): string[] =>
  (
    response.json as {
      json?: { items?: { id: string }[] };
    }
  ).json?.items?.map((item) => item.id) ?? [];

/**
 * Side Session: ask `/btw` beside a streaming host, then promote the result.
 *
 * Needs the `side-session` scene: its host answer waits six seconds before the
 * first chunk, so the pass can type while the host is still running.
 */
const driveSideSession = async (context: DriveContext): Promise<void> => {
  const { page, state } = context;
  const sideSwitcher = () =>
    page.locator(
      '[role="tabpanel"][data-selected] button[aria-label="Side sessions"]'
    );

  const before = sessionsOf(
    await postRpc(state, "session/listSessions", { direction: "desc" })
  );
  if (before.length > 0) {
    throw new DriveFailedError(
      `the scene holds ${before.length} session(s); a pass needs a fresh scene: scene.ts stop, then scene.ts --scenario ${SIDE_SCENARIO}`
    );
  }

  await page.goto(await mintLoginUrl(state));
  const newSession = page.getByText("New Session", { exact: true });
  await expect(newSession).toBeVisible({ timeout: 20_000 });
  await newSession.click();

  const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
  await expect(composer).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "01-draft");

  // The host run starts, and the side question goes in while it streams.
  await composer.click();
  await page.keyboard.type(HOST_QUESTION);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  // The command menu writes the mention the Composer parses; raw `/btw` works
  // too, and the menu is the path a person takes from the `/` list.
  await composer.click();
  await page.keyboard.type("/");
  await page.keyboard.type("btw");
  await page.keyboard.press("Enter");
  await page.keyboard.type(SIDE_QUESTION);
  await page.keyboard.press("Enter");

  const promote = page.getByRole("button", { name: "Promote", exact: true });
  await expect(promote).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(SIDE_QUESTION)).toBeVisible();
  await screenshot(context, "02-side-beside-host");

  await expect(page.getByText(SIDE_ANSWER)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(HOST_ANSWER)).toBeVisible({ timeout: 60_000 });
  await screenshot(context, "03-both-answers");

  const listed = sessionsOf(
    await postRpc(state, "session/listSessions", { direction: "desc" })
  );
  const host =
    listed.find((item) => item.title === "Release notes") ?? listed[0];
  if (host === undefined) {
    throw new DriveFailedError(
      `the API list has no host session: ${JSON.stringify(listed)}`
    );
  }
  record(`host ${host.id}`);

  const sides = sessionsOf(
    await postRpc(state, "session/listSideSessions", { sessionId: host.id })
  );
  const side = sides.find((item) => item.title === "Changelog") ?? sides[0];
  if (side === undefined) {
    throw new DriveFailedError(
      `the host has no Side Session: ${JSON.stringify(sides)}`
    );
  }
  if (side.kind !== "side" || side.parentSessionId !== host.id) {
    throw new DriveFailedError(
      `the side row is kind=${side.kind} parent=${side.parentSessionId}; expected side under ${host.id}`
    );
  }
  if (listed.some((item) => item.id === side.id)) {
    throw new DriveFailedError(
      `the main list holds the Side Session ${side.id}`
    );
  }
  record(
    `side ${side.id} kind=side parent=${host.id}; hidden from the main list`
  );

  // The first side started while the host was still streaming, so it inherited
  // nothing: the only settled answer did not exist yet. Its own two turns must
  // not borrow the host's ids.
  const hostTurns = transcriptIdsOf(
    await postRpc(state, "session/listSessionTranscript", {
      sessionId: host.id,
    })
  );
  const earlyTurns = transcriptIdsOf(
    await postRpc(state, "session/listSessionTranscript", {
      sessionId: side.id,
    })
  );
  if (earlyTurns.some((id) => hostTurns.includes(id))) {
    throw new DriveFailedError(
      `a side started before the host settled still holds host turns: ${JSON.stringify({ hostTurns, earlyTurns })}`
    );
  }
  record(
    `a side started mid-run owns ${earlyTurns.length} turn(s) and inherits nothing`
  );

  // A second side, started after the host settled, inherits the host's branch
  // through the pointer: the same turn ids in the same order, not a copy.
  await sideSwitcher().click();
  await page
    .getByRole("menuitem", { name: "New side session", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Promote", exact: true })
  ).toBeVisible({
    timeout: 20_000,
  });

  const sidesAfterSecond = sessionsOf(
    await postRpc(state, "session/listSideSessions", { sessionId: host.id })
  );
  const inheritedSide = sidesAfterSecond.find((item) => item.id !== side.id);
  if (inheritedSide === undefined) {
    throw new DriveFailedError(
      `the switcher started no second side: ${JSON.stringify(sidesAfterSecond)}`
    );
  }
  const inheritedTurns = transcriptIdsOf(
    await postRpc(state, "session/listSessionTranscript", {
      sessionId: inheritedSide.id,
    })
  );
  if (JSON.stringify(inheritedTurns) !== JSON.stringify(hostTurns)) {
    throw new DriveFailedError(
      `the settled side did not inherit the host's turns: ${JSON.stringify({ hostTurns, inheritedTurns })}`
    );
  }
  await expect(page).toHaveURL(new RegExp(`side=${inheritedSide.id}`, "u"), {
    timeout: 20_000,
  });
  record(
    `a side started after the host settled inherits ${hostTurns.length} host turn(s)`
  );

  // Back to the first side, which holds the question this pass will promote.
  await sideSwitcher().click();
  await page
    .getByRole("menuitem")
    .filter({ hasText: side.title.trim() || "Untitled" })
    .click();
  await expect(page.getByText(SIDE_QUESTION)).toBeVisible({ timeout: 20_000 });

  // A settled side session on screen is read, so its notice would not fire.
  const settled = await waitFor(
    async () => {
      const response = await postRpc(state, "session/getSession", {
        sessionId: side.id,
      });
      const session = (
        response.json as { json?: { session?: { status?: string } } }
      ).json?.session;
      return session?.status === "idle" ? session : undefined;
    },
    "the side session to be marked read",
    60_000
  );
  record(`side status ${settled.status ?? "unknown"} after the read mark`);

  // Promote moves the row in place and opens it as a top-level session.
  await promote.click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${side.id}$`, "u"), {
    timeout: 20_000,
  });
  await expect(page.getByText(SIDE_QUESTION)).toBeVisible();
  await screenshot(context, "04-promoted");

  const promotedResponse = await postRpc(state, "session/getSession", {
    sessionId: side.id,
  });
  const promoted = (
    promotedResponse.json as {
      json?: { session?: { kind?: string; parentSessionId?: string | null } };
    }
  ).json?.session;
  if (promoted?.kind !== "main" || promoted.parentSessionId !== null) {
    throw new DriveFailedError(
      `the promoted row is kind=${promoted?.kind} parent=${promoted?.parentSessionId}; expected main with no host`
    );
  }

  const after = sessionsOf(
    await postRpc(state, "session/listSessions", { direction: "desc" })
  );
  if (!after.some((item) => item.id === side.id)) {
    throw new DriveFailedError(`the main list does not hold ${side.id}`);
  }
  const sidesAfter = sessionsOf(
    await postRpc(state, "session/listSideSessions", { sessionId: host.id })
  );
  if (sidesAfter.some((item) => item.id === side.id)) {
    throw new DriveFailedError(
      `the host still lists the promoted Side Session ${side.id}`
    );
  }
  record(
    `promoted row is main with no host, in the session list, out of the side list (${sidesAfter.length} other side(s) stay)`
  );
};

const AUTOMATIONS_SCENARIO = "docs/verify-aify-zero/scenes/automations.json";

/** The Prompt this pass writes; the run notices it carries. */
const AUTOMATION_PROMPT = "Check that the nightly build passed.";

const typeTime = async (
  page: Page,
  group: Locator,
  digits: string
): Promise<void> => {
  await group.getByRole("spinbutton").first().click();
  await page.keyboard.type(digits);
};

const commitDate = async (input: Locator, text: string): Promise<void> => {
  await input.fill(text);
  await input.press("Enter");
};

/**
 * Automations: the subpage creates one, Run now opens its run in the Session
 * Island, and delete takes both away.
 *
 * Needs the `automations` scene: it answers the title pass and one run.
 */
const driveAutomations = async (context: DriveContext): Promise<void> => {
  const { page, state } = context;

  if (state.scenario !== AUTOMATIONS_SCENARIO) {
    throw new DriveFailedError(
      `scene runs scenario "${state.scenario}"; run scene.ts stop, then scene.ts --scenario ${AUTOMATIONS_SCENARIO}`
    );
  }

  // A scene serves one pass, and an empty overview is the precondition: a row
  // from an earlier pass would make the folder and the counts prove nothing.
  const seeded = await postRpc(state, "automation/list", {});
  const existing =
    (seeded.json as { json?: { automations?: unknown[] } }).json?.automations ??
    [];
  if (existing.length > 0) {
    throw new DriveFailedError(
      `the scene holds ${existing.length} Automation(s); a pass needs a fresh scene: scene.ts stop, then scene.ts --scenario ${AUTOMATIONS_SCENARIO}`
    );
  }

  await page.goto(await mintLoginUrl(state));
  const newSession = page.getByText("New Session", { exact: true });
  await expect(newSession).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "01-home");

  // The button sits in the sidebar header and opens the page in the main pane.
  await page.getByRole("button", { name: "Automations" }).first().click();
  await expect(page).toHaveURL(/\/automations/u, { timeout: 20_000 });
  await expect(newSession).toBeVisible();
  await expect(page.getByText("No automations yet")).toBeVisible();
  await screenshot(context, "02-page-empty");

  await page.getByRole("button", { name: "New automation" }).first().click();
  await page.getByLabel("Prompt").fill(AUTOMATION_PROMPT);
  await page.locator("#automation-model").click();
  await page.getByRole("option", { name: /fake-fast/u }).click();
  const schedule = page.getByRole("radiogroup");
  await schedule.getByRole("radio", { name: "Monthly", exact: true }).click();
  await page.getByLabel("Day of month", { exact: true }).fill("15");
  await page
    .getByRole("switch", { name: "Limit to a date range", exact: true })
    .click();
  const startsDate = page.getByLabel("Starts date", { exact: true });
  const endsDate = page.getByLabel("Ends date", { exact: true });
  await expect(startsDate).not.toHaveValue("");
  await expect(endsDate).not.toHaveValue("");
  await commitDate(startsDate, "01/01/2099");
  await commitDate(endsDate, "12/31/2099");
  await typeTime(
    page,
    page.getByRole("group", { name: "Starts time", exact: true }),
    "1200a"
  );
  await typeTime(
    page,
    page.getByRole("group", { name: "Ends time", exact: true }),
    "1159p"
  );

  // A trigger reads the label a person picked, and the Time Zone line never
  // prints a raw setting.
  // The trigger prints the model id only; the provider shows as its icon.
  await expect(page.locator("#automation-model")).toContainText("fake-fast");
  await expect(
    schedule.getByRole("radio", { name: "Monthly", exact: true })
  ).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText(/Next run/u).first()).toBeVisible();
  await expect(page.getByText(/Time zone/u).first()).not.toContainText("null");
  await screenshot(context, "03-overview");

  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]+$/u, {
    timeout: 20_000,
  });
  await expect(
    page.getByRole("heading", { name: AUTOMATION_PROMPT, exact: true })
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByRole("radio", { name: "Overview", exact: true })
  ).toHaveAttribute("aria-checked", "true");

  const created = await postRpc(state, "automation/list", {});
  const automations =
    (
      created.json as {
        json?: {
          automations?: {
            id?: string;
            recurrence?: { day?: number; type?: string };
            startsAt?: number | null;
            endsAt?: number | null;
          }[];
        };
      }
    ).json?.automations ?? [];
  const [automation] = automations;
  const automationId = automation?.id;
  if (automationId === undefined) {
    throw new DriveFailedError("the API lists no Automation after create");
  }
  if (
    automation?.recurrence?.type !== "monthly" ||
    automation.recurrence.day !== 15 ||
    typeof automation.startsAt !== "number" ||
    typeof automation.endsAt !== "number"
  ) {
    throw new DriveFailedError(
      "the created Automation did not keep its monthly rule and Firing Window"
    );
  }
  record(
    `created Automation ${automationId} with its monthly rule and Firing Window`
  );
  await screenshot(context, "04-created");

  // Run now fires without moving the cadence, and the sidebar grows a folder.
  const beforeRun = await postRpc(state, "automation/get", { automationId });
  const dueBefore = (
    beforeRun.json as { json?: { automation?: { dueAt?: number } } }
  ).json?.automation?.dueAt;
  await page.getByRole("link", { name: "My automations" }).click();
  await expect(page).toHaveURL(/\/automations$/u, { timeout: 20_000 });
  const automationRow = page
    .getByRole("row")
    .filter({ hasText: AUTOMATION_PROMPT })
    .first();
  await automationRow
    .getByRole("button", { name: "Automation actions" })
    .click();
  await page.getByRole("menuitem", { name: "Run now" }).click();
  await expect(page.getByText("The automation is running.")).toBeVisible({
    timeout: 20_000,
  });

  const folders = await waitFor(
    async () => {
      const response = await postRpc(state, "automation/folders", {});
      const rows =
        (response.json as { json?: { folders?: unknown[] } }).json?.folders ??
        [];
      return rows.length > 0 ? rows : undefined;
    },
    "the sidebar to grow an Automations folder",
    60_000
  );
  record(`folders: ${folders.length}`);
  await screenshot(context, "05-folder");

  const run = await waitFor(
    async () => {
      const response = await postRpc(state, "automation/sessions", {
        automationId,
      });
      const rows =
        (
          response.json as {
            json?: {
              sessions?: { status?: string; id?: string; title?: string }[];
            };
          }
        ).json?.sessions ?? [];
      const settled =
        rows.length > 0 && rows.every((row) => row.status === "done");
      return settled ? rows[0] : undefined;
    },
    `the run of ${automationId} to settle`,
    60_000
  );
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} · /u.test(run.title ?? "")) {
    throw new DriveFailedError(
      `the run title is "${run.title ?? ""}"; expected "YYYY-MM-DD HH:mm · <summary>"`
    );
  }
  record(`run ${run.id ?? "?"} titled "${run.title ?? ""}"`);

  const afterRun = await postRpc(state, "automation/get", { automationId });
  const dueAfter = (
    afterRun.json as { json?: { automation?: { dueAt?: number } } }
  ).json?.automation?.dueAt;
  if (dueBefore !== dueAfter) {
    throw new DriveFailedError(
      `Run now moved dueAt from ${String(dueBefore)} to ${String(dueAfter)}`
    );
  }
  record("Run now left dueAt alone");

  const counts = await waitFor(
    async () => {
      const badge = await postRpc(state, "automation/badge", {});
      const current = (badge.json as { json?: { unread?: number } }).json;
      return (current?.unread ?? 0) >= 1 ? current : undefined;
    },
    "the badge to count the unread run",
    30_000
  );
  record(`badge unread ${String(counts.unread)}`);

  await automationRow
    .getByRole("button", { name: AUTOMATION_PROMPT, exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/automations/${automationId}$`, "u"),
    { timeout: 20_000 }
  );
  await expect(
    page.getByRole("radio", { name: "Overview", exact: true })
  ).toHaveAttribute("aria-checked", "true");

  await page.getByRole("radio", { name: /Run history/u }).click();
  await expect(
    page.getByRole("radio", { name: /Run history/u })
  ).toHaveAttribute("aria-checked", "true");

  // The selected run opens in the Run history view, in a Session Island of its
  // own beside the Automation page.
  const runRow = page
    .getByRole("button", { name: /\d{4}-\d{2}-\d{2} \d{2}:\d{2} · /u })
    .first();
  await expect(runRow).toBeVisible({ timeout: 30_000 });
  await runRow.click();
  await expect(page).toHaveURL(/[?&]run=/u, { timeout: 20_000 });
  await expect(page.locator(".island:visible")).toHaveCount(2);
  await expect(page.getByText("Automation fired")).toBeVisible({
    timeout: 30_000,
  });
  record("the run shows its notice in its own Session Island");
  await screenshot(context, "06-run");

  // The folder menu opens the Automation page.
  await page.getByRole("button", { name: "Automations" }).first().click();
  await expect(page).toHaveURL(/\/automations$/u, { timeout: 20_000 });
  const sidebar = page.locator('[data-slot="sidebar"]').first();
  const folderRow = sidebar
    .getByRole("button")
    .filter({ hasText: AUTOMATION_PROMPT })
    .first();
  await folderRow.hover();
  await sidebar.getByRole("button", { name: "Automation actions" }).click();
  const opened = page.getByRole("menuitem", { name: "Open automation" });
  await expect(opened).toBeVisible();
  await opened.click();
  await expect(page).toHaveURL(
    new RegExp(`/automations/${automationId}$`, "u"),
    { timeout: 20_000 }
  );
  await expect(
    page.getByRole("radio", { name: "Overview", exact: true })
  ).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".island:visible")).toHaveCount(1);
  await screenshot(context, "07-opened");

  // Delete the Automation: the row and its runs go, through the confirmation.
  await page.getByRole("button", { name: "Automations" }).first().click();
  await expect(page).toHaveURL(/\/automations$/u, { timeout: 20_000 });
  const deletingRow = page
    .getByRole("row")
    .filter({ hasText: AUTOMATION_PROMPT })
    .first();
  await deletingRow.getByRole("button", { name: "Automation actions" }).click();
  await page.getByRole("menuitem", { name: "Delete automation" }).click();
  const confirm = page.getByRole("button", { name: "Delete", exact: true });
  await expect(confirm).toBeVisible({ timeout: 20_000 });
  await confirm.click();
  await expect(page.getByText("No automations yet")).toBeVisible({
    timeout: 20_000,
  });
  await screenshot(context, "08-deleted");

  const afterDelete = await postRpc(state, "automation/get", { automationId });
  if (afterDelete.status === 200) {
    throw new DriveFailedError(
      `the API still answers for the deleted Automation ${automationId}`
    );
  }
  const runAfter = await postRpc(state, "session/getSession", {
    sessionId: run.id,
  });
  const runRowAfter = (runAfter.json as { json?: { session?: unknown } }).json
    ?.session;
  if (runRowAfter !== null && runRowAfter !== undefined) {
    throw new DriveFailedError(
      `the deleted Automation's run ${String(run.id)} is still readable`
    );
  }
  record("deleted: the Automation and its run answer as absent");
};

const FEATURES: Record<
  string,
  { scenario: string; drive: (context: DriveContext) => Promise<void> }
> = {
  "subagent-continuation": {
    scenario: "subagent-continuation",
    drive: driveSubagentContinuation,
  },
  "session-lifecycle": {
    scenario: "session-delete",
    drive: driveSessionLifecycle,
  },
  "side-session": {
    scenario: SIDE_SCENARIO,
    drive: driveSideSession,
  },
  automations: {
    scenario: AUTOMATIONS_SCENARIO,
    drive: driveAutomations,
  },
};

const main = async (): Promise<void> => {
  const feature = valueOf("feature") ?? "session-lifecycle";
  const entry = FEATURES[feature];
  if (entry === undefined) {
    throw new DriveFailedError(
      `unknown feature "${feature}"; known features: ${Object.keys(FEATURES).join(", ")}`
    );
  }

  const state = readState();
  if (state.scenario !== entry.scenario) {
    throw new DriveFailedError(
      `scene runs scenario "${state.scenario}"; run scene.ts stop, then scene.ts --scenario ${entry.scenario}`
    );
  }

  const startedAt = new Date().toISOString().replace(/[:.]/gu, "-");
  const dir = join(REPO_ROOT, ".e2e", "verify", "evidence", startedAt);
  evidenceDir = dir;
  mkdirSync(dir, { recursive: true });

  record(`[drive] feature=${feature} scenario=${state.scenario}`);
  record(`[drive] scene=${state.runDir}`);
  record(`[drive] evidence=${dir}`);

  const browser = await chromium.launch();
  try {
    const browserContext = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1280, height: 900 },
    });
    const page = await browserContext.newPage();
    const driveContext: DriveContext = {
      page,
      state,
      evidenceDir: dir,
    };

    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => {
      consoleErrors.push(String(error));
    });

    try {
      await entry.drive(driveContext);
    } catch (error) {
      await screenshot(driveContext, "99-failure").catch(
        (shotError: unknown) => {
          record(`the failure screenshot did not save: ${String(shotError)}`);
        }
      );
      throw new DriveFailedError(
        error instanceof Error ? error.message : String(error)
      );
    }

    writeFileSync(
      join(dir, "console.log"),
      consoleErrors.length === 0
        ? "no console errors\n"
        : `${consoleErrors.join("\n")}\n`
    );
    record(
      consoleErrors.length === 0
        ? "no console errors"
        : `WARN ${consoleErrors.length} console error(s); see console.log`
    );

    await browserContext.close();
  } finally {
    await browser.close();
  }

  record(`PASS ${feature}`);
  record(`[drive] evidence=${dir}`);
  flush();
};

try {
  await main();
} catch (error) {
  const message =
    error instanceof DriveFailedError ? error.message : String(error);
  record(`FAIL ${message}`);
  flush();
  console.error(`[drive] FAIL ${message}`);
  process.exit(1);
}
