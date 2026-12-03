/**
 * Assembly-level tests for the asset channel: the real app, the real database, and the
 * real filesystem.
 *
 * They cover the three things the channel promises: an upload lands in the owner's
 * `assets/` directory and records the file name, the byte route versions and headers a
 * response, and malformed requests are stopped before anything is written.
 */
import { existsSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const BOT_ID = "bot-a";
const SESSION_ID = "s1";

/** A real 1×1 transparent PNG: the shape a reader's upload actually has. */
const PNG_BYTES = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
    "base64"
  )
);

let authHeaders: { readonly authorization: string };

let server: TestServer;

const assetsDirOf = (botId: string): string =>
  path.join(server.dataDir, "bots", botId, "assets");

const avatarPathOf = async (botId: string): Promise<string | null> => {
  const bot = await server.runtime.botRepo.findById(botId);
  return bot?.avatarPath ?? null;
};

const upload = async (input: {
  owner: string;
  name?: string;
  file?: File | string;
}): Promise<Response> => {
  const form = new FormData();
  form.set("owner", input.owner);
  form.set("name", input.name ?? "avatar");
  if (input.file !== undefined) {
    form.set("file", input.file);
  }

  return await server.app.request("/api/asset", {
    method: "POST",
    body: form,
    headers: authHeaders,
  });
};

const assetUrl = (owner: string, name = "avatar"): string =>
  `/api/asset?owner=${encodeURIComponent(owner)}&name=${name}`;

