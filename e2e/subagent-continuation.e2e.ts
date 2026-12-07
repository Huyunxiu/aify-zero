/**
 * A queued subagent continuation assembles from the parent's latest configuration.
 *
 * The parent's first turn delegates and ends while the child still runs. The
 * person then moves the session to another model and speaks again, which is what
 * writes the payload a continuation resolves. One sentence waits in the child's
 * Inbox as a queued row, because a running turn leaves a run-boundary row alone.
 * The child's first run ends, and the run that follows reads the row.
 *
 * The evidence is the request sequence, because the screen shows only the
 * parent's answers. A child request on the second model, carrying the same tool
 * list as the child's first run, is a continuation built from the parent's
 * latest configuration rather than from the assembly its first run held.
 */
import { expect, test } from "@playwright/test";
import { FORBIDDEN_SUBAGENT_TOOLS } from "@workspace/agent";

import { postRpc, startStack } from "./harness";
import type { Stack } from "./harness";

/** The Composer's accessible name is its own placeholder text (`composer/editor.tsx`). */
const COMPOSER_NAME = "What would you like to know?";

const FIRST_MESSAGE = "Start a subagent that reads the notes";

/** The parent's answer to the delegation: it ends the turn the child outlives. */
const FIRST_ANSWER = "Started AGENT-1. It will report when it is done.";

/** The parent's answer on the second model: it is what moves the session on. */
const SECOND_ANSWER = "Answered on the second model.";

/** The sentence that waits for the child's next run. */
const QUEUED_SENTENCE = "Now report the second line.";

/** The script's answer to a completion notice; one turn per settlement. */
const WAKE_ANSWER = "Noted.";

/** The marker of a completion notice (`subagentNotice.marker`); the UI reads en-US. */
const NOTICE_MARKER = "Subagent finished";

/** The sentence every child prompt carries and no parent prompt does. */
const SUBAGENT_PROMPT = "launched by a parent agent";

/** The model the scene starts on, and the one the continuation must move to. */
const FIRST_MODEL = "fake-fast";
const SECOND_MODEL = "fake-deep";

/** One user turn, in the shape the transport takes. */
const userTurn = (id: string, text: string) => ({
  id,
  type: "user",
  createdAt: Date.now(),
  status: "done",
  content: [
    {
      id: `${id}-step`,
      type: "user",
      createdAt: Date.now(),
      status: "done",
      content: [{ type: "text", text, createdAt: Date.now() }],
    },
  ],
});

/** One stored turn: the row, and the steps it holds. */
type StoredTurn = {
  readonly id: string;
  readonly type: string;
  readonly content: readonly StoredStep[];
};

/** One stored step. Only a model step carries the request facts. */
type StoredStep = {
  readonly type: string;
  readonly request?: {
    readonly model: string;
    readonly approvalPolicy: string;
  };
};

/** The tool names of one provider request body, in the order it declares them. */
const declaredToolNamesOf = (body: unknown): string[] => {
  const { tools } = body as { tools?: { function?: { name?: string } }[] };

  return (tools ?? []).map((entry) => entry.function?.name ?? "");
};

