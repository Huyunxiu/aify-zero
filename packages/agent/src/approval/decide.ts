import type {
  AllowRule,
  ApprovalJudgeEventPayload,
  ApprovalPolicy,
  PersistentAllowRuleScope,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";

import type { ToolCallHookEvent } from "../hooks-manager.js";
import type { ModelGateway } from "../kernel/model-gateway.js";
import type { McpServerOrigin } from "../mcp/runtime.js";
import type { TraceRecorder } from "../trace/index.js";
import { matchesAnyAllowRule, suggestAllowRule } from "./allow-rules.js";
import type { ApprovalClass } from "./classes.js";
import { classifyTool } from "./classes.js";
import { isStaticFastPath } from "./fast-path.js";
import { createApprovalJudge } from "./judge.js";
import type { ToolApprovalDecision, ToolApprovalPattern } from "./pattern.js";
import { evaluateToolApproval } from "./pattern.js";
import { policyRefusal } from "./policy.js";

/** Resolved MCP Server identity bundled for Allow Rule matching and suggestions. */
export type ApprovalServerInfo = {
  readonly name: string;
  readonly identity?: string;
  readonly origin?: McpServerOrigin;
  readonly transportDigest?: string;
};

/**
 * The host's own Tools and rules, behind one seam.
 *
 * The MCP adapter is the current implementation: it classifies its Tools by
 * annotation, supplies server metadata for Allow Rule matching, and answers for
 * its Tools. A host can fill any of these roles without the approval module
 * reading its state.
 */
export type ApprovalAdapter = {
  /** The class of a host-owned Tool, or undefined when the host does not own it. */
  classifyTool?: (toolName: string) => ApprovalClass | undefined;
  /** Owning MCP Server metadata for Allow Rule matching and suggestions. */
  serverInfo?: (toolName: string) => ApprovalServerInfo | undefined;
  /** The host's answer for its own Tool call; undefined abstains. */
  decide?: (
    request: ToolCallHookEvent
  ) => ToolApprovalDecision | Promise<ToolApprovalDecision>;
};

/** What one session's approval pattern is built from. */
export type ApprovalPatternOptions = {
  /** The Approval Policy of the session. */
  policy: ApprovalPolicy;
  /** The host-owned Tools and rules; omitted means built-in Tools only. */
  adapter?: ApprovalAdapter;
  sandbox: Sandbox;
  projectDirs: readonly string[];
  /** Target Computer id of the running session for computer-scoped Allow Rule matching. */
  computerId?: string;
  /** Active Allow Rules for the session, Project, or Bot. */
  allowRules: readonly AllowRule[];
  persistentRuleScope: PersistentAllowRuleScope;
  gateway: ModelGateway;
  resolveJudgeModel: () => ModelRef;
  onJudgeEvent?: (event: ApprovalJudgeEventPayload) => Promise<void> | void;
  trace?: TraceRecorder;
};

/**
 * Compose the approval rules with the session's policy.
 *
 * The order is fixed: `interact` asks, a host refusal stands, `readonly` refuses
 * mutate/exec, `unrestricted` allows, then the static fast path, Allow Rules, the
 * `edit` ask, and the `auto` judge. Any failure inside this function returns an
 * ask; otherwise the caller would treat a throw as no opinion and run the call.
 */
export function createApprovalPattern(
  input: ApprovalPatternOptions
): ToolApprovalPattern {
  const judge = createApprovalJudge({
    gateway: input.gateway,
    resolveJudgeModel: input.resolveJudgeModel,
    projectDirs: input.projectDirs,
    sandboxDescription: input.sandbox.describe().backend,
    ...(input.onJudgeEvent ? { onJudgeEvent: input.onJudgeEvent } : {}),
    ...(input.trace ? { trace: input.trace } : {}),
  });

  const resolveClass = (toolName: string): ApprovalClass =>
    input.adapter?.classifyTool?.(toolName) ?? classifyTool(toolName);

  return async (request) => {
    try {
      const toolClass = resolveClass(request.toolName);
      if (toolClass === "interact") {
        return { decision: "ask" };
      }

      // The host side can throw: `evaluateToolApproval` treats a throw as no
      // opinion, so a bad rule does not stop the Turn.
      const host = await evaluateToolApproval(input.adapter?.decide, request);
      if (host?.decision === "deny") {
        return host;
      }

      const server = input.adapter?.serverInfo?.(request.toolName);
      const matchTarget = {
        toolName: request.toolName,
        input: request.input,
        ...(input.computerId === undefined
          ? {}
          : { computerId: input.computerId }),
        ...(server === undefined ? {} : { mcpServerName: server.name }),
        ...(server?.identity === undefined
          ? {}
          : { mcpServerIdentity: server.identity }),
        ...(server?.origin === undefined
          ? {}
          : { mcpServerOrigin: server.origin }),
        ...(server?.transportDigest === undefined
          ? {}
          : { mcpTransportDigest: server.transportDigest }),
      };
      const computeSuggestion = () =>
        suggestAllowRule(
          { toolName: request.toolName, input: request.input },
          {
            persistentScope: input.persistentRuleScope,
            sandbox: input.sandbox,
            ...(input.computerId === undefined
              ? {}
              : { computerId: input.computerId }),
            ...(server === undefined ? {} : { mcpServerName: server.name }),
            ...(server?.identity === undefined
              ? {}
              : { mcpServerIdentity: server.identity }),
            ...(server?.transportDigest === undefined
              ? {}
              : { mcpTransportDigest: server.transportDigest }),
          }
        );

      if (input.policy === "readonly") {
        const readonlyVerdict = policyRefusal("readonly", toolClass);
        if (readonlyVerdict?.decision === "deny") {
          return readonlyVerdict;
        }
        if (
          await matchesAnyAllowRule(
            input.allowRules,
            matchTarget,
            input.sandbox
          )
        ) {
          return { decision: "allow" };
        }
        if (host?.decision === "ask") {
          const suggestion = await computeSuggestion();
          return {
            decision: "ask",
            ...(suggestion ? { descriptor: { suggestion } } : {}),
          };
        }
        return host;
      }

      if (input.policy === "unrestricted") {
        return { decision: "allow" };
      }

      if (
        await isStaticFastPath(request, toolClass, {
          projectDirs: input.projectDirs,
          sandbox: input.sandbox,
        })
      ) {
        return { decision: "allow" };
      }

      if (
        await matchesAnyAllowRule(input.allowRules, matchTarget, input.sandbox)
      ) {
        return { decision: "allow" };
      }

      if (host?.decision === "allow") {
        return host;
      }

      const suggestion = await computeSuggestion();

      if (input.policy === "edit") {
        return {
          decision: "ask",
          ...(suggestion ? { descriptor: { suggestion } } : {}),
        };
      }

      // `auto` sends calls outside the fast path and Allow Rules to the Approval Judge.
      return await judge(request, suggestion);
    } catch (error) {
      logger.warn("[tool-approval] approval engine failed", error);
      return {
        decision: "ask",
        reason: "The approval engine failed, so this call needs your review.",
      };
    }
  };
}
