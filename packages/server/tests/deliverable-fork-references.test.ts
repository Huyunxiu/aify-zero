import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { saveDeliverableSnapshot } from "@workspace/agent";
import type {
  AgentAssistantStep,
  AgentStep,
  AgentToolSet,
  AgentTurn,
  TurnDeliverableSummary,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { session_table } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";
import {
  assistantTurn,
  textPart,
  userTurn,
} from "./helpers/compaction-fixtures";

let server: TestServer;
let projectDir: string;
let seedSequence = 0;

function presentDeliverablePart(deliverable: TurnDeliverableSummary) {
  return {
    type: "tool-present-deliverable" as const,
    toolCallId: `tc-${deliverable.key}-${deliverable.revisionNumber}`,
    rawInput: "{}",
    state: "output-available" as const,
    input: {
      key: deliverable.key,
      title: deliverable.title,
      paths: ["deliverable.md"],
    },
    output: {
      output: "Presented",
      code: "ok" as const,
      metadata: { deliverable },
    },
  };
}

function deliverableStep(
  id: string,
  deliverables: readonly TurnDeliverableSummary[],
  text?: string
): AgentAssistantStep<AgentToolSet> {
  return {
    id: `step-${id}`,
    type: "assistant",
    createdAt: 1,
    completedAt: 2,
    status: "done",
    request: unrecordedRequestOf("test-model"),
    content: [
      ...deliverables.map(presentDeliverablePart),
      ...(text === undefined ? [] : [textPart(text)]),
    ],
  } as AgentAssistantStep<AgentToolSet>;
}

function deliverableRefsOfStep(
  step: AgentStep<AgentToolSet>
): TurnDeliverableSummary[] {
  if (step.type !== "assistant") {
    return [];
  }
  return step.content.flatMap((part) =>
    part.type === "tool-present-deliverable" &&
    part.state === "output-available" &&
    part.output.metadata?.deliverable !== undefined
      ? [part.output.metadata.deliverable]
      : []
  );
}

function deliverableRefsOfTurn(
  turn: AgentTurn<AgentToolSet>
): TurnDeliverableSummary[] {
  if (turn.type !== "assistant") {
    return [];
  }
  return turn.content.flatMap(deliverableRefsOfStep);
}

function normalizeRefs(
  deliverables: readonly TurnDeliverableSummary[]
): Pick<TurnDeliverableSummary, "deliverableId" | "key" | "revisionNumber">[] {
  return deliverables
    .map(({ deliverableId, key, revisionNumber }) => ({
      deliverableId,
      key,
      revisionNumber,
    }))
    .toSorted((left, right) =>
      `${left.key}:${left.revisionNumber}`.localeCompare(
        `${right.key}:${right.revisionNumber}`
      )
    );
}

async function seedSourceAndFork() {
  seedSequence += 1;
  const sourceId = `s-deliverable-fork-source-${seedSequence}`;
  await server.db.insert(session_table).values({
    id: sourceId,
    title: "Deliverable fork source",
    botId: "default",
    kind: "main",
    status: "idle",
    createdAt: new Date(10),
    updatedAt: new Date(10),
  });
  await expect(
    server.runtime.store.getSessionById(sourceId)
  ).resolves.toMatchObject({
    id: sourceId,
    kind: "main",
  });
  const sessionDir = server.runtime.paths.getSessionDir(sourceId);
  mkdirSync(sessionDir, { recursive: true });

  const present = async (input: {
    readonly file: string;
    readonly key: string;
    readonly title: string;
    readonly turnId: string;
    readonly content: string;
  }) => {
    const fullPath = path.join(projectDir, input.file);
    writeFileSync(fullPath, input.content, "utf-8");
    const snapshot = await saveDeliverableSnapshot({
      paths: [input.file],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    return await server.runtime.deliverableStore.present({
      sessionId: sourceId,
      botId: "default",
      key: input.key,
      title: input.title,
      kind: "document",
      files: snapshot.files,
      entryPath: snapshot.entryPath,
      sourcePath: snapshot.sourcePath,
      totalBytes: snapshot.totalBytes,
      fileCount: snapshot.fileCount,
      blobOwnerSessionId: sourceId,
      description: null,
      turnId: input.turnId,
      stepId: `step-${input.turnId}`,
      toolCallId: `tc-${input.key}-${input.turnId}`,
    });
  };

  const salesV1 = await present({
    file: "sales.md",
    key: "sales",
    title: "Sales Data",
    turnId: "a-1",
    content: "# Sales\n\nv1",
  });
  const acmeV1 = await present({
    file: "acme.md",
    key: "acme",
    title: "Acme Launch",
    turnId: "a-1",
    content: "# Acme\n\nv1",
  });
  const acmeV2 = await present({
    file: "acme.md",
    key: "acme",
    title: "Acme Launch",
    turnId: "a-2",
    content: "# Acme\n\nv2",
  });
  const acmeV3 = await present({
    file: "acme.md",
    key: "acme",
    title: "Acme Launch",
    turnId: "a-3",
    content: "# Acme\n\nv3",
  });

  await server.runtime.store.saveTurn(
    {
      id: "u-1",
      sessionId: sourceId,
      type: "user",
      metadata: {},
      content: userTurn("u-1", "Create the deliverables"),
      createdAt: new Date(11),
    },
    { head: true }
  );
  await server.runtime.store.saveTurn(
    {
      id: "a-1",
      sessionId: sourceId,
      type: "assistant",
      metadata: {},
      parentId: "u-1",
      content: assistantTurn("a-1", [
        deliverableStep(
          "a-1",
          [salesV1.turnSummary, acmeV1.turnSummary],
          "Docs ready."
        ),
      ]),
      createdAt: new Date(12),
    },
    { head: true }
  );
  await server.runtime.store.saveTurn(
    {
      id: "u-2",
      sessionId: sourceId,
      type: "user",
      metadata: {},
      content: userTurn("u-2", "Update Acme"),
      parentId: "a-1",
      createdAt: new Date(13),
    },
    { head: true }
  );
  await server.runtime.store.saveTurn(
    {
      id: "a-2",
      sessionId: sourceId,
      type: "assistant",
      metadata: {},
      parentId: "u-2",
      content: assistantTurn("a-2", [
        deliverableStep("a-2", [acmeV2.turnSummary], "Acme v2 ready."),
      ]),
      createdAt: new Date(14),
    },
    { head: true }
  );
  await server.runtime.store.saveTurn(
    {
      id: "u-3",
      sessionId: sourceId,
      type: "user",
      metadata: {},
      content: userTurn("u-3", "Update Acme again"),
      parentId: "a-2",
      createdAt: new Date(15),
    },
    { head: true }
  );
  await server.runtime.store.saveTurn(
    {
      id: "a-3",
      sessionId: sourceId,
      type: "assistant",
      metadata: {},
      parentId: "u-3",
      content: assistantTurn("a-3", [
        deliverableStep("a-3", [acmeV3.turnSummary], "Acme v3 ready."),
      ]),
      createdAt: new Date(16),
    },
    { head: true }
  );

  const forked = await server.client.session.forkSession({
    sessionId: sourceId,
    turnId: "a-3",
  });

  return {
    sourceId,
    forkId: forked.sessionId,
    salesV1: salesV1.turnSummary,
    acmeV1: acmeV1.turnSummary,
    acmeV3: acmeV3.turnSummary,
  };
}

describe("deliverable references in a fork", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-deliverable-fork-");
    projectDir = path.join(server.dir, "project");
    mkdirSync(projectDir, { recursive: true });
  });

  afterAll(async () => {
    await server.close();
  });

  test("reads inherited summaries and steps through the fork deliverables", async () => {
    const { sourceId, forkId, salesV1, acmeV1, acmeV3 } =
      await seedSourceAndFork();
    const forkDeliverables = await server.client.deliverable.list({
      sessionId: forkId,
    });
    const forkByKey = new Map(
      forkDeliverables.deliverables.map((d) => [d.key, d])
    );
    const forkSales = forkByKey.get("sales");
    const forkAcme = forkByKey.get("acme");
    if (!forkSales || !forkAcme) {
      throw new Error("the fork must inherit both deliverables");
    }

    const transcript = await server.runtime.store.listTranscriptPage({
      sessionId: forkId,
    });
    const inherited = transcript.items.find((item) => item.id === "a-1");
    if (!inherited) {
      throw new Error("the inherited Docs ready turn must be in the fork");
    }
    const steps = await server.runtime.store.listTurnSteps({
      sessionId: forkId,
      turnId: "a-1",
      limit: 100,
    });
    const branch = await server.runtime.store.getBranchTurns(forkId);
    const branchA1 = branch.find((turn) => turn.id === "a-1");
    const branchA3 = branch.find((turn) => turn.id === "a-3");
    const summaries = await server.runtime.store.listTurnSummaries(forkId);
    const summaryA1 = summaries.find((entry) => entry.id === "a-1");
    const summaryA3 = summaries.find((entry) => entry.id === "a-3");
    const rpcTurns = await server.client.session.listSessionTurns({
      sessionId: forkId,
    });
    const rpcA1 = rpcTurns.find((turn) => turn.id === "a-1");
    if (!branchA1 || !branchA3 || !summaryA1 || !summaryA3 || !rpcA1) {
      throw new Error("the fork read must include its inherited turns");
    }

    const expected = normalizeRefs([
      {
        ...salesV1,
        deliverableId: forkSales.id,
        revisionNumber: 1,
      },
      {
        ...acmeV1,
        deliverableId: forkAcme.id,
        revisionNumber: 1,
      },
    ]);
    expect({
      latest: forkDeliverables.deliverables
        .map((d) => `${d.key}:v${d.latestRevision}`)
        .toSorted(),
      transcriptSummary: normalizeRefs(inherited.summary.deliverables ?? []),
      stepChain: normalizeRefs(
        steps.steps.flatMap(({ step }) => deliverableRefsOfStep(step))
      ),
      branchSummary: normalizeRefs(branchA1.summary?.deliverables ?? []),
      branchContent: normalizeRefs(deliverableRefsOfTurn(branchA1.content)),
      rpcContent: normalizeRefs(deliverableRefsOfTurn(rpcA1)),
      summariesA1: normalizeRefs(summaryA1.summary?.deliverables ?? []),
      summariesA3: normalizeRefs(summaryA3.summary?.deliverables ?? []),
    }).toStrictEqual({
      latest: ["acme:v3", "sales:v1"],
      transcriptSummary: expected,
      stepChain: expected,
      branchSummary: expected,
      branchContent: expected,
      rpcContent: expected,
      summariesA1: expected,
      summariesA3: normalizeRefs([
        {
          ...acmeV3,
          deliverableId: forkAcme.id,
          revisionNumber: 3,
        },
      ]),
    });

    expect(
      normalizeRefs(deliverableRefsOfTurn(branchA3.content))
    ).toStrictEqual(
      normalizeRefs([
        {
          ...acmeV3,
          deliverableId: forkAcme.id,
          revisionNumber: 3,
        },
      ])
    );

    const sourceBranch = await server.runtime.store.getBranchTurns(sourceId);
    const sourceA1 = sourceBranch.find((turn) => turn.id === "a-1");
    if (!sourceA1) {
      throw new Error("the source turn must stay readable");
    }
    expect(
      normalizeRefs(deliverableRefsOfTurn(sourceA1.content))
    ).toStrictEqual(normalizeRefs([salesV1, acmeV1]));
  });

  test("maps ancestor deliverable ids through a fork of a fork", async () => {
    const { forkId, salesV1, acmeV1, acmeV3 } = await seedSourceAndFork();
    const grandfork = await server.client.session.forkSession({
      sessionId: forkId,
      turnId: "a-3",
    });
    const forkDeliverables = await server.client.deliverable.list({
      sessionId: grandfork.sessionId,
    });
    const forkByKey = new Map(
      forkDeliverables.deliverables.map((d) => [d.key, d])
    );
    const forkSales = forkByKey.get("sales");
    const forkAcme = forkByKey.get("acme");
    if (!forkSales || !forkAcme) {
      throw new Error("the second fork must inherit both deliverables");
    }

    const transcript = await server.runtime.store.listTranscriptPage({
      sessionId: grandfork.sessionId,
    });
    const inherited = transcript.items.find((item) => item.id === "a-1");
    const latest = transcript.items.find((item) => item.id === "a-3");
    if (!inherited || !latest) {
      throw new Error("the second fork must keep the inherited turns");
    }

    expect({
      deliverables: forkDeliverables.deliverables
        .map((d) => `${d.key}:v${d.latestRevision}`)
        .toSorted(),
      docsReady: normalizeRefs(inherited.summary.deliverables ?? []),
      latest: normalizeRefs(latest.summary.deliverables ?? []),
    }).toStrictEqual({
      deliverables: ["acme:v3", "sales:v1"],
      docsReady: normalizeRefs([
        { ...salesV1, deliverableId: forkSales.id, revisionNumber: 1 },
        { ...acmeV1, deliverableId: forkAcme.id, revisionNumber: 1 },
      ]),
      latest: normalizeRefs([
        { ...acmeV3, deliverableId: forkAcme.id, revisionNumber: 3 },
      ]),
    });
  });

  test("keeps the deliverable id of a post-fork presentation", async () => {
    const { forkId } = await seedSourceAndFork();
    const sessionDir = server.runtime.paths.getSessionDir(forkId);
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(path.join(projectDir, "post.md"), "# Post", "utf-8");
    const snapshot = await saveDeliverableSnapshot({
      paths: ["post.md"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const presented = await server.runtime.deliverableStore.present({
      sessionId: forkId,
      botId: "default",
      key: "post",
      title: "Post",
      kind: "document",
      files: snapshot.files,
      entryPath: snapshot.entryPath,
      sourcePath: snapshot.sourcePath,
      totalBytes: snapshot.totalBytes,
      fileCount: snapshot.fileCount,
      blobOwnerSessionId: forkId,
      description: null,
      turnId: "a-4",
      stepId: "step-a-4",
      toolCallId: "tc-post-a-4",
    });

    await server.runtime.store.saveTurn(
      {
        id: "u-4",
        sessionId: forkId,
        type: "user",
        metadata: {},
        parentId: "a-3",
        content: userTurn("u-4", "Post the result"),
        createdAt: new Date(17),
      },
      { head: true }
    );
    await server.runtime.store.saveTurn(
      {
        id: "a-4",
        sessionId: forkId,
        type: "assistant",
        metadata: {},
        parentId: "u-4",
        content: assistantTurn("a-4", [
          deliverableStep("a-4", [presented.turnSummary], "Post ready."),
        ]),
        createdAt: new Date(18),
      },
      { head: true }
    );

    const transcript = await server.runtime.store.listTranscriptPage({
      sessionId: forkId,
    });
    const post = transcript.items.find((item) => item.id === "a-4");
    if (!post) {
      throw new Error("the post-fork turn must be in the fork");
    }

    expect(normalizeRefs(post.summary.deliverables ?? [])).toStrictEqual([
      {
        deliverableId: presented.deliverable.id,
        key: "post",
        revisionNumber: 1,
      },
    ]);
  });
});