test("a queued continuation runs on the parent's latest model and the child's own tools", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "subagent-continuation" });
    const scene = stack;
    await page.goto(scene.loginUrl);

    const newSession = page.getByText("New Session", { exact: true });
    await expect(newSession).toBeVisible();
    await newSession.click();

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await expect(composer).toBeVisible();

    // 1. The scene offers both models, and the session starts on the first one.
    //    The picker is a combobox with no name of its own: the model it holds is
    //    its text, so the tile is found by the model it shows.
    const modelTile = (name: string) =>
      page.getByRole("combobox").filter({ hasText: name });

    await expect(modelTile(FIRST_MODEL)).toBeVisible();

    // 2. The parent delegates. Its turn ends while the child still works: the
    //    child waits 25 seconds, which is the window the next steps need.
    await composer.click();
    await page.keyboard.type(FIRST_MESSAGE);
    await page.getByRole("button", { name: "Send" }).click();

    await expect(page.getByText(FIRST_ANSWER)).toBeVisible();
    await expect(
      page.locator('[data-slot="assistant-message"][data-turn-status="done"]')
    ).toHaveCount(1);
    await expect(page.locator('[data-slot="surfaced-subagent"]')).toBeVisible();

    const listed = await postRpc(scene, "session/listSessions", {
      direction: "desc",
    });
    const parentId = (listed.json as { json?: { sessions?: { id: string }[] } })
      .json?.sessions?.[0]?.id;
    if (parentId === undefined) {
      throw new Error(
        `the API list has no session: ${JSON.stringify(listed.json)}`
      );
    }

    const transcript = await postRpc(scene, "session/listSessionTranscript", {
      sessionId: parentId,
      limit: 20,
    });
    const statuses = (
      transcript.json as {
        json?: { subagentStatuses?: Record<string, string> };
      }
    ).json?.subagentStatuses;
    const [childId] = Object.keys(statuses ?? {});
    if (childId === undefined || statuses?.[childId] !== "running") {
      throw new Error(
        `the subagent is not running while the parent's run is done: ${JSON.stringify(statuses)}`
      );
    }

    // 3. Queue one sentence for the child while it runs, BEFORE the session
    //    moves model. A row that started a run at once would report the old
    //    model and fail below. The row keeps the old model on purpose, so the
    //    model the next run reports can only come from the session.
    const queued = await postRpc(scene, "session/enqueueInboxItem", {
      sessionId: childId,
      dedupeKey: "e2e-continuation",
      mode: "followup",
      turn: userTurn("e2e-continuation", QUEUED_SENTENCE),
      model: { providerId: "fake", modelId: FIRST_MODEL },
    });
    expect(queued.status).toBe(200);
    expect(
      (queued.json as { json?: { item?: { deliverAt?: string } } }).json?.item
        ?.deliverAt
    ).toBe("run-boundary");

    // 4. Tighten the session's posture, then move it to the second model. The
    //    payload of that turn is the one a continuation resolves.
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("menuitemradio", { name: /^Read-only/u }).click();
    await expect(
      page.getByRole("button", { name: "Read-only", exact: true })
    ).toBeVisible();

    await modelTile(FIRST_MODEL).click();
    await page.getByRole("option", { name: SECOND_MODEL }).click();
    await expect(modelTile(SECOND_MODEL)).toBeVisible();

    await composer.click();
    await page.keyboard.type("One more question while the subagent works");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText(SECOND_ANSWER)).toBeVisible();

    // The posture must be on the row, not only in the reducer: a save that
    // failed leaves the button reading Read-only and the next run on edit.
    const parentRow = await postRpc(scene, "session/getSession", {
      sessionId: parentId,
    });
    expect(
      (parentRow.json as { json?: { session?: { approvalPolicy?: string } } })
        .json?.session?.approvalPolicy
    ).toBe("readonly");

    // 5. The child settles, then reads the queued sentence in a run of its own.
    //    The screen shows the parent's notices, not the child's answers, so the
    //    request sequence is the proof at this layer.
    const childRequests = () =>
      scene.fake.requests.filter((request) =>
        JSON.stringify(request.body).includes(SUBAGENT_PROMPT)
      );

    await expect
      .poll(() => childRequests().length, { timeout: 45_000 })
      .toBe(2);

    // The first run used the model the session held, the continuation the next.
    expect(childRequests().map((request) => request.model)).toStrictEqual([
      FIRST_MODEL,
      SECOND_MODEL,
    ]);
    // The second run read the queued row, not some other turn.
    expect(JSON.stringify(childRequests()[1]?.body)).toContain(QUEUED_SENTENCE);

    // The continuation carries a real tool set, and it is the child's own: the
    // same list as its first run, without the tools only a parent may call.
    const [firstChild, secondChild] = childRequests();
    const continuationTools = declaredToolNamesOf(secondChild?.body);
    expect(continuationTools.length).toBeGreaterThan(0);
    expect(continuationTools).toContain("read-file");
    expect(continuationTools).toStrictEqual(
      declaredToolNamesOf(firstChild?.body)
    );
    expect(
      continuationTools.filter((name) => FORBIDDEN_SUBAGENT_TOOLS.has(name))
    ).toStrictEqual([]);

    // The child's own record says which row it read and what each run
    // assembled. The row is the one this pass wrote, by id; the posture is the
    // one it froze at creation, not the readonly the session moved to.
    const turns = await postRpc(scene, "session/listSessionTurns", {
      sessionId: childId,
    });
    const storedTurns =
      (turns.json as { json?: readonly StoredTurn[] }).json ?? [];
    expect(
      storedTurns.filter((turn) => turn.type === "user").map((turn) => turn.id)
    ).toContain("e2e-continuation");
    const childRequestsSeen = storedTurns
      .flatMap((turn) => turn.content)
      .filter(
        (step) => step.type === "assistant" && step.request !== undefined
      );
    expect(childRequestsSeen.map((step) => step.request?.model)).toStrictEqual([
      FIRST_MODEL,
      SECOND_MODEL,
    ]);
    expect(
      childRequestsSeen.map((step) => step.request?.approvalPolicy)
    ).toStrictEqual(["edit", "edit"]);

    // The child settles twice, so the parent reads two notices and answers each.
    const notices = page.getByRole("note", { name: NOTICE_MARKER });
    await expect(notices).toHaveCount(2, { timeout: 30_000 });
    // A settled turn, not text that happened to arrive: the block renders while
    // the turn still streams.
    await expect(
      page
        .locator('[data-slot="assistant-message"][data-turn-status="done"]')
        .filter({ hasText: WAKE_ANSWER })
    ).toHaveCount(2);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
