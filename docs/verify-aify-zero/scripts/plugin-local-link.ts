/**
 * Live proof for the Plugin local-link acceptance point (AIFY0-307).
 *
 * The helper starts its own isolated stack, links three valid local directories and
 * one malicious directory through the public RPC, drives chat Runs through the fake
 * provider, edits a SKILL.md, breaks and restores the native manifest, and writes
 * evidence under `.e2e/verify/evidence/<stamp>-plugin-local-link/`.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/plugin-local-link.ts
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createClient } from "@libsql/client";
import type { Client } from "@libsql/client";
import { buildPromptTurn } from "@workspace/agent";

import { postRpc, startStack, waitFor } from "../../../e2e/harness";
import type { Stack } from "../../../e2e/harness";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SCENARIO = path.join(
  REPO_ROOT,
  "docs/verify-aify-zero/scenes/plugin-local-link.json"
);
const MODEL = { providerId: "fake", modelId: "fake-fast" } as const;

type FakeRequest = { readonly stream: boolean; readonly body: unknown };
type PluginSkillOverview = {
  readonly name: string;
  readonly description: string;
};
type PluginOverview = {
  readonly record: {
    readonly installId: string;
    readonly status: string;
    readonly errorSummary: string | null;
  };
  readonly manifest: unknown | null;
  readonly skills: readonly PluginSkillOverview[];
};
type PluginListPayload = { readonly items: PluginOverview[] };
type SessionPayload = { readonly session: { readonly status: string } };

const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
const evidenceDir = path.join(
  REPO_ROOT,
  ".e2e",
  "verify",
  "evidence",
  `${stamp}-plugin-local-link`
);
const fixtureRoot = path.join(evidenceDir, "fixtures");
const evidencePath = path.join(evidenceDir, "evidence.json");

mkdirSync(fixtureRoot, { recursive: true });

const evidence: {
  verdict: string;
  startedAt: string;
  checks: Record<string, unknown>;
  error?: string;
} = {
  verdict: "RUNNING",
  startedAt: new Date().toISOString(),
  checks: {},
};

const saveEvidence = (): void => {
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
};

const checkpoint = (name: string, proof: unknown): void => {
  evidence.checks[name] = proof;
  saveEvidence();
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

const payloadOf = (response: { json: unknown }): unknown => {
  const body = response.json;
  if (body !== null && typeof body === "object" && "json" in body) {
    return (body as { json: unknown }).json;
  }
  return body;
};

const collectStrings = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out);
    }
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectStrings(item, out);
    }
  }
  return out;
};

const requestText = (request: FakeRequest | undefined): string => {
  if (request === undefined) {
    throw new Error("expected a recorded fake provider request");
  }
  return collectStrings(request.body).join("\n");
};

const availableSkillsBlock = (text: string): string | null => {
  const start = text.search(/^## Available Skills[ \t]*$/mu);
  if (start < 0) {
    return null;
  }
  const rest = text.slice(start);
  const nextHeading = rest.slice(1).search(/^## /mu);
  const block = nextHeading < 0 ? rest : rest.slice(0, nextHeading + 1);
  return block.trim();
};

const resultExcerpt = (text: string, marker: string): string | null => {
  const markerIndex = text.indexOf(marker);
  if (markerIndex === -1) {
    return null;
  }
  return text.slice(
    Math.max(0, markerIndex - 120),
    Math.min(text.length, markerIndex + marker.length + 140)
  );
};

const listPlugins = async (stack: Stack): Promise<PluginOverview[]> => {
  const response = await postRpc(stack, "plugin/list", {});
  assert(response.status === 200, `plugin/list returned ${response.status}`);
  // Built-in Plugins are always listed. This ledger proof counts local-link
  // entries and does not depend on how many built-ins the host ships.
  return (payloadOf(response) as PluginListPayload).items.filter(
    (item) => !item.record.installId.startsWith("builtin:")
  );
};

const getPlugin = async (
  stack: Stack,
  installId: string
): Promise<PluginOverview> => {
  const response = await postRpc(stack, "plugin/get", { installId });
  assert(response.status === 200, `plugin/get returned ${response.status}`);
  return payloadOf(response) as PluginOverview;
};

const streamRequests = (stack: Stack): FakeRequest[] =>
  stack.fake.requests.filter((request) => request.stream);

const waitForStreamCount = async (
  stack: Stack,
  count: number,
  label: string
): Promise<FakeRequest[]> =>
  await waitFor(
    () => {
      const requests = streamRequests(stack);
      return requests.length >= count ? requests : undefined;
    },
    `${label}: fake provider stream request count >= ${count}`,
    45_000
  );

const waitForSessionSettled = async (
  stack: Stack,
  sessionId: string,
  label: string
): Promise<SessionPayload["session"]> =>
  await waitFor(
    async () => {
      const response = await postRpc(stack, "session/getSession", {
        sessionId,
      });
      if (response.status !== 200) {
        return;
      }
      const { session } = payloadOf(response) as SessionPayload;
      return session.status !== "running" && session.status !== "wait_review"
        ? session
        : undefined;
    },
    `${label}: session ${sessionId} settled`,
    45_000
  );

const createChatSession = async (
  stack: Stack,
  prompt: string
): Promise<string> => {
  const sessionId = randomUUID();
  const response = await postRpc(stack, "session/createSession", {
    sessionId,
    turns: [buildPromptTurn(prompt)],
    model: MODEL,
    botId: "default",
  });
  assert(
    response.status === 200,
    `session/createSession returned ${response.status}: ${JSON.stringify(response.json)}`
  );
  return sessionId;
};

const enqueueFollowup = async (
  stack: Stack,
  sessionId: string,
  prompt: string
): Promise<void> => {
  const response = await postRpc(stack, "session/enqueueInboxItem", {
    sessionId,
    dedupeKey: randomUUID(),
    mode: "followup",
    turn: buildPromptTurn(prompt),
    model: MODEL,
  });
  assert(
    response.status === 200,
    `session/enqueueInboxItem returned ${response.status}: ${JSON.stringify(response.json)}`
  );
};

type LedgerRow = {
  install_id: string;
  canonical_id: string;
  kind: string;
  format: string;
  install_mode: string;
  local_path: string;
  status: string;
  enabled: number;
  active_revision: string;
};

const queryLedger = async (db: Client): Promise<LedgerRow[]> => {
  const columns = [
    "install_id",
    "canonical_id",
    "kind",
    "format",
    "install_mode",
    "local_path",
    "status",
    "enabled",
    "active_revision",
  ];
  const result = await db.execute(
    `SELECT ${columns.join(", ")} FROM plugin_install_record ORDER BY installed_at, install_id`
  );
  return result.rows.map((row) => {
    const record = row as unknown as LedgerRow;
    return {
      install_id: record.install_id,
      canonical_id: record.canonical_id,
      kind: record.kind,
      format: record.format,
      install_mode: record.install_mode,
      local_path: record.local_path,
      status: record.status,
      enabled: record.enabled,
      active_revision: record.active_revision,
    };
  });
};

const ALPHA_DESC_V1 = "Alpha native verification skill v1";
const ALPHA_DESC_V2 = "Alpha native verification skill v2 updated";
const BETA_DESC_V1 = "Beta agent-plugins verification skill v1";
const GAMMA_DESC_V1 = "Gamma standalone verification skill v1";
const ALPHA_BODY_V1 = "NATIVE_ALPHA_BODY_V1_PLUGIN_VERIFY";
const ALPHA_BODY_V2 = "NATIVE_ALPHA_BODY_V2_PLUGIN_VERIFY";
const OUTSIDE_DESC = "OUTSIDE_SECRET_SKILL_DESCRIPTION_VERIFY";
const OUTSIDE_BODY = "OUTSIDE_SECRET_BODY_VERIFY";
const SENTINEL = "AIFY0-307 SENTINEL: keep across broken manifest";

const nativeDir = path.join(fixtureRoot, "native");
const agentDir = path.join(fixtureRoot, "agent");
const standaloneDir = path.join(fixtureRoot, "standalone");
const maliciousDir = path.join(fixtureRoot, "malicious");
const outsideSkillPath = path.join(
  fixtureRoot,
  "outside",
  "secret-skill",
  "SKILL.md"
);

const writeSkill = (
  target: string,
  name: string,
  description: string,
  body: string
): void => {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(
    target,
    `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`
  );
};

mkdirSync(nativeDir, { recursive: true });
const nativeManifestText = `${JSON.stringify(
  {
    manifestVersion: 1,
    name: "verify-native-307",
    version: "1.0.0",
    displayName: "Verify Native 307",
  },
  null,
  2
)}\n`;
writeFileSync(path.join(nativeDir, "aify-plugin.json"), nativeManifestText);
const nativeSkillPath = path.join(
  nativeDir,
  "skills",
  "alpha-skill",
  "SKILL.md"
);
writeSkill(nativeSkillPath, "alpha-skill", ALPHA_DESC_V1, ALPHA_BODY_V1);
const nativeSkillV2 = `---\nname: alpha-skill\ndescription: ${ALPHA_DESC_V2}\n---\n\n${ALPHA_BODY_V2}\n`;

mkdirSync(agentDir, { recursive: true });
writeFileSync(
  path.join(agentDir, "plugin.json"),
  `${JSON.stringify(
    {
      $schema: "https://agent-plugins.org/schemas/v1.1.0/plugin.json",
      name: "verify-agent-307",
      version: "1.1.0",
      description: "Verify agent-plugins.org package",
    },
    null,
    2
  )}\n`
);
writeSkill(
  path.join(agentDir, "skills", "beta-skill", "SKILL.md"),
  "beta-skill",
  BETA_DESC_V1,
  "AGENT_BETA_BODY_V1_PLUGIN_VERIFY"
);

mkdirSync(standaloneDir, { recursive: true });
writeSkill(
  path.join(standaloneDir, "SKILL.md"),
  "gamma-skill",
  GAMMA_DESC_V1,
  "STANDALONE_GAMMA_BODY_V1_PLUGIN_VERIFY"
);

writeSkill(
  outsideSkillPath,
  "outside-secret-verify",
  OUTSIDE_DESC,
  OUTSIDE_BODY
);
mkdirSync(maliciousDir, { recursive: true });
writeFileSync(
  path.join(maliciousDir, "aify-plugin.json"),
  `${JSON.stringify(
    {
      manifestVersion: 1,
      name: "verify-malicious-307",
      version: "1.0.0",
    },
    null,
    2
  )}\n`
);
const maliciousSkillLink = path.join(
  maliciousDir,
  "skills",
  "escape",
  "SKILL.md"
);
mkdirSync(path.dirname(maliciousSkillLink), { recursive: true });
symlinkSync(realpathSync(outsideSkillPath), maliciousSkillLink);
assert(
  lstatSync(maliciousSkillLink).isSymbolicLink(),
  "escape must be a symlink"
);
assert(
  readlinkSync(maliciousSkillLink) === realpathSync(outsideSkillPath),
  "escape must point at the outside skill"
);

const nativeReal = realpathSync(nativeDir);
const agentReal = realpathSync(agentDir);
const standaloneReal = realpathSync(standaloneDir);
const maliciousReal = realpathSync(maliciousDir);

checkpoint("fixtures", {
  nativeDir: nativeReal,
  agentDir: agentReal,
  standaloneDir: standaloneReal,
  maliciousDir: maliciousReal,
  escapeTarget: realpathSync(maliciousSkillLink),
  escapeInsideRoot: realpathSync(maliciousSkillLink).startsWith(
    `${maliciousReal}${path.sep}`
  ),
});

let activeStack: Stack | undefined;
let db: Client | undefined;

try {
  const stack = await startStack({ scenario: SCENARIO });
  activeStack = stack;
  const client = createClient({
    url: `file:${path.join(path.resolve(stack.dataDir, ".."), "db", "app.db")}`,
  });
  db = client;
  const runDir = path.resolve(stack.dataDir, "..");
  const dbPath = path.join(runDir, "db", "app.db");

  const initialList = await listPlugins(stack);
  assert(initialList.length === 0, "fresh ledger must contain no Plugin rows");
  checkpoint("doctor", {
    head: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
    }).trim(),
    apiUrl: stack.apiUrl,
    dataDir: stack.dataDir,
    dbPath,
    scenario: path.relative(REPO_ROOT, SCENARIO),
    initialListCount: initialList.length,
  });

  const linked: PluginOverview[] = [];
  for (const dir of [nativeDir, agentDir, standaloneDir]) {
    const response = await postRpc(stack, "plugin/linkLocal", {
      path: dir,
    });
    assert(
      response.status === 200,
      `plugin/linkLocal(${dir}) returned ${response.status}: ${JSON.stringify(response.json)}`
    );
    linked.push(payloadOf(response) as PluginOverview);
  }
  const [nativeLinked, agentLinked, standaloneLinked] = linked;
  assert(
    nativeLinked !== undefined &&
      agentLinked !== undefined &&
      standaloneLinked !== undefined,
    "the three valid linkLocal calls must return records"
  );
  const nativeId = nativeLinked.record.installId;
  const agentId = agentLinked.record.installId;
  const standaloneId = standaloneLinked.record.installId;

  const rows = await queryLedger(client);
  assert(rows.length === 3, "ledger must contain exactly 3 rows after linking");
  const byFormat = Object.fromEntries(rows.map((row) => [row.format, row]));
  for (const row of rows) {
    assert(row.install_mode === "local-link", `${row.format} install_mode`);
    assert(path.isAbsolute(row.local_path), `${row.format} local_path`);
    assert(row.status === "active", `${row.format} status`);
    assert(row.enabled === 1, `${row.format} enabled`);
  }
  assert(
    byFormat["aify-native"]?.kind === "plugin" &&
      byFormat["agent-plugins"]?.kind === "plugin" &&
      byFormat.standalone?.kind === "skill",
    "linked kinds must be plugin/plugin/skill"
  );
  assert(
    byFormat["aify-native"]?.local_path === nativeReal &&
      byFormat["agent-plugins"]?.local_path === agentReal &&
      byFormat.standalone?.local_path === standaloneReal,
    "ledger local_path must equal the fixture realpaths"
  );

  const pluginDataRoot = path.join(stack.dataDir, "plugin-data");
  const pluginDataIds = readdirSync(pluginDataRoot).toSorted();
  assert(
    JSON.stringify(pluginDataIds) ===
      JSON.stringify([nativeId, agentId, standaloneId].toSorted()),
    "plugin-data must contain exactly the three linked install ids"
  );
  for (const id of pluginDataIds) {
    const dataDir = path.join(pluginDataRoot, id);
    const stat = lstatSync(dataDir);
    assert(
      stat.isDirectory() && !stat.isSymbolicLink(),
      `${id} plugin-data must be a real directory`
    );
    assert(
      !existsSync(path.join(stack.dataDir, "plugins", id)),
      `${id} must not have a managed-copy revision directory`
    );
  }

  checkpoint("ledgerAndThreeWaySeparation", {
    rows,
    pluginDataIds,
    noManagedCopy: true,
  });

  const maliciousResponse = await postRpc(stack, "plugin/linkLocal", {
    path: maliciousDir,
  });
  const maliciousError = JSON.stringify(maliciousResponse.json);
  assert(
    maliciousResponse.status >= 400 && maliciousResponse.status < 500,
    `malicious linkLocal must be rejected, got ${maliciousResponse.status}`
  );
  assert(
    maliciousError.includes("PLUGIN_PATH_CONTAINMENT_VIOLATION"),
    "malicious linkLocal must return PLUGIN_PATH_CONTAINMENT_VIOLATION"
  );
  const rowsAfterMalicious = await queryLedger(client);
  const listAfterMalicious = await listPlugins(stack);
  assert(rowsAfterMalicious.length === 3, "rejection must keep 3 ledger rows");
  assert(
    listAfterMalicious.length === 3,
    "rejection must keep plugin/list at 3 items"
  );
  assert(
    !rowsAfterMalicious.some((row) => row.local_path === maliciousReal),
    "rejected fixture must not have a ledger row"
  );
  assert(
    JSON.stringify(readdirSync(pluginDataRoot).toSorted()) ===
      JSON.stringify(pluginDataIds),
    "rejection must not allocate plugin-data"
  );
  checkpoint("maliciousContainmentRejection", {
    status: maliciousResponse.status,
    errorCode: "PLUGIN_PATH_CONTAINMENT_VIOLATION",
    ledgerCount: rowsAfterMalicious.length,
    listCount: listAfterMalicious.length,
  });

  const streamBeforeRun1 = streamRequests(stack).length;
  const session1 = await createChatSession(
    stack,
    "PLUGIN_ACCEPT_RUN_ONE load alpha-skill and answer with its marker."
  );
  const requestsRun1 = await waitForStreamCount(
    stack,
    streamBeforeRun1 + 2,
    "run 1"
  );
  const session1Settled = await waitForSessionSettled(stack, session1, "run 1");
  const run1TextA = requestText(requestsRun1[streamBeforeRun1]);
  const run1TextB = requestText(requestsRun1[streamBeforeRun1 + 1]);
  const run1Block = availableSkillsBlock(run1TextA);
  assert(run1Block !== null, "run 1 must contain Available Skills");
  assert(
    run1TextA.includes(`- **alpha-skill**: ${ALPHA_DESC_V1}`) &&
      run1TextA.includes(`- **beta-skill**: ${BETA_DESC_V1}`) &&
      run1TextA.includes(`- **gamma-skill**: ${GAMMA_DESC_V1}`),
    "run 1 must list all three valid skills"
  );
  assert(
    !run1TextA.includes("OUTSIDE_SECRET") &&
      !run1TextB.includes("OUTSIDE_SECRET"),
    "runtime requests must not expose the escaping symlink target"
  );
  assert(
    run1TextB.includes('<skill_content name="alpha-skill">') &&
      run1TextB.includes(ALPHA_BODY_V1),
    "run 1 must load the alpha v1 body"
  );
  checkpoint("runtimeRun1Initial", {
    sessionStatus: session1Settled.status,
    availableSkills: run1Block,
    alphaV1Excerpt: resultExcerpt(run1TextB, ALPHA_BODY_V1),
    outsideSecretLeaked:
      run1TextA.includes("OUTSIDE_SECRET") ||
      run1TextB.includes("OUTSIDE_SECRET"),
  });

  writeFileSync(nativeSkillPath, nativeSkillV2);
  const editAt = Date.now();
  const hotReloaded = await waitFor(
    async () => {
      const item = await getPlugin(stack, nativeId);
      const alpha = item.skills?.find((skill) => skill.name === "alpha-skill");
      return item.record?.status === "active" &&
        alpha?.description === ALPHA_DESC_V2
        ? item
        : undefined;
    },
    "watcher to apply the edited SKILL.md without manual reload",
    15_000
  );
  checkpoint("skillEditWatcher", {
    editedFile: nativeSkillPath,
    detectionMs: Date.now() - editAt,
    manualReloadRouteCalled: false,
    description: hotReloaded.skills.find(
      (skill) => skill.name === "alpha-skill"
    )?.description,
  });

  const streamBeforeRun2 = streamRequests(stack).length;
  await enqueueFollowup(
    stack,
    session1,
    "PLUGIN_ACCEPT_NEXT_RUN check the updated alpha description."
  );
  const requestsRun2 = await waitForStreamCount(
    stack,
    streamBeforeRun2 + 1,
    "run 2"
  );
  const session1AfterRun2 = await waitForSessionSettled(
    stack,
    session1,
    "run 2"
  );
  assert(
    requestsRun2[streamBeforeRun2] !== undefined,
    "run 2 must record a request"
  );
  const run2Text = requestText(requestsRun2[streamBeforeRun2]);
  assert(
    run2Text.includes(`- **alpha-skill**: ${ALPHA_DESC_V2}`),
    "the next Run must show the edited alpha description"
  );
  assert(
    !run2Text.includes(`- **alpha-skill**: ${ALPHA_DESC_V1}`),
    "the next Run must not show the old alpha description"
  );
  checkpoint("runtimeRun2SameSession", {
    sessionStatus: session1AfterRun2.status,
    availableSkills: availableSkillsBlock(run2Text),
    oldDescriptionPresent: run2Text.includes(
      `- **alpha-skill**: ${ALPHA_DESC_V1}`
    ),
  });

  const streamBeforeRun3 = streamRequests(stack).length;
  const session3 = await createChatSession(
    stack,
    "PLUGIN_ACCEPT_FRESH_SESSION load alpha-skill after the edit."
  );
  const requestsRun3 = await waitForStreamCount(
    stack,
    streamBeforeRun3 + 2,
    "run 3"
  );
  const session3Settled = await waitForSessionSettled(stack, session3, "run 3");
  const run3TextA = requestText(requestsRun3[streamBeforeRun3]);
  const run3TextB = requestText(requestsRun3[streamBeforeRun3 + 1]);
  assert(
    run3TextA.includes(`- **alpha-skill**: ${ALPHA_DESC_V2}`),
    "a fresh session must show the edited alpha description"
  );
  assert(
    run3TextB.includes('<skill_content name="alpha-skill">') &&
      run3TextB.includes(ALPHA_BODY_V2),
    "a fresh session must load the edited alpha body"
  );
  assert(
    !run3TextA.includes(ALPHA_BODY_V1) && !run3TextB.includes(ALPHA_BODY_V1),
    "a fresh session must not contain the old alpha body"
  );
  checkpoint("runtimeRun3FreshSession", {
    sessionStatus: session3Settled.status,
    availableSkills: availableSkillsBlock(run3TextA),
    alphaV2Excerpt: resultExcerpt(run3TextB, ALPHA_BODY_V2),
    alphaV1Present:
      run3TextA.includes(ALPHA_BODY_V1) || run3TextB.includes(ALPHA_BODY_V1),
  });

  const nativeDataDir = path.join(pluginDataRoot, nativeId);
  const sentinelPath = path.join(nativeDataDir, "sentinel.txt");
  writeFileSync(sentinelPath, SENTINEL);
  writeFileSync(
    path.join(nativeDir, "aify-plugin.json"),
    '{ "manifestVersion": 1, "name": "verify-native-307",'
  );
  const breakAt = Date.now();
  const brokenItem = await waitFor(
    async () => {
      const item = await getPlugin(stack, nativeId);
      return item.record?.status === "broken" ? item : undefined;
    },
    "watcher to mark the native Plugin broken",
    15_000
  );
  const rowsBroken = await queryLedger(client);
  const brokenRow = rowsBroken.find((row) => row.install_id === nativeId);
  assert(rowsBroken.length === 3, "broken state must keep 3 ledger rows");
  assert(brokenRow?.status === "broken", "native ledger row must be broken");
  assert(
    rowsBroken.filter((row) => row.status === "active").length === 2,
    "the other two ledger rows must stay active"
  );
  assert(
    Boolean(brokenItem.record.errorSummary),
    "broken record must carry errorSummary"
  );
  assert(
    brokenItem.manifest === null && brokenItem.skills.length === 0,
    "broken snapshot must not expose the manifest or skills"
  );
  assert(
    existsSync(nativeDataDir) &&
      lstatSync(nativeDataDir).isDirectory() &&
      readFileSync(sentinelPath, "utf-8") === SENTINEL,
    "plugin-data and sentinel must survive a broken manifest"
  );
  checkpoint("brokenPreservation", {
    detectionMs: Date.now() - breakAt,
    errorSummary: brokenItem.record.errorSummary,
    ledgerStatuses: rowsBroken.map((row) => row.status),
    sentinelStillExists: existsSync(sentinelPath),
    skillsWhileBroken: brokenItem.skills.length,
  });

  writeFileSync(path.join(nativeDir, "aify-plugin.json"), nativeManifestText);
  const restoreAt = Date.now();
  const recoveredItem = await waitFor(
    async () => {
      const item = await getPlugin(stack, nativeId);
      const alpha = item.skills?.find((skill) => skill.name === "alpha-skill");
      return item.record?.status === "active" &&
        item.record?.errorSummary === null &&
        alpha?.description === ALPHA_DESC_V2
        ? item
        : undefined;
    },
    "watcher to auto-recover the native Plugin",
    15_000
  );
  const rowsRecovered = await queryLedger(client);
  assert(
    rowsRecovered.length === 3 &&
      rowsRecovered.every((row) => row.status === "active"),
    "ledger must recover to 3 active rows"
  );
  assert(
    readFileSync(sentinelPath, "utf-8") === SENTINEL,
    "sentinel must survive recovery"
  );
  checkpoint("autoRecovery", {
    detectionMs: Date.now() - restoreAt,
    manualReloadRouteCalled: false,
    status: recoveredItem.record.status,
    errorSummary: recoveredItem.record.errorSummary,
    sentinelStillExists: existsSync(sentinelPath),
  });

  const streamBeforeRun4 = streamRequests(stack).length;
  const session4 = await createChatSession(
    stack,
    "PLUGIN_ACCEPT_RECOVERY load alpha-skill after recovery."
  );
  const requestsRun4 = await waitForStreamCount(
    stack,
    streamBeforeRun4 + 2,
    "run 4"
  );
  const session4Settled = await waitForSessionSettled(stack, session4, "run 4");
  const run4TextA = requestText(requestsRun4[streamBeforeRun4]);
  const run4TextB = requestText(requestsRun4[streamBeforeRun4 + 1]);
  assert(
    run4TextA.includes(`- **alpha-skill**: ${ALPHA_DESC_V2}`) &&
      run4TextA.includes(`- **beta-skill**: ${BETA_DESC_V1}`) &&
      run4TextA.includes(`- **gamma-skill**: ${GAMMA_DESC_V1}`),
    "the recovered Run must show all three valid skills"
  );
  assert(
    run4TextB.includes('<skill_content name="alpha-skill">') &&
      run4TextB.includes(ALPHA_BODY_V2),
    "the recovered Run must load the alpha v2 body"
  );
  checkpoint("runtimeRun4AfterRecovery", {
    sessionStatus: session4Settled.status,
    availableSkills: availableSkillsBlock(run4TextA),
    alphaV2Excerpt: resultExcerpt(run4TextB, ALPHA_BODY_V2),
  });

  evidence.verdict = "PASS";
  saveEvidence();
  console.log(`[plugin-local-link] PASS evidence=${evidenceDir}`);
} catch (error) {
  evidence.verdict = "FAIL";
  evidence.error = error instanceof Error ? error.stack : String(error);
  saveEvidence();
  throw error;
} finally {
  if (activeStack !== undefined) {
    await activeStack.stop({ keep: true });
  }
  db?.close();
}
