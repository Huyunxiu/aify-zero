/**
 * Assembly-level tests for the attachment byte channel: the real app and the real
 * filesystem.
 *
 * The channel promises three things: one address per immutable object, the media type
 * from the bytes, and a cache header that never has to be invalidated. It also promises
 * that an address cannot leave the owner's directory.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const SESSION_ID = "s1";

/** A real 1×1 PNG, so the media type comes from the bytes and not from a name. */
const PNG_BYTES = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
    "base64"
  )
);

const digestOf = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const sha = digestOf(PNG_BYTES);

const attachmentUrl = (input: { owner?: string; sha256?: string }): string =>
  `/api/attachment?owner=${encodeURIComponent(input.owner ?? `session:${SESSION_ID}`)}&sha256=${input.sha256 ?? sha}`;

let authHeaders: { readonly authorization: string };

let server: TestServer;

describe("attachment route", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-attachment-route-");
    ({ authHeaders } = server);

    const objectPath = path.join(
      server.dataDir,
      "sessions",
      SESSION_ID,
      "attachments",
      sha
    );
    mkdirSync(path.dirname(objectPath), { recursive: true });
    writeFileSync(objectPath, PNG_BYTES);
  });

  afterAll(async () => {
    await server.close();
  });

  test("serves bytes without a token", async () => {
    // The address is an `<img src>`: a browser cannot attach a header to it.
    const response = await server.app.request(attachmentUrl({}));

    expect(response.status).toBe(200);
  });

  test("serves the stored bytes with an immutable cache and the sniffed type", async () => {
    const response = await server.app.request(attachmentUrl({}), {
      headers: authHeaders,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toContain("immutable");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await expect(response.arrayBuffer()).resolves.toStrictEqual(
      PNG_BYTES.buffer
    );
  });

  test("answers HEAD with the length and no body", async () => {
    const response = await server.app.request(attachmentUrl({}), {
      method: "HEAD",
      headers: authHeaders,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(
      String(PNG_BYTES.byteLength)
    );
    await expect(response.arrayBuffer()).resolves.toHaveProperty(
      "byteLength",
      0
    );
  });

  test("reports an unknown digest as not found", async () => {
    const response = await server.app.request(
      attachmentUrl({ sha256: "a".repeat(64) }),
      { headers: authHeaders }
    );

    expect(response.status).toBe(404);
  });

  test("refuses an address that is not a digest, before it reaches the filesystem", async () => {
    const escaped = await server.app.request(
      attachmentUrl({ sha256: "../escape" }),
      {
        headers: authHeaders,
      }
    );
    const notASession = await server.app.request(
      attachmentUrl({ owner: "bot:b1" }),
      {
        headers: authHeaders,
      }
    );

    expect(escaped.status).toBe(400);
    expect(notASession.status).toBe(400);
  });
});
