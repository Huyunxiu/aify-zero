import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  ArtifactSummary,
  PresentArtifactInput,
  PresentArtifactOutput,
  SubagentArtifactSummary,
  TurnArtifactSummary,
} from "@workspace/agent-client";
import { createFakeSandbox } from "@workspace/sandbox";
import type { Tool } from "ai";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";

import type { AgentContext } from "../../src/agent-context";
import { classifyTool } from "../../src/approval-classes";
import { policyAnswer } from "../../src/approval-policy";
import type {
  AdoptArtifactRecordInput,
  ArtifactStorePort,
  PresentArtifactRecordInput,
  PresentedArtifactResult,
} from "../../src/artifacts";
import type { Subagents } from "../../src/extensions/capabilities";
import {
  PRESENT_ARTIFACT_DESCRIPTION,
  PRESENT_ARTIFACT_INPUT_SCHEMA,
  createPresentArtifactTool,
} from "../../src/tools/present-artifact";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class InMemoryArtifactStore implements ArtifactStorePort {
  readonly artifacts = new Map<string, ArtifactSummary>();
  readonly byToolCall = new Map<string, PresentedArtifactResult>();
  readonly recordedInputs: PresentArtifactRecordInput[] = [];

  present(input: PresentArtifactRecordInput): Promise<PresentedArtifactResult> {
    this.recordedInputs.push(input);
    if (input.toolCallId) {
      const existing = this.byToolCall.get(
        `${input.sessionId}:${input.toolCallId}`
      );
      if (existing) {
        return Promise.resolve(existing);
      }
    }

    const storeKey = `${input.sessionId}:${input.key}`;
    const prev = this.artifacts.get(storeKey);
    const revisionNumber = prev ? prev.latestRevision + 1 : 1;
    const artifactId = prev?.id ?? `art-${this.artifacts.size + 1}`;
    const now = Date.now();
    const revision = {
      id: `rev-${artifactId}-${revisionNumber}`,
      artifactId,
      sessionId: input.sessionId,
      revisionNumber,
      turnId: input.turnId,
      stepId: input.stepId,
      toolCallId: input.toolCallId,
      description: input.description,
      entryPath: input.entryPath,
      sourcePath: input.sourcePath,
      totalBytes: input.totalBytes,
      fileCount: input.fileCount,
      files: input.files,
      createdAt: now,
    };
    const artifact: ArtifactSummary = {
      id: artifactId,
      sessionId: input.sessionId,
      botId: input.botId,
      key: input.key,
      title: input.title,
      kind: input.kind,
      latestRevision: revisionNumber,
      archivedAt: null,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      currentRevision: revision,
    };
    const turnSummary: TurnArtifactSummary = {
      artifactId,
      key: input.key,
      revisionNumber,
      title: input.title,
      kind: input.kind,
    };
    this.artifacts.set(storeKey, artifact);
    const result = { artifact, turnSummary, created: prev === undefined };
    if (input.toolCallId) {
      this.byToolCall.set(`${input.sessionId}:${input.toolCallId}`, result);
    }
    return Promise.resolve(result);
  }

  async adoptFromSubagent(
    input: AdoptArtifactRecordInput
  ): Promise<PresentedArtifactResult> {
    const source = this.artifacts.get(
      `${input.subagentSessionId}:${input.sourceKey}`
    );
    if (!source) {
      throw new Error(`Subagent artifact not found: ${input.sourceKey}`);
    }
    return await this.present({
      sessionId: input.targetSessionId,
      botId: input.targetBotId,
      key: input.targetKey,
      title: input.targetTitle ?? source.title,
      kind: source.kind,
      files: source.currentRevision.files,
      entryPath: source.currentRevision.entryPath,
      sourcePath: source.currentRevision.sourcePath,
      totalBytes: source.currentRevision.totalBytes,
      fileCount: source.currentRevision.fileCount,
      blobOwnerSessionId: source.sessionId,
      description: input.description,
      turnId: input.turnId,
      stepId: input.stepId,
      toolCallId: input.toolCallId,
    });
  }

  getLatestByKey(
    sessionId: string,
    key: string
  ): Promise<ArtifactSummary | null> {
    return Promise.resolve(this.artifacts.get(`${sessionId}:${key}`) ?? null);
  }

  listSessionArtifacts(sessionId: string): Promise<readonly ArtifactSummary[]> {
    return Promise.resolve(
      [...this.artifacts.values()].filter(
        (item) => item.sessionId === sessionId
      )
    );
  }

  async listSubagentArtifacts(
    sessionId: string
  ): Promise<readonly SubagentArtifactSummary[]> {
    const items = await this.listSessionArtifacts(sessionId);
    return items.map((item) => ({
      artifactId: item.id,
      key: item.key,
      revisionNumber: item.latestRevision,
      title: item.title,
      kind: item.kind,
      fileCount: item.currentRevision.fileCount,
      totalBytes: item.currentRevision.totalBytes,
      sourcePath: item.currentRevision.sourcePath,
    }));
  }
}

