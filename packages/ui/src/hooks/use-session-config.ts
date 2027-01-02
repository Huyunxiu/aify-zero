import { LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import type { ApprovalPolicy } from "@workspace/agent-client";
import { LOCAL_STORAGE_KEYS, ModelEffort } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";
import * as React from "react";

import { assertNever } from "../lib/assert-never";
import type { ModelOption } from "../lib/models";
import { parseModelRef } from "../lib/models";
import {
  initialSessionConfig,
  reduceSessionConfig,
} from "../lib/session/session-config";
import type {
  SessionConfigBot,
  SessionConfigEffect,
  SessionConfigEvent,
  SessionConfigObservation,
  SessionConfigProject,
  SessionConfigSession,
  SessionConfigState,
} from "../lib/session/session-config";
import { client, queryClient } from "../lib/transport/orpc";

export type UseSessionConfigOptions = {
  bot: SessionConfigBot | null | undefined;
  botId: string;
  defaultModel: ModelRef | null | undefined;
  initialProjectId: string | undefined;
  models: readonly ModelOption[];
  projects?: readonly SessionConfigProject[];
  rowReady: boolean;
  session: SessionConfigSession | null | undefined;
  sessionId: string | undefined;
  sessionKey: string;
  settingsReady: boolean;
};

export type UseSessionConfigResult = {
  config: SessionConfigState;
  markRowSaved: () => void;
  pickComputer: (computerId: string) => void;
  pickEffort: (effort: ModelEffort) => void;
  pickModel: (model: ModelRef) => void;
  pickPolicy: (policy: ApprovalPolicy) => void;
  pickProject: (projectId: string | undefined) => void;
};

const readStoredEffort = (): ModelEffort | undefined => {
  const stored = localStorage.getItem(LOCAL_STORAGE_KEYS.MODEL_EFFORT);

  return Object.values(ModelEffort).find((effort) => effort === stored);
};

const readStoredModel = (): ModelRef | undefined =>
  parseModelRef(localStorage.getItem(LOCAL_STORAGE_KEYS.MODEL_ID));

/**
 * Thin React binding over {@link reduceSessionConfig}.
 *
 * The reducer owns the rules; this hook holds the state, executes its effects,
 * and gives the view one event for each reader action.
 */
export function useSessionConfig({
  bot,
  botId,
  defaultModel,
  initialProjectId,
  models,
  projects,
  rowReady,
  session,
  sessionId,
  sessionKey,
  settingsReady,
}: UseSessionConfigOptions): UseSessionConfigResult {
  const [config, setConfig] = React.useState<SessionConfigState>(() =>
    initialSessionConfig({
      initialProjectId,
      sessionId,
      sessionKey,
      storedEffort: readStoredEffort(),
      storedModel: readStoredModel(),
    })
  );
  const configRef = React.useRef(config);
  configRef.current = config;

  const runEffect = React.useCallback((effect: SessionConfigEffect): void => {
    switch (effect.type) {
      case "persist-model": {
        localStorage.setItem(
          LOCAL_STORAGE_KEYS.MODEL_ID,
          JSON.stringify(effect.model)
        );
        return;
      }
      case "persist-effort": {
        localStorage.setItem(LOCAL_STORAGE_KEYS.MODEL_EFFORT, effect.effort);
        return;
      }
      case "save-approval-policy": {
        void client.session
          .setApprovalPolicy({
            approvalPolicy: effect.policy,
            sessionId: effect.sessionId,
          })
          .then(() =>
            // The home route does not enable the session query, so the local state
            // already holds the reader's choice; the next mount takes the row.
            queryClient.invalidateQueries({
              queryKey: ["getSession", configRef.current.sessionId],
            })
          )
          .catch((error: unknown) => {
            logger.warn("[approval-policy] failed to save the policy", error);
          });
        break;
      }
      default: {
        assertNever(effect);
      }
    }
  }, []);

  const dispatch = React.useCallback(
    (event: SessionConfigEvent): void => {
      const { effects, state } = reduceSessionConfig(configRef.current, event);
      configRef.current = state;
      setConfig(state);

      for (const effect of effects) {
        runEffect(effect);
      }
    },
    [runEffect]
  );

  const observation = React.useMemo<SessionConfigObservation>(
    () => ({
      bot,
      botId,
      defaultModel,
      models,
      ...(projects === undefined ? {} : { projects }),
      rowReady,
      session,
      sessionId,
      settingsReady,
    }),
    [
      bot,
      botId,
      defaultModel,
      models,
      projects,
      rowReady,
      session,
      sessionId,
      settingsReady,
    ]
  );

  React.useEffect(() => {
    dispatch({ observation, type: "observed" });
  }, [dispatch, observation]);

  const markRowSaved = React.useCallback(
    () => dispatch({ type: "row-saved" }),
    [dispatch]
  );
  const pickComputer = React.useCallback(
    (computerId: string) => dispatch({ computerId, type: "computer-picked" }),
    [dispatch]
  );
  const pickEffort = React.useCallback(
    (effort: ModelEffort) => dispatch({ effort, type: "effort-picked" }),
    [dispatch]
  );
  const pickModel = React.useCallback(
    (model: ModelRef) => dispatch({ model, type: "model-picked" }),
    [dispatch]
  );
  const pickPolicy = React.useCallback(
    (policy: ApprovalPolicy) => dispatch({ policy, type: "policy-picked" }),
    [dispatch]
  );
  const pickProject = React.useCallback(
    (projectId: string | undefined) => {
      const selectedProject =
        projectId === undefined
          ? undefined
          : projects?.find((item) => item.id === projectId);
      const freshBot = bot?.id === botId ? bot : undefined;
      dispatch({
        ...(freshBot === undefined
          ? {}
          : { botDefaultComputerId: freshBot.defaultComputerId }),
        ...(selectedProject === undefined
          ? {}
          : {
              projectComputerId:
                selectedProject.computerId ?? LOCAL_COMPUTER_ID,
            }),
        projectId,
        type: "project-picked",
      });
    },
    [bot, botId, dispatch, projects]
  );

  return {
    config,
    markRowSaved,
    pickComputer,
    pickEffort,
    pickModel,
    pickPolicy,
    pickProject,
  };
}
