/**
 * A dropped socket resumes the stream with the `since` cursor.
 *
 * The runner keeps one stream per session and never closes it, so a reconnect only
 * happens when the socket dies. The DevTools offline switch and
 * `Network.emulateNetworkConditions` apply to new requests and leave an open response
 * alone; the case therefore puts a small TCP proxy between the browser and the web
 * server and kills every socket at the moment it chooses. That is what a lost network
 * does, and the server keeps the run.
 *
 * The assertions are on what a reader sees and on what the browser sent: a second
 * `streamSessionEvents` request whose body carries `since`, the answer arriving in one
 * piece, and no paragraph printed twice.
 */
import { connect, createServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";

import { expect, test } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

/** The composer is reachable by its own placeholder (`prompt-input-tiptap.tsx`). */
const COMPOSER_NAME = "What would you like to know?";

const PROMPT = "Read the room at night";

/** The first sentence of the scene: it must be on the page before the socket dies. */
const FIRST_SENTENCE = "The library at night keeps one reading room open.";

/** The last sentence: it can only arrive on the new stream. */
const LAST_SENTENCE =
  "At midnight the lights dim for a minute, then come back.";

const STREAM_PATH = "/api/rpc/session/streamSessionEvents";

/** A cursor is an epoch and a sequence, joined by a colon. */
const CURSOR = /^[^:]+:\d+$/u;

type Proxy = {
  /** The origin the browser uses. */
  readonly url: string;
  /** Destroy every open socket, in both directions. */
  drop(): void;
  close(): Promise<void>;
};

/** A TCP hop in front of the web server, with one lever: kill the sockets. */
async function startProxy(targetPort: number): Promise<Proxy> {
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(targetPort, "127.0.0.1");
    sockets.add(client);
    sockets.add(upstream);

    const close = () => {
      sockets.delete(client);
      sockets.delete(upstream);
      client.destroy();
      upstream.destroy();
    };

    client.on("error", close);
    upstream.on("error", close);
    client.on("close", close);
    upstream.on("close", close);

    client.pipe(upstream);
    upstream.pipe(client);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    drop: () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
    },
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

/** One `streamSessionEvents` request: which session, and the cursor it carried. */
type StreamRequest = {
  readonly sessionId: string;
  readonly since: string | undefined;
};

test("A dropped stream reconnects with the since cursor", async ({ page }) => {
  let stack: Stack | undefined;
  let proxy: Proxy | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "session-reconnect" });

    const web = new URL(stack.loginUrl);
    proxy = await startProxy(Number(web.port));

    const streams: StreamRequest[] = [];

    page.on("request", (request) => {
      if (!request.url().includes(STREAM_PATH)) {
        return;
      }

      const body = request.postData();
      const input = body
        ? (
            JSON.parse(body) as {
              json?: { sessionId?: string; since?: string };
            }
          ).json
        : undefined;

      streams.push({
        sessionId: input?.sessionId ?? "",
        since: input?.since,
      });
    });

    await page.goto(`${proxy.url}${web.pathname}${web.search}`);
    await page
      .getByRole("button", { name: "New Session", exact: true })
      .click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    const sessionId = /\/sessions\/([^/?]+)/u.exec(page.url())?.[1] ?? "";
    const mine = (): StreamRequest[] =>
      streams.filter((stream) => stream.sessionId === sessionId);

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type(PROMPT);
    await page.getByRole("button", { name: "Send" }).click();

    // The cursor exists only after one event arrives, so the text comes first.
    await expect(page.getByText(FIRST_SENTENCE)).toBeVisible();
    await expect.poll(() => mine().length).toBe(1);
    expect(mine()[0]?.since).toBeUndefined();

    proxy.drop();

    // The client waits a second, then opens the stream again at the cursor it reached.
    await expect.poll(() => mine().length, { timeout: 20_000 }).toBe(2);
    const resumed = mine()[1]?.since;
    expect(resumed).toMatch(CURSOR);

    await expect(page.getByText(LAST_SENTENCE)).toBeVisible();
    await expect(
      page.locator('[data-slot="assistant-message"][data-turn-status="done"]')
    ).toBeVisible();

    // A stream that ignored the cursor would draw the answer from the start again.
    const transcript = (await page.locator("body").textContent()) ?? "";
    expect(transcript.split(FIRST_SENTENCE).length - 1).toBe(1);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await proxy?.close();
    await stack?.stop({ keep: failed });
  }
});
