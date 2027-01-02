import type { ApprovalPolicy } from "@workspace/agent-client";
import { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import { describe, expect, test } from "vitest";

import type { ModelOption } from "../src/lib/models";
import {
  initialSessionConfig,
  reduceSessionConfig,
} from "../src/lib/session/session-config";
import type {
  SessionConfigBot,
  SessionConfigObservation,
  SessionConfigSession,
  SessionConfigState,
} from "../src/lib/session/session-config";

const ref = (modelId: string, providerId = "provider"): ModelRef => ({
  modelId,
  providerId,
});

const option = (modelRef: ModelRef): ModelOption => ({
  acceptsImage: true,
  name: modelRef.modelId,
  providerId: modelRef.providerId,
  providerName: modelRef.providerId,
  providerIcon: "generic",
  reasoning: true,
  ref: modelRef,
});

const modelOptions = (...refs: ModelRef[]): ModelOption[] => refs.map(option);

const bot = (overrides: Partial<SessionConfigBot> = {}): SessionConfigBot => ({
  defaultApprovalPolicy: "edit",
  defaultComputerId: "comp-bot",
  defaultEffort: ModelEffort.Medium,
  defaultModel: ref("bot-model"),
  id: "bot-1",
  ...overrides,
});

const session = (
  overrides: Partial<SessionConfigSession> = {}
): SessionConfigSession => ({
  approvalPolicy: "readonly",
  computerId: "comp-row",
  projectId: "project-row",
  ...overrides,
});

type InitialSessionConfigInput = Parameters<typeof initialSessionConfig>[0];

const start = (
  overrides: Partial<InitialSessionConfigInput> = {}
): SessionConfigState =>
  initialSessionConfig({
    initialProjectId: undefined,
    sessionId: undefined,
    sessionKey: "session-key",
    storedEffort: undefined,
    storedModel: undefined,
    ...overrides,
  });

const observation = (
  overrides: Partial<SessionConfigObservation> = {}
): SessionConfigObservation => ({
  bot: bot(),
  botId: "bot-1",
  defaultModel: undefined,
  models: modelOptions(ref("bot-model"), ref("other-model")),
  rowReady: true,
  session: undefined,
  sessionId: undefined,
  settingsReady: true,
  ...overrides,
});

const observe = (
  state: SessionConfigState,
  overrides: Partial<SessionConfigObservation> = {}
): SessionConfigState =>
  reduceSessionConfig(state, {
    observation: observation(overrides),
    type: "observed",
  }).state;

describe("session configuration", () => {
  test("takes the Bot's Model, effort, default Computer, and Approval Policy for a new project-less session", () => {
    const state = observe(start());

    expect(state).toMatchObject({
      approvalPolicy: "edit",
      computerId: "comp-bot",
      model: ref("bot-model"),
      modelEffort: ModelEffort.Medium,
      modelSeedSettled: true,
      policyPicked: true,
      projectId: undefined,
      projectPicked: true,
    });
  });

  test("locks computerId to the selected Project's Computer when a Project is attached", () => {
    const state = observe(start({ initialProjectId: "project-remote" }), {
      projects: [{ id: "project-remote", computerId: "comp-linux" }],
    });

    expect(state.projectId).toBe("project-remote");
    expect(state.computerId).toBe("comp-linux");
  });

  test("a saved session keeps its row's Project, Computer, and Approval Policy", () => {
    const state = observe(start(), {
      models: modelOptions(ref("other-model"), ref("bot-model")),
      session: session(),
    });

    expect(state.projectId).toBe("project-row");
    expect(state.computerId).toBe("comp-row");
    expect(state.approvalPolicy).toBe("readonly");
    expect(state.model).toStrictEqual(ref("other-model"));
  });

  test("a saved session keeps the Model that the page stored", () => {
    const state = observe(start({ storedModel: ref("other-model") }), {
      session: session(),
    });

    expect(state.model).toStrictEqual(ref("other-model"));
  });

  test("the row clears an initial Project when the row has none", () => {
    const state = observe(start({ initialProjectId: "project-initial" }), {
      session: session({ projectId: null }),
    });

    expect(state.projectId).toBeUndefined();
    expect(state.projectPicked).toBeTruthy();
  });

  test("an initial Project wins over the Bot default and stays", () => {
    let state = start({ initialProjectId: "project-initial" });
    state = observe(state);

    expect(state.projectId).toBe("project-initial");

    state = observe(state, { bot: undefined });

    expect(state.projectId).toBe("project-initial");
  });

  test("a Project picked by the reader immediately updates computerId and detaching resets it", () => {
    let state = observe(start());
    expect(state.computerId).toBe("comp-bot");

    ({ state } = reduceSessionConfig(state, {
      botDefaultComputerId: "comp-bot",
      projectComputerId: "comp-linux",
      projectId: "project-user",
      type: "project-picked",
    }));
    expect({
      computerId: state.computerId,
      computerPicked: state.computerPicked,
      projectId: state.projectId,
    }).toStrictEqual({
      computerId: "comp-linux",
      computerPicked: false,
      projectId: "project-user",
    });

    ({ state } = reduceSessionConfig(state, {
      botDefaultComputerId: "comp-bot",
      projectId: undefined,
      type: "project-picked",
    }));
    expect({
      computerId: state.computerId,
      computerPicked: state.computerPicked,
      projectId: state.projectId,
    }).toStrictEqual({
      computerId: "comp-bot",
      computerPicked: false,
      projectId: undefined,
    });
  });

  test("a Computer picked on a project-less draft survives later observations", () => {
    let state = observe(start());
    ({ state } = reduceSessionConfig(state, {
      computerId: "comp-mac",
      type: "computer-picked",
    }));
    state = observe(state);

    expect({
      computerId: state.computerId,
      computerPicked: state.computerPicked,
    }).toStrictEqual({
      computerId: "comp-mac",
      computerPicked: true,
    });
  });

  test("the session row wins over a Bot seed that already ran", () => {
    let state = observe(start());
    state = observe(state, { session: session() });

    expect(state.projectId).toBe("project-row");
    expect(state.approvalPolicy).toBe("readonly");
  });

  test("a row Policy outside the value set is ignored", () => {
    const state = observe(start(), {
      session: session({ approvalPolicy: "bogus" as ApprovalPolicy }),
    });

    expect(state.approvalPolicy).toBe("edit");
  });

  test("a Bot with no default Model keeps the stored Model", () => {
    const state = observe(start({ storedModel: ref("other-model") }), {
      bot: bot({ defaultModel: null }),
    });

    expect(state.model).toStrictEqual(ref("other-model"));
    expect(state.modelSeedSettled).toBeTruthy();
  });

  test("a Bot default Model that is not in the list is a warning", () => {
    const state = observe(start({ storedModel: ref("other-model") }), {
      bot: bot({ defaultModel: ref("gone-model") }),
      models: modelOptions(ref("other-model")),
    });

    expect(state.model).toBeUndefined();
    expect(state.botMissingModel).toStrictEqual(ref("gone-model"));
    expect(state.modelSeedSettled).toBeFalsy();
  });

  test("the missing Model warning clears when the reader picks a Model", () => {
    let state = observe(start(), {
      bot: bot({ defaultModel: ref("gone-model") }),
      models: modelOptions(ref("other-model")),
    });

    expect(state.botMissingModel).toStrictEqual(ref("gone-model"));

    ({ state } = reduceSessionConfig(state, {
      model: ref("other-model"),
      type: "model-picked",
    }));

    expect(state.botMissingModel).toBeUndefined();
  });

  test("falls back to the settings default Model", () => {
    const state = observe(start(), {
      defaultModel: ref("other-model"),
      models: modelOptions(ref("bot-model"), ref("other-model")),
      session: session(),
    });

    expect(state.model).toStrictEqual(ref("other-model"));
  });

  test("falls back to the first Model in the list", () => {
    const state = observe(start(), {
      bot: bot({ defaultModel: null }),
      models: modelOptions(ref("first-model")),
      session: session(),
    });

    expect(state.model).toStrictEqual(ref("first-model"));
  });

  test("a stored Model that left the list falls back", () => {
    const state = observe(start({ storedModel: ref("gone-model") }), {
      bot: bot({ defaultModel: null }),
      models: modelOptions(ref("first-model")),
      session: session(),
    });

    expect(state.model).toStrictEqual(ref("first-model"));
  });

  test("the fallback waits for the row", () => {
    const state = observe(start({ storedModel: ref("gone-model") }), {
      models: modelOptions(ref("first-model")),
      rowReady: false,
    });

    expect(state.model).toStrictEqual(ref("gone-model"));
  });

  test("a Bot does not seed while its id is stale", () => {
    const state = observe(start(), {
      bot: bot({ defaultApprovalPolicy: "readonly" }),
      botId: "bot-2",
    });

    expect(state.projectId).toBeUndefined();
    expect(state.approvalPolicy).toBe("edit");
    expect(state.model).toBeUndefined();
    expect(state.botMissingModel).toBeUndefined();
  });

  test("a stale Bot's missing default Model still warns", () => {
    const state = observe(start({ storedModel: ref("other-model") }), {
      bot: bot({ defaultModel: ref("gone-model") }),
      botId: "bot-2",
      models: modelOptions(ref("other-model")),
      session: session(),
    });

    expect(state.botMissingModel).toStrictEqual(ref("gone-model"));
    expect(state.model).toStrictEqual(ref("other-model"));
  });

  test("the Bot waits for the provider list before it seeds a Model", () => {
    const state = observe(start(), { settingsReady: false });

    expect(state.projectId).toBeUndefined();
    expect(state.computerId).toBe("comp-bot");
    expect(state.approvalPolicy).toBe("edit");
    expect(state.model).toBeUndefined();
    expect(state.modelSeedSettled).toBeFalsy();
  });

  test("a Policy picked before the row exists sends no write", () => {
    const { effects, state } = reduceSessionConfig(start(), {
      policy: "unrestricted",
      type: "policy-picked",
    });

    expect(state.approvalPolicy).toBe("unrestricted");
    expect(state.policyPicked).toBeTruthy();
    expect(effects).toStrictEqual([]);
  });

  test("a Policy picked by the reader survives a later Bot", () => {
    let { state } = reduceSessionConfig(start(), {
      policy: "unrestricted",
      type: "policy-picked",
    });
    state = observe(state, {
      bot: bot({ defaultApprovalPolicy: "readonly" }),
    });

    expect(state.approvalPolicy).toBe("unrestricted");
  });

  test("a Policy picked after the first message writes to the session key", () => {
    const saved = reduceSessionConfig(start(), { type: "row-saved" }).state;
    const { effects } = reduceSessionConfig(saved, {
      policy: "readonly",
      type: "policy-picked",
    });

    expect(effects).toStrictEqual([
      {
        policy: "readonly",
        sessionId: "session-key",
        type: "save-approval-policy",
      },
    ]);
  });

  test("a Policy picked on a saved session writes to its id", () => {
    const state = start({ sessionId: "session-1", sessionKey: "session-key" });
    const { effects } = reduceSessionConfig(state, {
      policy: "unrestricted",
      type: "policy-picked",
    });

    expect(effects).toStrictEqual([
      {
        policy: "unrestricted",
        sessionId: "session-1",
        type: "save-approval-policy",
      },
    ]);
  });

  test("a route id change moves the Policy write target", () => {
    const { state } = reduceSessionConfig(start(), {
      observation: observation({ sessionId: "session-2" }),
      type: "observed",
    });
    const { effects } = reduceSessionConfig(state, {
      policy: "readonly",
      type: "policy-picked",
    });

    expect(effects).toStrictEqual([
      {
        policy: "readonly",
        sessionId: "session-2",
        type: "save-approval-policy",
      },
    ]);
  });

  test("a Model pick is persisted and survives a later Bot", () => {
    const picked = reduceSessionConfig(start(), {
      model: ref("other-model"),
      type: "model-picked",
    });

    expect(picked.effects).toStrictEqual([
      { model: ref("other-model"), type: "persist-model" },
    ]);

    const state = observe(picked.state);

    expect(state.model).toStrictEqual(ref("other-model"));
    expect(state.modelPicked).toBeTruthy();
  });

  test("an effort pick is persisted and stops the Bot from seeding a Model", () => {
    const picked = reduceSessionConfig(start(), {
      effort: ModelEffort.High,
      type: "effort-picked",
    });

    expect(picked.effects).toStrictEqual([
      { effort: ModelEffort.High, type: "persist-effort" },
    ]);

    const state = observe(picked.state, {
      models: modelOptions(ref("other-model"), ref("bot-model")),
    });

    expect(state.modelEffort).toBe(ModelEffort.High);
    expect(state.model).toStrictEqual(ref("other-model"));
  });

  test("a Bot does not seed a Policy or Model after the first message", () => {
    const saved = reduceSessionConfig(start(), { type: "row-saved" }).state;
    const state = observe(saved, {
      bot: bot({ defaultApprovalPolicy: "readonly" }),
      models: modelOptions(ref("other-model"), ref("bot-model")),
    });

    expect(state.approvalPolicy).toBe("edit");
    expect(state.model).toStrictEqual(ref("other-model"));
    expect(state.projectId).toBeUndefined();
    expect(state.computerId).toBe("comp-bot");
  });

  test("a reread of the same row does not undo a Policy pick", () => {
    let state = observe(start(), {
      session: session({ approvalPolicy: "readonly" }),
    });
    ({ state } = reduceSessionConfig(state, {
      policy: "unrestricted",
      type: "policy-picked",
    }));

    state = observe(state, {
      session: session({ approvalPolicy: "readonly" }),
    });

    expect(state.approvalPolicy).toBe("unrestricted");

    state = observe(state, { session: session({ approvalPolicy: "edit" }) });

    expect(state.approvalPolicy).toBe("edit");
  });

  test("an unchanged observation returns the same state", () => {
    const state = observe(start());
    const again = reduceSessionConfig(state, {
      observation: observation(),
      type: "observed",
    });

    expect(again.state).toBe(state);
  });
});
