import type { ApprovalPolicy } from "@workspace/agent-client";
import {
  APPROVAL_POLICIES,
  DEFAULT_APPROVAL_POLICY,
  LOCAL_COMPUTER_ID,
  resolveTargetComputerId,
} from "@workspace/agent-client";
import { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";

import { assertNever } from "../assert-never";
import type { ModelOption } from "../models";
import { sameModel } from "../models";

/** The session row fields that the session configuration reads. */
export type SessionConfigSession = {
  approvalPolicy: ApprovalPolicy;
  computerId?: string;
  projectId: string | null;
};

/** The Bot fields that supply a new session's first values. */
export type SessionConfigBot = {
  defaultApprovalPolicy: ApprovalPolicy;
  defaultComputerId: string | null;
  defaultEffort: ModelEffort | null;
  defaultModel: ModelRef | null;
  id: string;
};

/** The Project fields that supply a session's locked Computer. */
export type SessionConfigProject = {
  computerId?: string;
  id: string;
};

/** What the page knows about the session and its Bot at one moment. */
export type SessionConfigObservation = {
  bot: SessionConfigBot | null | undefined;
  /** The Bot that the session uses; a Bot with another id is stale. */
  botId: string;
  defaultModel: ModelRef | null | undefined;
  models: readonly ModelOption[];
  /** Known Projects used to lock computerId whenever a Project is selected. */
  projects?: readonly SessionConfigProject[];
  /** Whether the session row query has settled. */
  rowReady: boolean;
  session: SessionConfigSession | null | undefined;
  /** The route id, or `undefined` for the draft on the home route. */
  sessionId: string | undefined;
  /** Whether the provider list has settled. */
  settingsReady: boolean;
};

export type SessionConfigState = {
  approvalPolicy: ApprovalPolicy;
  botMissingModel: ModelRef | undefined;
  /** Target Computer id for this session (locked to Project when attached, or to row once saved). */
  computerId: string;
  /** Whether the reader explicitly picked a Computer on a project-less draft. */
  computerPicked: boolean;
  model: ModelRef | undefined;
  modelEffort: ModelEffort;
  /** Whether the reader picked the Model or its effort. */
  modelPicked: boolean;
  /** Whether the Bot's Model seed has settled, including "no default Model". */
  modelSeedSettled: boolean;
  /** Whether the reader, the Bot, or the session row decided the Approval Policy. */
  policyPicked: boolean;
  projectId: string | undefined;
  /** Whether the reader, the initial route, or the session row decided the Project. */
  projectPicked: boolean;
  /** The last Approval Policy that the session row gave; `undefined` before the first row. */
  rowApprovalPolicy: ApprovalPolicy | undefined;
  /** The route id, or `undefined` for the draft on the home route. */
  sessionId: string | undefined;
  /** The id that the first message will store. */
  sessionKey: string;
  /** Whether the first message has stored the session row. */
  sessionRowSaved: boolean;
};

export type SessionConfigEvent =
  | { type: "observed"; observation: SessionConfigObservation }
  | { type: "model-picked"; model: ModelRef }
  | { type: "effort-picked"; effort: ModelEffort }
  | {
      type: "project-picked";
      projectId: string | undefined;
      projectComputerId?: string;
      botDefaultComputerId?: string | null;
    }
  | { type: "computer-picked"; computerId: string }
  | { type: "policy-picked"; policy: ApprovalPolicy }
  | { type: "row-saved" };

export type SessionConfigEffect =
  | { type: "save-approval-policy"; sessionId: string; policy: ApprovalPolicy }
  | { type: "persist-model"; model: ModelRef }
  | { type: "persist-effort"; effort: ModelEffort };

const containsModel = (
  models: readonly ModelOption[],
  ref: ModelRef | null
): boolean =>
  ref !== null && models.some((option) => sameModel(option.ref, ref));

const sameModelRef = (
  left: ModelRef | undefined,
  right: ModelRef | undefined
): boolean => left === right || sameModel(left, right);

const sameConfig = (
  left: SessionConfigState,
  right: SessionConfigState
): boolean =>
  left.approvalPolicy === right.approvalPolicy &&
  sameModelRef(left.botMissingModel, right.botMissingModel) &&
  left.computerId === right.computerId &&
  left.computerPicked === right.computerPicked &&
  sameModelRef(left.model, right.model) &&
  left.modelEffort === right.modelEffort &&
  left.modelPicked === right.modelPicked &&
  left.modelSeedSettled === right.modelSeedSettled &&
  left.policyPicked === right.policyPicked &&
  left.projectId === right.projectId &&
  left.projectPicked === right.projectPicked &&
  left.rowApprovalPolicy === right.rowApprovalPolicy &&
  left.sessionId === right.sessionId &&
  left.sessionKey === right.sessionKey &&
  left.sessionRowSaved === right.sessionRowSaved;

/**
 * The values a session starts with, before any Bot or row arrives.
 *
 * The page keeps the Model and its effort between sessions (`localStorage`), so
 * they are the initial values here. The Approval Policy starts at the built-in
 * default; the Bot or the session row replaces it.
 */
export function initialSessionConfig(input: {
  initialProjectId: string | undefined;
  sessionId: string | undefined;
  sessionKey: string;
  storedEffort: ModelEffort | undefined;
  storedModel: ModelRef | undefined;
}): SessionConfigState {
  return {
    approvalPolicy: DEFAULT_APPROVAL_POLICY,
    botMissingModel: undefined,
    computerId: LOCAL_COMPUTER_ID,
    computerPicked: false,
    model: input.storedModel,
    modelEffort: input.storedEffort ?? ModelEffort.Default,
    modelPicked: false,
    modelSeedSettled: false,
    policyPicked: false,
    projectId: input.initialProjectId,
    projectPicked: input.initialProjectId !== undefined,
    rowApprovalPolicy: undefined,
    sessionId: input.sessionId,
    sessionKey: input.sessionKey,
    sessionRowSaved: false,
  };
}

/**
 * Moves the session configuration one step.
 *
 * The session row owns the Project and the Approval Policy once it exists; the
 * Bot supplies them for a new session. The Bot seeds the Model of a new session
 * only: a saved session keeps the page's Model. A value that the reader picked
 * stays picked. A write to the session row waits until the row exists; before
 * that, the first message carries the Approval Policy.
 */
export function reduceSessionConfig(
  state: SessionConfigState,
  event: SessionConfigEvent
): { effects: readonly SessionConfigEffect[]; state: SessionConfigState } {
  switch (event.type) {
    case "observed": {
      return { effects: [], state: observe(state, event.observation) };
    }
    case "model-picked": {
      return {
        effects: [{ model: event.model, type: "persist-model" }],
        state: {
          ...state,
          botMissingModel: undefined,
          model: event.model,
          modelPicked: true,
        },
      };
    }
    case "effort-picked": {
      return {
        effects: [{ effort: event.effort, type: "persist-effort" }],
        state: {
          ...state,
          botMissingModel: undefined,
          modelEffort: event.effort,
          modelPicked: true,
        },
      };
    }
    case "project-picked": {
      const nextComputerId =
        event.projectId !== undefined
          ? (event.projectComputerId ?? state.computerId)
          : resolveTargetComputerId({
              botDefaultComputerId: event.botDefaultComputerId ?? null,
            });
      return {
        effects: [],
        state: {
          ...state,
          computerId: nextComputerId,
          computerPicked: false,
          projectId: event.projectId,
          projectPicked: true,
        },
      };
    }
    case "computer-picked": {
      return {
        effects: [],
        state: {
          ...state,
          computerId: event.computerId,
          computerPicked: true,
        },
      };
    }
    case "policy-picked": {
      const sessionId =
        state.sessionId ??
        (state.sessionRowSaved ? state.sessionKey : undefined);
      return {
        effects:
          sessionId === undefined
            ? []
            : [
                {
                  policy: event.policy,
                  sessionId,
                  type: "save-approval-policy",
                },
              ],
        state: {
          ...state,
          approvalPolicy: event.policy,
          policyPicked: true,
        },
      };
    }
    case "row-saved": {
      return { effects: [], state: { ...state, sessionRowSaved: true } };
    }
    default: {
      return assertNever(event);
    }
  }
}

const observe = (
  state: SessionConfigState,
  observation: SessionConfigObservation
): SessionConfigState => {
  const next: SessionConfigState = { ...state };
  const session = observation.session ?? undefined;
  const bot = observation.bot ?? undefined;
  const freshBot =
    bot !== undefined && bot.id === observation.botId ? bot : undefined;
  const hasModel = (candidate: SessionConfigBot | undefined): boolean =>
    candidate !== undefined &&
    candidate.defaultModel !== null &&
    containsModel(observation.models, candidate.defaultModel);

  if (session !== undefined) {
    // The row wins when its value changes. A reread of the same row must not
    // undo a pick that is still being written.
    if (
      APPROVAL_POLICIES.includes(session.approvalPolicy) &&
      state.rowApprovalPolicy !== session.approvalPolicy
    ) {
      next.approvalPolicy = session.approvalPolicy;
      next.rowApprovalPolicy = session.approvalPolicy;
    }
    next.policyPicked = true;
    next.projectId = session.projectId ?? undefined;
    next.projectPicked = true;
    next.computerId = session.computerId ?? LOCAL_COMPUTER_ID;
    next.computerPicked = true;
  } else if (observation.rowReady && freshBot !== undefined) {
    if (!next.projectPicked) {
      next.projectId = undefined;
      next.projectPicked = true;
    }

    const selectedProject =
      next.projectId === undefined
        ? undefined
        : observation.projects?.find((item) => item.id === next.projectId);
    if (selectedProject !== undefined) {
      next.computerId = selectedProject.computerId ?? LOCAL_COMPUTER_ID;
    } else if (!next.computerPicked) {
      next.computerId = resolveTargetComputerId({
        botDefaultComputerId: freshBot.defaultComputerId,
      });
    }

    if (!next.policyPicked && !next.sessionRowSaved) {
      next.approvalPolicy = freshBot.defaultApprovalPolicy;
      next.policyPicked = true;
    }

    if (
      !next.modelPicked &&
      !next.sessionRowSaved &&
      !next.modelSeedSettled &&
      observation.settingsReady
    ) {
      const { defaultModel } = freshBot;
      if (defaultModel === null) {
        next.modelSeedSettled = true;
      } else if (hasModel(freshBot)) {
        next.model = defaultModel;
        if (freshBot.defaultEffort !== null) {
          next.modelEffort = freshBot.defaultEffort;
        }
        next.modelSeedSettled = true;
      } else {
        next.model = undefined;
      }
    }
  }

  // A stale Bot cannot seed, but its missing default Model still blocks the
  // fallback, as it did before the extraction.
  next.botMissingModel =
    bot !== undefined &&
    bot.defaultModel !== null &&
    !next.modelPicked &&
    observation.settingsReady &&
    !hasModel(bot)
      ? bot.defaultModel
      : undefined;

  next.sessionId = observation.sessionId;

  if (shouldFallback(next, observation, session !== undefined)) {
    const preferred = observation.defaultModel;
    const fallback = observation.models.find((option) =>
      sameModel(option.ref, preferred ?? undefined)
    );
    next.model = fallback?.ref ?? observation.models[0]!.ref;
  }

  return sameConfig(state, next) ? state : next;
};

/**
 * Whether the page has to replace a Model that its list no longer holds.
 *
 * A missing Bot default is a warning, not a reason to pick another Model: the
 * reader has to choose one, or the Bot settings have to change.
 */
const shouldFallback = (
  state: SessionConfigState,
  observation: SessionConfigObservation,
  hasSession: boolean
): boolean => {
  if (
    state.botMissingModel !== undefined ||
    !observation.rowReady ||
    observation.models.length === 0 ||
    observation.models.some((option) => sameModel(option.ref, state.model))
  ) {
    return false;
  }

  return (
    hasSession ||
    state.sessionRowSaved ||
    state.modelPicked ||
    state.modelSeedSettled
  );
};
