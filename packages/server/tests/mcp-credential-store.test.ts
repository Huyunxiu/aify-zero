import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { SqliteMcpCredentialStore } from "../src/mcp/credentials";

let directory: string;
let db: Database;

describe(SqliteMcpCredentialStore, () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aify-mcp-credential-"));
    db = createDb({ url: `file:${path.join(directory, "test.db")}` });
    await migrateDb(db);
  });

  afterAll(async () => {
    closeDb(db);
    await rm(directory, { recursive: true, force: true });
  });

  test("increments the generation on every write", async () => {
    const store = new SqliteMcpCredentialStore(db);

    const first = await store.write("generation", "tokens", { value: "a" });
    const second = await store.write("generation", "tokens", { value: "b" });

    expect([first.generation, second.generation]).toStrictEqual([0, 1]);
    await expect(store.read("generation", "tokens")).resolves.toStrictEqual({
      value: { value: "b" },
      generation: 1,
    });
  });

  test("keeps a token that a late delete tries to remove with an old generation", async () => {
    const store = new SqliteMcpCredentialStore(db);

    const first = await store.write("stale", "tokens", { value: "old" });
    const second = await store.write("stale", "tokens", { value: "new" });

    await expect(
      store.delete("stale", "tokens", first.generation)
    ).resolves.toBeFalsy();
    const kept = await store.read("stale", "tokens");
    expect(kept?.value).toStrictEqual({ value: "new" });

    await expect(
      store.delete("stale", "tokens", second.generation)
    ).resolves.toBeTruthy();
    await expect(store.read("stale", "tokens")).resolves.toBeUndefined();
  });

  test("deletes every kind for one server, and only that server", async () => {
    const store = new SqliteMcpCredentialStore(db);

    await store.write("cleared", "tokens", { value: 1 });
    await store.write("cleared", "client", { client_id: "id" });
    await store.write("kept", "tokens", { value: 2 });

    await store.deleteAll("cleared");

    await expect(store.read("cleared", "tokens")).resolves.toBeUndefined();
    await expect(store.read("cleared", "client")).resolves.toBeUndefined();
    await expect(store.read("kept", "tokens")).resolves.toBeDefined();
  });
});
