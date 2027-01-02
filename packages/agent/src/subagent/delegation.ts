import { DELEGATED_BOT_ROLE_PREFIX } from "@workspace/agent-client";
import type { AgentTurn, ApprovalPolicy } from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";

import type { SessionHostConfig, SessionModel } from "../agent-factory";
import type { Agent } from "../agents";
import type { NoticeWriter } from "../inbox/notice-writer";
import type { SteeringSignal } from "../inbox/steering";
import type { JobRegistry } from "../jobs/registry";
import type { AgentStore } from "../storage";
import type { AgentToolSet } from "../types";

/**
 * The Subagent type a Delegated Bot child is recorded as.
 *
 * The row still keeps a type because every Subagent row has one, and a reader of
 * the activity list knows that this child ran a Bot rather than a built-in role.
 */
export const DELEGATED_BOT_SUBAGENT_TYPE = "bot";

/** One custom Bot that a session is allowed to start as a Delegated Bot. */
export type DelegatableBot = {
  id: string;
  name: string;
  description: string;
  /** Optional default Computer configured on this Bot for project-less runs. */
  defaultComputerId?: string | null;
};

/** The facts a Delegated Bot's host must not exceed. */
export type SubagentHostRequest = {
  /** The child session that will hold the transcript. */
  childSessionId: string;
  /** The parent session that owns the child, used to inherit session Allow Rules. */
  parentSessionId?: string;
  /** The target Bot to run as. */
  botId: string;
  /** The parent run's model, used when the target Bot names none of its own. */
  fallbackModel: ModelRef;
  fallbackEffort?: ModelEffort;
  /** The parent session's Bot; its Delegation policy allowed `botId`. */
  parentBotId?: string;
  /** The parent session's Project, which becomes the child's primary directory. */
  projectId?: string;
  /** The parent run's Approval Policy: the child may make it stricter, never looser. */
  parentApprovalPolicy: ApprovalPolicy;
};

/** What the host resolved for one Delegated Bot run. */
export type SubagentHostResolution = {
  host: SessionHostConfig;
  /** The model the child run starts with. */
  model: SessionModel;
  /** The effective Approval Policy of the child run, already clamped. */
  approvalPolicy: ApprovalPolicy;
  /** The target Bot's display name, for Activity rows and Completion Notices. */
  botName: string;
  /** The target Bot's avatar file name; null falls back to the name's initial. */
  botAvatarPath: string | null;
};

/**
 * Everything the composition root needs to build one Delegated Bot run.
 *
 * The supervisor gathers these facts; the host supplies the builder. The
 * supervisor must not import the composition root: the composition root imports
 * the built-in extensions, and those register the delegation tools, so the import
 * would close a cycle.
 */
export type DelegatedAgentInput = {
  host: SessionHostConfig;
  model: SessionModel;
  /** The effective policy, already clamped to the parent's floor. */
  approvalPolicy: ApprovalPolicy;
  sessionId: string;
  name: string;
  turns: AgentTurn<AgentToolSet>[];
  store: AgentStore;
  isCurrentRun: (streamId: string) => boolean;
  jobs?: JobRegistry;
  steering?: SteeringSignal;
  notices?: NoticeWriter;
};

/** Build one Delegated Bot run through the single composition root. */
export type DelegatedAgentBuilder = (
  input: DelegatedAgentInput
) => Promise<Agent>;

/**
 * The word a reader sees for the kind of helper that ran.
 *
 * One renderer, because the completion notice, `list-agents`, and the result of
 * `create-subagent` all name the same thing: a built-in type, or the Bot that
 * ran.
 */
export function describeSubagentRole(input: {
  subagentType?: string | undefined;
  delegateBot?: { name: string } | undefined;
}): string {
  if (input.delegateBot !== undefined) {
    return `${DELEGATED_BOT_ROLE_PREFIX}${input.delegateBot.name}`;
  }

  return input.subagentType ?? "subagent";
}
