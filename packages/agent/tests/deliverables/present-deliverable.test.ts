import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  DeliverableSummary,
  PresentDeliverableInput,
  PresentDeliverableOutput,
  SubagentDeliverableSummary,
  TurnDeliverableSummary,
} from "@workspace/agent-client";
import { createFakeSandbox } from "@workspace/sandbox";
import type { Tool } from "ai";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";

import type { AgentContext } from "../../src/agent-context";
import type {
  AdoptDeliverableRecordInput,
  DeliverableStorePort,
  PresentDeliverableRecordInput,
  PresentedDeliverableResult,
} from "../../src/deliverables";
import type { Subagents } from "../../src/extensions/capabilities";
import {
  PRESENT_DELIVERABLE_DESCRIPTION,
  PRESENT_DELIVERABLE_INPUT_SCHEMA,
  createPresentDeliverableTool,
} from "../../src/tools/present-deliverable";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class InMemoryDeliverableStore implements DeliverableStorePort {
  readonly deliverables = new Map<string, DeliverableSummary>();
  readonly byToolCall = new Map<string, PresentedDeliverableResult>();
  readonly recordedInputs: PresentDeliverableRecordInput[] = [];

  present(
    input: PresentDeliverableRecordInput
  ): Promise<PresentedDeliverableResult> {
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
    const prev = this.deliverables.get(storeKey);
    const revisionNumber = prev ? prev.latestRevision + 1 : 1;
    const deliverableId = prev?.id ?? `del-${this.deliverables.size + 1}`;
    const now = Date.now();
    const revision = {
      id: `rev-${deliverableId}-${revisionNumber}`,
      deliverableId,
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
    const deliverable: DeliverableSummary = {
      id: deliverableId,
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
    const turnSummary: TurnDeliverableSummary = {
      deliverableId,
      key: input.key,
      revisionNumber,
      title: input.title,
      kind: input.kind,
    };
    this.deliverables.set(storeKey, deliverable);
    const result = { deliverable, turnSummary, created: prev === undefined };
    if (input.toolCallId) {
      this.byToolCall.set(`${input.sessionId}:${input.toolCallId}`, result);
    }
    return Promise.resolve(result);
  }

  async adoptFromSubagent(
    input: AdoptDeliverableRecordInput
  ): Promise<PresentedDeliverableResult> {
    const source = this.deliverables.get(
      `${input.subagentSessionId}:${input.sourceKey}`
    );
    if (!source) {
      throw new Error(`Subagent deliverable not found: ${input.sourceKey}`);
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
  ): Promise<DeliverableSummary | null> {
    return Promise.resolve(
      this.deliverables.get(`${sessionId}:${key}`) ?? null
    );
  }

  listSessionDeliverables(
    sessionId: string
  ): Promise<readonly DeliverableSummary[]> {
    return Promise.resolve(
      [...this.deliverables.values()].filter(
        (item) => item.sessionId === sessionId
      )
    );
  }

  async listSubagentDeliverables(
    sessionId: string
  ): Promise<readonly SubagentDeliverableSummary[]> {
    const items = await this.listSessionDeliverables(sessionId);
    return items.map((item) => ({
      deliverableId: item.id,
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
  tool: Tool<PresentDeliverableInput, PresentDeliverableOutput, AgentContext>,
  input: PresentDeliverableInput,
  toolCallId: string
): Promise<PresentDeliverableOutput> {
  return (await tool.execute!(input, {
    toolCallId,
    messages: [],
  } as never)) as PresentDeliverableOutput;
}

describe("present-deliverable tool", () => {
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

    const store = new InMemoryDeliverableStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const tool = createPresentDeliverableTool({
      sessionId: "sess-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      deliverables: store,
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

    expect(v1.metadata?.deliverable?.revisionNumber).toBe(1);
    expect(v2.metadata?.deliverable?.revisionNumber).toBe(2);
    expect(other.metadata?.deliverable?.revisionNumber).toBe(1);
    expect(other.metadata?.deliverable?.deliverableId).not.toBe(
      v1.metadata?.deliverable?.deliverableId
    );
  });

  test("is idempotent on retried toolCallId", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    writeFileSync(join(workspace, "report.md"), "# Report");

    const store = new InMemoryDeliverableStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const tool = createPresentDeliverableTool({
      sessionId: "sess-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      deliverables: store,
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

    expect(first.metadata?.deliverable?.revisionNumber).toBe(1);
    expect(second.metadata?.deliverable?.revisionNumber).toBe(1);
    await expect(store.listSessionDeliverables("sess-1")).resolves.toHaveLength(
      1
    );
  });

  test("adopts subagent deliverable in main session and forbids adoptFrom in subagent", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    writeFileSync(join(workspace, "chart.csv"), "a,b\n1,2");

    const store = new InMemoryDeliverableStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const childTool = createPresentDeliverableTool({
      sessionId: "sub-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      deliverables: store,
      isSubagent: true,
    });

    await runPresentTool(
      childTool,
      { key: "chart", title: "Chart", paths: ["chart.csv"] },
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

    const parentTool = createPresentDeliverableTool({
      sessionId: "main-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      deliverables: store,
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
    expect(adopted.metadata?.deliverable?.key).toBe("sales-chart");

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

  test("keeps serialized present-deliverable tool definition under 3 KB", () => {
    const serialized = JSON.stringify({
      description: PRESENT_DELIVERABLE_DESCRIPTION,
      inputSchema: z.toJSONSchema(PRESENT_DELIVERABLE_INPUT_SCHEMA),
    });
    expect(Buffer.byteLength(serialized, "utf-8")).toBeLessThan(3072);
  });

  test("validates incremental and adoptFrom option combinations", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    writeFileSync(join(workspace, "a.html"), "<h1>a</h1>");
    const store = new InMemoryDeliverableStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const tool = createPresentDeliverableTool({
      sessionId: "sess-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      deliverables: store,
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
      { key: "k", title: "K", carryFromPrevious: true, baseRevision: 1 },
      "tc-carry-only"
    );

    expect({
      missingCode: missingInputs.code,
      removeNoCarryCode: removeWithoutCarry.code,
      adoptWithCarryCode: adoptWithCarry.code,
      deleteOnlyCode: deleteOnly.code,
      pureCarryCode: pureCarry.code,
    }).toStrictEqual({
      missingCode: "error",
      removeNoCarryCode: "error",
      adoptWithCarryCode: "error",
      deleteOnlyCode: "ok",
      pureCarryCode: "ok",
    });
  });

  test("aligns nested file paths against previous directory sourcePath", async () => {
    const workspace = createTempDir("tool-ws-");
    const sessionDir = createTempDir("tool-sess-");
    mkdirSync(join(workspace, "site", "styles"), { recursive: true });
    writeFileSync(join(workspace, "site", "index.html"), "<h1>Hi</h1>");
    writeFileSync(join(workspace, "site", "styles", "main.css"), "body{}");

    const store = new InMemoryDeliverableStore();
    const sandbox = createFakeSandbox({
      cwd: workspace,
      roots: [workspace, sessionDir],
    });
    const tool = createPresentDeliverableTool({
      sessionId: "sess-1",
      botId: "default",
      sessionDir,
      primaryProjectDir: workspace,
      projectDirs: [workspace],
      sandbox,
      deliverables: store,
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
  });
});