describe("asset routes", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-asset-route-");
    ({ authHeaders } = server);
    await server.runtime.botRepo.insert({ id: BOT_ID, name: "Aify" });
  });

  afterAll(async () => {
    await server.close();
  });

  test("answers a missing image without a token", async () => {
    // Public, so the answer is 404 rather than 401: the file is not there.
    const response = await server.app.request(assetUrl(`bot:${BOT_ID}`));

    expect(response.status).toBe(404);
  });

  test("refuses a write without a token", async () => {
    const form = new FormData();

    form.set("owner", `bot:${BOT_ID}`);
    form.set("name", "avatar");

    const written = await server.app.request("/api/asset", {
      body: form,
      method: "POST",
    });
    expect(written.status).toBe(401);

    const remove = await server.app.request(assetUrl(`bot:${BOT_ID}`), {
      method: "DELETE",
    });
    expect(remove.status).toBe(401);
  });

  test("stores an uploaded image and records the file name", async () => {
    const response = await upload({
      owner: `bot:${BOT_ID}`,
      file: new File([PNG_BYTES], "avatar.png", { type: "image/png" }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      owner: `bot:${BOT_ID}`,
      name: "avatar",
      path: "avatar.png",
    });
    expect(
      existsSync(path.join(assetsDirOf(BOT_ID), "avatar.png"))
    ).toBeTruthy();
    await expect(avatarPathOf(BOT_ID)).resolves.toBe("avatar.png");
  });

  test("serves an existing image without a token", async () => {
    // This is the request an `<img src>` makes: no header is possible, so the
    // bytes must arrive without a credential.
    const redirect = await server.app.request(assetUrl(`bot:${BOT_ID}`));

    expect(redirect.status).toBe(302);

    const address = redirect.headers.get("location");

    expect(address).not.toBeNull();

    if (address === null) {
      throw new Error("the redirect named no address");
    }

    const response = await server.app.request(address);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");

    const bytes = new Uint8Array(await response.arrayBuffer());

    expect(bytes).toStrictEqual(PNG_BYTES);
  });

  test("redirects an unversioned address to the versioned one", async () => {
    const response = await server.app.request(assetUrl(`bot:${BOT_ID}`), {
      headers: authHeaders,
    });

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(
      /^\/api\/asset\?owner=bot%3Abot-a&name=avatar&v=\d+(%3A|:)\d+$/u
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  test("serves a versioned address with hard cache headers", async () => {
    const redirect = await server.app.request(assetUrl(`bot:${BOT_ID}`), {
      headers: authHeaders,
    });
    const response = await server.app.request(
      redirect.headers.get("location") ?? "",
      {
        headers: authHeaders,
      }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable"
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe(
      "sandbox; default-src 'none'"
    );
  });

  test("serves the bytes the upload wrote", async () => {
    const redirect = await server.app.request(assetUrl(`bot:${BOT_ID}`), {
      headers: authHeaders,
    });
    const response = await server.app.request(
      redirect.headers.get("location") ?? "",
      {
        headers: authHeaders,
      }
    );

    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes).toStrictEqual(PNG_BYTES);
  });

  test("answers HEAD with the length and no body", async () => {
    const redirect = await server.app.request(assetUrl(`bot:${BOT_ID}`), {
      headers: authHeaders,
    });
    const response = await server.app.request(
      redirect.headers.get("location") ?? "",
      {
        method: "HEAD",
        headers: authHeaders,
      }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(
      String(PNG_BYTES.byteLength)
    );
    await expect(response.text()).resolves.toBe("");
  });

  test("rejects bytes that are not one of the three images", async () => {
    const response = await upload({
      owner: `session:${SESSION_ID}`,
      file: new File(["not an image\n"], "avatar.png", { type: "image/png" }),
    });

    expect(response.status).toBe(415);
    await expect(response.json()).resolves.toStrictEqual({
      error: "unsupported media type",
    });
  });

  test("rejects an image over the limit", async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(PNG_BYTES);

    const response = await upload({
      owner: `bot:${BOT_ID}`,
      file: new File([big], "avatar.png", { type: "image/png" }),
    });

    expect(response.status).toBe(413);
  });

  test("rejects a name that is a path", async () => {
    const response = await upload({
      owner: `bot:${BOT_ID}`,
      name: "../escape",
      file: new File([PNG_BYTES], "avatar.png", { type: "image/png" }),
    });

    expect(response.status).toBe(400);
    expect(
      existsSync(path.join(server.dataDir, "bots", "escape.png"))
    ).toBeFalsy();
  });

  test("rejects a malformed owner and an unknown kind", async () => {
    const malformed = await server.app.request(assetUrl("bot:"), {
      headers: authHeaders,
    });
    expect(malformed.status).toBe(400);

    const unknownKind = await server.app.request(assetUrl("project:x"), {
      headers: authHeaders,
    });
    expect(unknownKind.status).toBe(400);
  });

  test("answers an unknown Bot on every method", async () => {
    const read = await server.app.request(assetUrl("bot:ghost"), {
      headers: authHeaders,
    });
    expect(read.status).toBe(404);
    await expect(read.json()).resolves.toStrictEqual({
      error: "owner not found",
    });

    const removed = await server.app.request(assetUrl("bot:ghost"), {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(removed.status).toBe(404);
  });

  test("serves a session's own asset through the same channel", async () => {
    const response = await upload({
      owner: `session:${SESSION_ID}`,
      file: new File([PNG_BYTES], "avatar.png", { type: "image/png" }),
    });

    expect(response.status).toBe(200);
    expect(
      existsSync(
        path.join(
          server.dataDir,
          "sessions",
          SESSION_ID,
          "assets",
          "avatar.png"
        )
      )
    ).toBeTruthy();
  });

  test("removes the file and clears the recorded name", async () => {
    const response = await server.app.request(assetUrl(`bot:${BOT_ID}`), {
      method: "DELETE",
      headers: authHeaders,
    });

    expect(response.status).toBe(204);
    expect(
      existsSync(path.join(assetsDirOf(BOT_ID), "avatar.png"))
    ).toBeFalsy();
    await expect(avatarPathOf(BOT_ID)).resolves.toBeNull();

    // Deleting is idempotent: a second request still succeeds, metadata still empty.
    const again = await server.app.request(assetUrl(`bot:${BOT_ID}`), {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(again.status).toBe(204);
  });

  test("answers a missing asset with 404", async () => {
    const response = await server.app.request(assetUrl(`bot:${BOT_ID}`), {
      headers: authHeaders,
    });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toStrictEqual({
      error: "asset not found",
    });
  });
});
