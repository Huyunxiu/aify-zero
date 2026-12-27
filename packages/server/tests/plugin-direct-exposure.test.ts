import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { pluginMcpServerId } from "../src/plugin/mcp-server-id";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

describe("Plugin MCP direct exposure override and managed statuses", () => {
  let tempDir = "";
  let server: TestServer | undefined;

  beforeEach(async () => {
    tempDir = await realpath(
      await mkdtemp(path.join(tmpdir(), "aify-direct-exposure-"))
    );
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    await rm(tempDir, { recursive: true, force: true });
  });

  test("promotes a managed MCP server to direct exposure via UserSettings, surfaces it in mcp.statuses, and cleans up on uninstall", async () => {
    const pluginDir = path.join(tempDir, "echo-plugin");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "echo-suite",
        version: "1.0.0",
        mcp: {
          echo: {
            type: "http",
            url: "http://127.0.0.1:1/mcp",
            exposure: "direct",
            autoApprove: true,
          },
        },
      })
    );

    server = await createTestServer("aify-direct-exposure-srv-");

    // An unrelated host id must survive uninstall pruning.
    await server.client.setting.update({
      directExposureMcpIds: ["host:keep-me"],
    });
    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const serverId = pluginMcpServerId(linked.record.installId, "echo");

    // Defaults to deferred even when the manifest recommends direct exposure, and surfaces in mcp.statuses.
    const statusesBefore = await server.client.mcp.statuses();
    expect({
      mcpServers: linked.mcpServers,
      listedInStatuses: statusesBefore.some((row) => row.id === serverId),
    }).toMatchObject({
      mcpServers: [
        {
          serverKey: "echo",
          exposure: "deferred",
          recommendedExposure: "direct",
        },
      ],
      listedInStatuses: true,
    });

    // Operator promotes the managed MCP server to direct exposure and stays
    // with the unrelated host id.
    const updatedSettings = await server.client.setting.update({
      directExposureMcpIds: ["host:keep-me", serverId],
    });
    const afterPromote = await server.client.plugin.get({
      installId: linked.record.installId,
    });
    const resolved =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "sess-direct-exposure",
        botId: DEFAULT_BOT_ID,
        botPlugins: { mode: "all", installIds: [], disabledInstallIds: [] },
        sessionKind: "main",
      });
    const echoServer = resolved.mcpServers.find((s) => s.id === serverId);
    expect({
      directExposureMcpIds: updatedSettings.directExposureMcpIds,
      overviewExposure: afterPromote.mcpServers[0]?.exposure,
      sessionExposure: echoServer?.exposure,
      sessionAutoApprove: echoServer?.autoApprove,
    }).toStrictEqual({
      directExposureMcpIds: ["host:keep-me", serverId],
      overviewExposure: "direct",
      sessionExposure: "direct",
      sessionAutoApprove: false,
    });

    // Demoting back to deferred restores deferred exposure, and mcp.revoke resolves managed servers.
    await server.client.setting.update({
      directExposureMcpIds: ["host:keep-me"],
    });
    const afterDemote = await server.client.plugin.get({
      installId: linked.record.installId,
    });
    const revokeResult = await server.client.mcp.revoke({ id: serverId });
    expect({
      demotedExposure: afterDemote.mcpServers[0]?.exposure,
      revokedOk: revokeResult.ok,
    }).toStrictEqual({
      demotedExposure: "deferred",
      revokedOk: true,
    });

    // mcp.authorize resolves the managed server id as well.
    const authorizeResult = await server.client.mcp.authorize({
      id: serverId,
    });
    expect(authorizeResult).toHaveProperty("status");

    // Re-promote before uninstall to prove uninstall prunes stale directExposureMcpIds entries
    // while keeping unrelated ids.
    await server.client.setting.update({
      directExposureMcpIds: ["host:keep-me", serverId],
    });
    await server.client.plugin.uninstall({
      installId: linked.record.installId,
    });
    const settingsAfterUninstall = await server.client.setting.get();
    expect(settingsAfterUninstall.directExposureMcpIds).toStrictEqual([
      "host:keep-me",
    ]);
  });
});
