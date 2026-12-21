import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { saveArtifactSnapshot } from "@workspace/agent";
import type {
  AgentAssistantStep,
  AgentStep,
  AgentToolSet,
  AgentTurn,
  TurnArtifactSummary,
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

function presentArtifactPart(artifact: TurnArtifactSummary) {
  return {
    type: "tool-present-artifact" as const,
    toolCallId: `tc-${artifact.key}-${artifact.revisionNumber}`,
    rawInput: "{}",
    state: "output-available" as const,
    input: {
      key: artifact.key,
      title: artifact.title,
      paths: ["artifact.md"],
    },
    output: {
      output: "Presented",
      code: "ok" as const,
      metadata: { artifact },
    },
  };
}

function artifactStep(
  id: string,
  artifacts: readonly TurnArtifactSummary[],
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
      ...artifacts.map(presentArtifactPart),
      ...(text === undefined ? [] : [textPart(text)]),
    ],
  } as AgentAssistantStep<AgentToolSet>;
}

function artifactRefsOfStep(
  step: AgentStep<AgentToolSet>
): TurnArtifactSummary[] {
  if (step.type !== "assistant") {
    return [];
  }
  return step.content.flatMap((part) =>
    part.type === "tool-present-artifact" &&
    part.state === "output-available" &&
    part.output.metadata?.artifact !== undefined
      ? [part.output.metadata.artifact]
      : []
  );
}

function artifactRefsOfTurn(
  turn: AgentTurn<AgentToolSet>
): TurnArtifactSummary[] {
  if (turn.type !== "assistant") {
    return [];
  }
  return turn.content.flatMap(artifactRefsOfStep);
}

function normalizeRefs(
  artifacts: readonly TurnArtifactSummary[]
): Pick<TurnArtifactSummary, "artifactId" | "key" | "revisionNumber">[] {
  return artifacts
    .map(({ artifactId, key, revisionNumber }) => ({
      artifactId,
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
  const sourceId = `s-artifact-fork-source-${seedSequence}`;
  await server.db.insert(session_table).values({
    id: sourceId,
    title: "Artifact fork source",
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
    const snapshot = await saveArtifactSnapshot({
      paths: [input.file],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    return await server.runtime.artifactStore.present({
      sessionId: sourceId,
      botId: "default",
      key: input.key,
      title: input.title,
      kind: "markdown",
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
        artifactStep(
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
        artifactStep("a-2", [acmeV2.turnSummary], "Acme v2 ready."),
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
        artifactStep("a-3", [acmeV3.turnSummary], "Acme v3 ready."),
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

describe("artifact references in a fork", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-artifact-fork-");
    projectDir = path.join(server.dir, "project");
    mkdirSync(projectDir, { recursive: true });
  });

  afterAll(async () => {
    await server.close();
  });

  test("reads inherited summaries and steps through the fork artifacts", async () => {
    const { sourceId, forkId, salesV1, acmeV1, acmeV3 } =
      await seedSourceAndFork();
    const forkArtifacts = await server.client.artifact.list({
      sessionId: forkId,
    });
    const forkByKey = new Map(
      forkArtifacts.artifacts.map((artifact) => [artifact.key, artifact])
    );
    const forkSales = forkByKey.get("sales");
    const forkAcme = forkByKey.get("acme");
    if (!forkSales || !forkAcme) {
      throw new Error("the fork must inherit both artifacts");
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
        artifactId: forkSales.id,
        revisionNumber: 1,
      },
      {
        ...acmeV1,
        artifactId: forkAcme.id,
        revisionNumber: 1,
      },
    ]);
    expect({
      latest: forkArtifacts.artifacts
        .map((artifact) => `${artifact.key}:v${artifact.latestRevision}`)
        .toSorted(),
      transcriptSummary: normalizeRefs(inherited.summary.artifacts ?? []),
      stepChain: normalizeRefs(
        steps.steps.flatMap(({ step }) => artifactRefsOfStep(step))
      ),
      branchSummary: normalizeRefs(branchA1.summary?.artifacts ?? []),
      branchContent: normalizeRefs(artifactRefsOfTurn(branchA1.content)),
      rpcContent: normalizeRefs(artifactRefsOfTurn(rpcA1)),
      summariesA1: normalizeRefs(summaryA1.summary?.artifacts ?? []),
      summariesA3: normalizeRefs(summaryA3.summary?.artifacts ?? []),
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
          artifactId: forkAcme.id,
          revisionNumber: 3,
        },
      ]),
    });

    expect(normalizeRefs(artifactRefsOfTurn(branchA3.content))).toStrictEqual(
      normalizeRefs([
        {
          ...acmeV3,
          artifactId: forkAcme.id,
          revisionNumber: 3,
        },
      ])
    );

    const sourceBranch = await server.runtime.store.getBranchTurns(sourceId);
    const sourceA1 = sourceBranch.find((turn) => turn.id === "a-1");
    if (!sourceA1) {
      throw new Error("the source turn must stay readable");
    }
    expect(normalizeRefs(artifactRefsOfTurn(sourceA1.content))).toStrictEqual(
      normalizeRefs([salesV1, acmeV1])
    );
  });

  test("maps ancestor artifact ids through a fork of a fork", async () => {
    const { forkId, salesV1, acmeV1, acmeV3 } = await seedSourceAndFork();
    const grandfork = await server.client.session.forkSession({
      sessionId: forkId,
      turnId: "a-3",
    });
    const forkArtifacts = await server.client.artifact.list({
      sessionId: grandfork.sessionId,
    });
    const forkByKey = new Map(
      forkArtifacts.artifacts.map((artifact) => [artifact.key, artifact])
    );
    const forkSales = forkByKey.get("sales");
    const forkAcme = forkByKey.get("acme");
    if (!forkSales || !forkAcme) {
      throw new Error("the second fork must inherit both artifacts");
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
      artifacts: forkArtifacts.artifacts
        .map((artifact) => `${artifact.key}:v${artifact.latestRevision}`)
        .toSorted(),
      docsReady: normalizeRefs(inherited.summary.artifacts ?? []),
      latest: normalizeRefs(latest.summary.artifacts ?? []),
    }).toStrictEqual({
      artifacts: ["acme:v3", "sales:v1"],
      docsReady: normalizeRefs([
        { ...salesV1, artifactId: forkSales.id, revisionNumber: 1 },
        { ...acmeV1, artifactId: forkAcme.id, revisionNumber: 1 },
      ]),
      latest: normalizeRefs([
        { ...acmeV3, artifactId: forkAcme.id, revisionNumber: 3 },
      ]),
    });
  });

  test("keeps the artifact id of a post-fork presentation", async () => {
    const { forkId } = await seedSourceAndFork();
    const sessionDir = server.runtime.paths.getSessionDir(forkId);
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(path.join(projectDir, "post.md"), "# Post", "utf-8");
    const snapshot = await saveArtifactSnapshot({
      paths: ["post.md"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const presented = await server.runtime.artifactStore.present({
      sessionId: forkId,
      botId: "default",
      key: "post",
      title: "Post",
      kind: "markdown",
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
          artifactStep("a-4", [presented.turnSummary], "Post ready."),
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

    expect(normalizeRefs(post.summary.artifacts ?? [])).toStrictEqual([
      {
        artifactId: presented.artifact.id,
        key: "post",
        revisionNumber: 1,
      },
    ]);
  });
});
