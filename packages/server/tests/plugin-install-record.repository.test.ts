import { afterEach, describe, expect, test } from "vitest";

import { createInstallRecordRepository } from "../src/plugin/install-record.repository";
import { openTestStore } from "./helpers";
import type { TestStore } from "./helpers";

const stores: TestStore[] = [];

async function openRepo() {
  const testStore = await openTestStore("aify-plugin-repo-");
  stores.push(testStore);
  return createInstallRecordRepository(testStore.db);
}

describe("InstallRecordRepository", () => {
  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
  });

  test("creates, queries by id/canonicalId/localPath, updates status, and deletes Install Records", async () => {
    const repo = await openRepo();
    const created = await repo.create({
      canonicalId: "local/demo-plugin",
      kind: "plugin",
      format: "aify-native",
      source: { kind: "local", locator: "/tmp/demo-plugin" },
      pin: { version: "1.0.0" },
      activeRevision: "local",
      previousRevision: null,
      installMode: "local-link",
      localPath: "/tmp/demo-plugin",
      runtimeName: null,
      enabled: true,
      defaultForAllBots: true,
      disabledComponents: [],
      installedBy: "operator",
      dependents: [],
      status: "active",
      errorSummary: null,
    });

    const [byId, byCanonical, byLocalPath] = await Promise.all([
      repo.findById(created.installId),
      repo.findByCanonicalId("local/demo-plugin"),
      repo.findByLocalPath("/tmp/demo-plugin"),
    ]);
    expect([
      byId?.installId,
      byCanonical?.installId,
      byLocalPath?.installId,
    ]).toStrictEqual([created.installId, created.installId, created.installId]);

    const broken = await repo.update(created.installId, {
      status: "broken",
      errorSummary: "Unexpected end of JSON input",
    });
    expect(broken).toMatchObject({
      status: "broken",
      errorSummary: "Unexpected end of JSON input",
      localPath: "/tmp/demo-plugin",
    });

    const recovered = await repo.update(created.installId, {
      status: "active",
      errorSummary: null,
      pin: { version: "1.0.1" },
    });
    expect(recovered).toMatchObject({
      status: "active",
      errorSummary: null,
      pin: { version: "1.0.1" },
    });

    const all = await repo.listAll();
    expect(all).toHaveLength(1);

    const removed = await repo.delete(created.installId);
    const afterDelete = await repo.findById(created.installId);
    expect({ removed, afterDelete }).toStrictEqual({
      removed: true,
      afterDelete: null,
    });
  });

  test("enforces unique canonicalId across records", async () => {
    const repo = await openRepo();
    const base = {
      canonicalId: "local/unique-plugin",
      kind: "plugin" as const,
      format: "aify-native" as const,
      source: { kind: "local" as const, locator: "/tmp/unique" },
      pin: { version: "1.0.0" },
      activeRevision: "local",
      previousRevision: null,
      installMode: "local-link" as const,
      localPath: "/tmp/unique",
      runtimeName: null,
      enabled: true,
      defaultForAllBots: true,
      disabledComponents: [],
      installedBy: "operator" as const,
      dependents: [],
      status: "active" as const,
      errorSummary: null,
    };

    await repo.create(base);
    await expect(repo.create(base)).rejects.toThrow(/UNIQUE/i);
  });
});
