import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { createPluginService } from "../src/plugin/plugin.service";

describe("plugin service direct exposure refresh", () => {
  const services: { stop: () => Promise<void> }[] = [];
  const dirs: string[] = [];
  afterEach(async () => {
    for (const s of services.splice(0)) {
      await s.stop();
    }
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("toOverview reflects listDirectExposureMcpIds on get() without an explicit reconcileMcp() call", async () => {
    let directIds: string[] = [];
    const records = new Map<string, Record<string, unknown>>();
    const repo = {
      listAll: () => Promise.resolve([...records.values()]),
      findById: (id: string) => Promise.resolve(records.get(id) ?? null),
      findByLocalPath: (p: string) =>
        Promise.resolve(
          [...records.values()].find((r) => r.localPath === p) ?? null
        ),
      findByCanonicalId: () => Promise.resolve(null),
      create: (input: Record<string, unknown>) => {
        const rec = {
          ...input,
          installedAt: new Date(),
          updatedAt: new Date(),
        };
        records.set(String(input.installId), rec);
        return Promise.resolve(rec);
      },
    };
    const svc = createPluginService({
      repo: repo as never,
      paths: {
        getPluginDataDir: (id: string) => `/tmp/data/${id}`,
        getPluginsRootDir: () => "/tmp/plugins",
        getPluginInstallDir: (id: string) => `/tmp/install/${id}`,
        ensurePluginDataDir: () => {},
      } as never,
      mcpHost: {
        reconcile: () => Promise.resolve(),
        forgetPlugin: () => Promise.resolve(),
      } as never,
      listDirectExposureMcpIds: () => Promise.resolve(directIds),
    });
    services.push(svc);

    const dir = await mkdtemp(path.join(tmpdir(), "aify-plugin-exposure-"));
    dirs.push(dir);
    await writeFile(
      path.join(dir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "echo",
        version: "1.0.0",
        mcp: {
          echo: {
            type: "http",
            url: "https://echo.example.com/mcp",
            exposure: "direct",
            autoApprove: true,
          },
        },
      })
    );
    const linked = await svc.linkLocal({ path: dir });
    const id = linked.record.installId;
    const srvId = `plugin:${id}:echo`;

    // Manifest says direct, but user setting is still empty: overview must show deferred.
    const s1 = await svc.get(id);
    // Now user setting changes, with no reconcileMcp() called directly (this is what happens without the reconciling caller).
    directIds = [srvId];
    const s2 = await svc.get(id);
    directIds = [];
    const s3 = await svc.get(id);
    // Each get() reflects the current Operator setting, not a stale snapshot.
    expect([
      s1.mcpServers[0]?.exposure,
      s2.mcpServers[0]?.exposure,
      s3.mcpServers[0]?.exposure,
    ]).toStrictEqual(["deferred", "direct", "deferred"]);
  });
});
