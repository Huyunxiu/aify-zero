import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

describe("Built-in Plugin config RPC", () => {
  const servers: TestServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads and writes the config of a Built-in Plugin by builtin install id", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "aify-builtin-config-"));
    tempDirs.push(dataDir);
    const server = await createTestServer("aify-builtin-config-", {
      builtInPlugins: (registry) => {
        registry.register({
          canonicalId: "@aify/config-fixture",
          dataDir,
          manifest: {
            manifestVersion: 1,
            name: "config-fixture",
            version: "1.0.0",
            config: {
              greeting: { type: "string", default: "hello" },
            },
            ui: {
              panelTabs: [
                {
                  id: "plain",
                  title: "Plain View",
                  entry: "ui://aify-config-fixture/plain",
                },
              ],
            },
          },
        });
      },
    });
    servers.push(server);

    const view = await server.client.plugin.getConfig({
      installId: "builtin:@aify/config-fixture",
      scope: "operator",
    });
    expect(view.canonicalId).toBe("@aify/config-fixture");
    expect(view.fields).toHaveLength(1);
    expect(view.fields[0]).toMatchObject({
      key: "greeting",
      effectiveValue: "hello",
      valueOrigin: "default",
    });

    await server.client.plugin.setConfig({
      installId: "builtin:@aify/config-fixture",
      scope: "operator",
      key: "greeting",
      value: "hi",
    });
    const saved = await server.client.plugin.getConfig({
      installId: "builtin:@aify/config-fixture",
      scope: "operator",
    });
    expect(saved.fields[0]).toMatchObject({
      key: "greeting",
      effectiveValue: "hi",
      valueOrigin: "operator",
    });
  });

  test("returns the empty config view for the @aify/artifacts Built-in Plugin", async () => {
    const server = await createTestServer("aify-artifacts-config-");
    servers.push(server);

    const view = await server.client.plugin.getConfig({
      installId: "builtin:@aify/artifacts",
      scope: "operator",
    });
    expect(view.canonicalId).toBe("@aify/artifacts");
    expect(view.fields).toStrictEqual([]);
  });

  test("rejects an unknown Built-in Plugin install id", async () => {
    const server = await createTestServer("aify-missing-builtin-config-");
    servers.push(server);

    await expect(
      server.client.plugin.getConfig({
        installId: "builtin:@aify/missing",
        scope: "operator",
      })
    ).rejects.toMatchObject({ code: "PLUGIN_NOT_FOUND" });
  });
});