async function runPresentTool(
  tool: Tool<PresentArtifactInput, PresentArtifactOutput, AgentContext>,
  input: PresentArtifactInput,
  toolCallId: string
): Promise<PresentArtifactOutput> {
  return (await tool.execute!(input, {
    toolCallId,
    messages: [],
  } as never)) as PresentArtifactOutput;
}

describe("present-artifact tool", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("creates v1, increments v2 on same key, and separates different keys", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    writeFileSync(join(workspace, "nav.png"), "png-v1");
    writeFileSync(join(workspace, "header.png"), "png-header");

    const store = new InMemoryArtifactStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const tool = createPresentArtifactTool({
      sessionId: "sess-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      artifacts: store,
      isSubagent: false,
    });

    const v1 = await runPresentTool(
      tool,
      { key: "nav-preview", title: "Nav Preview", paths: ["nav.png"] },
      "tc-1"
    );
    writeFileSync(join(workspace, "nav.png"), "png-v2");
    const v2 = await runPresentTool(
      tool,
      {
        key: "nav-preview",
        title: "Nav Preview",
        paths: ["nav.png"],
        description: "adjusted padding",
      },
      "tc-2"
    );
    const other = await runPresentTool(
      tool,
      { key: "header-preview", title: "Header", paths: ["header.png"] },
      "tc-3"
    );

    expect(v1.metadata?.artifact?.revisionNumber).toBe(1);
    expect(v2.metadata?.artifact?.revisionNumber).toBe(2);
    expect(other.metadata?.artifact?.revisionNumber).toBe(1);
    expect(other.metadata?.artifact?.artifactId).not.toBe(
      v1.metadata?.artifact?.artifactId
    );
  });

  test("is idempotent on retried toolCallId", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    writeFileSync(join(workspace, "report.md"), "# Report");

    const store = new InMemoryArtifactStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const tool = createPresentArtifactTool({
      sessionId: "sess-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      artifacts: store,
      isSubagent: false,
    });

    const first = await runPresentTool(
      tool,
      { key: "report", title: "Report", paths: ["report.md"] },
      "tc-same"
    );
    const second = await runPresentTool(
      tool,
      { key: "report", title: "Report", paths: ["report.md"] },
      "tc-same"
    );

    expect(first.metadata?.artifact?.revisionNumber).toBe(1);
    expect(second.metadata?.artifact?.revisionNumber).toBe(1);
    await expect(store.listSessionArtifacts("sess-1")).resolves.toHaveLength(1);
  });

  test("adopts subagent artifact in main session and forbids adoptFrom in subagent", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    writeFileSync(join(workspace, "chart.html"), "<html></html>");

    const store = new InMemoryArtifactStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const childTool = createPresentArtifactTool({
      sessionId: "sub-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      artifacts: store,
      isSubagent: true,
    });

    await runPresentTool(
      childTool,
      { key: "chart", title: "Chart", paths: ["chart.html"] },
      "tc-child"
    );

    const subagents: Pick<Subagents, "list"> = {
      list: () =>
        Promise.resolve({
          running: 0,
          limit: 8,
          subagents: [
            {
              name: "AGENT-1",
              sessionId: "sub-1",
              kind: "subagent",
              subagentType: "general",
              status: "done",
            },
          ],
        }),
    };

    const parentTool = createPresentArtifactTool({
      sessionId: "main-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      artifacts: store,
      subagents,
      isSubagent: false,
    });

    const adopted = await runPresentTool(
      parentTool,
      {
        key: "sales-chart",
        title: "Sales Chart",
        adoptFrom: { subagentName: "AGENT-1", key: "chart" },
      },
      "tc-parent"
    );

    expect(adopted.code).toBe("ok");
    expect(adopted.metadata?.artifact?.key).toBe("sales-chart");

    const denied = await runPresentTool(
      childTool,
      {
        key: "nested",
        title: "Nested",
        adoptFrom: { subagentName: "AGENT-1", key: "chart" },
      },
      "tc-child-2"
    );
    expect(denied.code).toBe("error");
  });

  test("classifies present-artifact as read so readonly policy allows it", () => {
    const toolClass = classifyTool("present-artifact");
    expect(toolClass).toBe("read");
    expect(policyAnswer("readonly", toolClass)).toBeUndefined();
  });

  test("keeps serialized present-artifact tool definition under 3 KB", () => {
    const serialized = JSON.stringify({
      description: PRESENT_ARTIFACT_DESCRIPTION,
      inputSchema: z.toJSONSchema(PRESENT_ARTIFACT_INPUT_SCHEMA),
    });
    expect(Buffer.byteLength(serialized, "utf-8")).toBeLessThan(3072);
  });

  test("validates incremental and adoptFrom option combinations", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    writeFileSync(join(workspace, "a.html"), "<h1>a</h1>");
    const store = new InMemoryArtifactStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const tool = createPresentArtifactTool({
      sessionId: "sess-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      artifacts: store,
      isSubagent: false,
    });

    const missingInputs = await runPresentTool(
      tool,
      { key: "k", title: "K" },
      "tc-empty"
    );

    const removeWithoutCarry = await runPresentTool(
      tool,
      { key: "k", title: "K", removePaths: ["old.css"] },
      "tc-no-carry"
    );

    const adoptWithCarry = await runPresentTool(
      tool,
      {
        key: "k",
        title: "K",
        carryFromPrevious: true,
        adoptFrom: { subagentName: "A", key: "k" },
      },
      "tc-adopt-carry"
    );

    const deleteOnly = await runPresentTool(
      tool,
      {
        key: "k",
        title: "K",
        carryFromPrevious: true,
        removePaths: ["old.css"],
        baseRevision: 1,
      },
      "tc-delete-only"
    );
    const pureCarry = await runPresentTool(
      tool,
      {
        key: "k",
        title: "K",
        carryFromPrevious: true,
        baseRevision: 1,
      },
      "tc-carry-only"
    );

    expect({
      missingCode: missingInputs.code,
      removeNoCarryCode: removeWithoutCarry.code,
      removeNoCarryHasHint:
        removeWithoutCarry.output.includes("carryFromPrevious"),
      adoptWithCarryCode: adoptWithCarry.code,
      deleteOnlyCode: deleteOnly.code,
      pureCarryCode: pureCarry.code,
    }).toStrictEqual({
      missingCode: "error",
      removeNoCarryCode: "error",
      removeNoCarryHasHint: true,
      adoptWithCarryCode: "error",
      deleteOnlyCode: "ok",
      pureCarryCode: "ok",
    });
    expect(store.recordedInputs.at(-1)).toMatchObject({
      carryFromPrevious: true,
      baseRevision: 1,
      files: [],
    });
  });

  test("aligns nested file paths against previous directory sourcePath when carryFromPrevious is true", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    mkdirSync(join(workspace, "site", "styles"), { recursive: true });
    writeFileSync(join(workspace, "site", "index.html"), "<h1>Hi</h1>");
    writeFileSync(join(workspace, "site", "styles", "main.css"), "body{}");

    const store = new InMemoryArtifactStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const tool = createPresentArtifactTool({
      sessionId: "sess-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      artifacts: store,
      isSubagent: false,
    });

    await runPresentTool(
      tool,
      { key: "site", title: "Site", paths: ["site"] },
      "tc-v1"
    );
    writeFileSync(
      join(workspace, "site", "styles", "main.css"),
      "body{color:red}"
    );
    const v2 = await runPresentTool(
      tool,
      {
        key: "site",
        title: "Site",
        paths: ["site/styles/main.css"],
        carryFromPrevious: true,
        baseRevision: 1,
      },
      "tc-v2"
    );

    expect({
      code: v2.code,
      relativePath: store.recordedInputs.at(-1)?.files[0]?.relativePath,
      entryPath: store.recordedInputs.at(-1)?.entryPath,
    }).toStrictEqual({
      code: "ok",
      relativePath: "styles/main.css",
      entryPath: null,
    });

    const v3 = await runPresentTool(
      tool,
      {
        key: "site",
        title: "Site",
        paths: ["site/styles/main.css"],
        carryFromPrevious: true,
        entryPath: "index.html",
      },
      "tc-v3-explicit-entry"
    );
    expect({
      code: v3.code,
      entryPath: store.recordedInputs.at(-1)?.entryPath,
    }).toStrictEqual({
      code: "ok",
      entryPath: "index.html",
    });
  });
});
