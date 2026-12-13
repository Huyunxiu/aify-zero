import type {
  ApprovalOutcome,
  ApprovalRequestDescriptor,
  PersistentAllowRuleScope,
} from "@workspace/agent-client";
import { isAllShellRule } from "@workspace/agent-client";
import type { TFunction } from "i18next";
import { AlertTriangleIcon, CheckIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../components/button";
import { Input } from "../components/input";
import { describeAllowRule } from "../lib/allow-rule-label";
import type { ToolApprovalAnswer } from "./chain-of-turn";

export type ApprovalActionsProps = {
  approved?: boolean;
  outcome?: ApprovalOutcome;
  requestReason?: string;
  descriptor?: ApprovalRequestDescriptor;
  disabled?: boolean;
  compact?: boolean;
  onRespond: (approved: boolean, answer?: ToolApprovalAnswer) => void;
};

/**
 * One **Approval Action**: the action the Operator chose, and what it needs.
 *
 * The persistent action carries its scope in the type, so no caller can send
 * one without a scope and no guard has to check it.
 */
export type ApprovalActionRequest =
  | { action: "approve-once" }
  | { action: "approve-session-rule" }
  | {
      action: "approve-persistent-rule";
      persistentScope: PersistentAllowRuleScope;
    }
  | { action: "deny"; reason?: string };

/** What one Approval Action sends: the decision, and what it carries. */
export type ApprovalReply = {
  approved: boolean;
  answer?: ToolApprovalAnswer;
};

/**
 * The reply one Approval Action sends.
 *
 * The server accepts the scope this reply names, so a session grant sent as a
 * persistent one would save at Project or Bot width.
 *
 * @param request - The action, and its scope or guidance.
 * @returns The decision, and what it carries.
 */
export function approvalReply(request: ApprovalActionRequest): ApprovalReply {
  switch (request.action) {
    case "approve-once": {
      return { approved: true };
    }
    case "approve-session-rule": {
      return { approved: true, answer: { allowRuleScope: "session" } };
    }
    case "approve-persistent-rule": {
      return {
        approved: true,
        answer: { allowRuleScope: request.persistentScope },
      };
    }
    case "deny": {
      const reason = request.reason?.trim() ?? "";
      return {
        approved: false,
        ...(reason.length > 0 ? { answer: { reason } } : {}),
      };
    }
    default: {
      const _exhaustive: never = request;
      throw new Error(`Unsupported Approval Action: ${String(_exhaustive)}`);
    }
  }
}

/**
 * The copy of the persistent "always allow" action in one scope.
 *
 * @param t - The translation function.
 * @param scope - The scope the rule persists to.
 * @param namedLabel - The rule name, when the action names the rule.
 * @param subject - The call, when the action does not name the rule.
 * @returns The button text.
 */
function persistentActionCopy(
  t: TFunction,
  scope: PersistentAllowRuleScope,
  namedLabel: string | undefined,
  subject: string
): string {
  if (namedLabel === undefined) {
    return scope === "project"
      ? t("approvalActions.alwaysAllowProject", { subject })
      : t("approvalActions.alwaysAllowBot", { subject });
  }
  return scope === "project"
    ? t("approvalActions.alwaysAllowNamedProject", { label: namedLabel })
    : t("approvalActions.alwaysAllowNamedBot", { label: namedLabel });
}

/**
 * Renders the four operator actions for a held tool approval request:
 * approve once, always allow in session, always allow in project or Bot,
 * and deny with optional guidance text.
 */
export function ApprovalActions({
  approved,
  outcome,
  requestReason,
  descriptor,
  disabled = false,
  compact = false,
  onRespond,
}: ApprovalActionsProps) {
  const { t } = useTranslation();
  const [denying, setDenying] = useState(false);
  const [guidance, setGuidance] = useState("");
  const size = compact ? "xs" : "sm";
  // All-shell trust is never a card action. The descriptor reader also drops
  // it, but the card does not offer it even when a caller skips the reader.
  const suggestion =
    descriptor?.suggestion !== undefined &&
    !isAllShellRule(descriptor.suggestion.rule)
      ? descriptor.suggestion
      : undefined;
  const rule = suggestion?.rule;
  const command = rule?.kind === "command" ? rule : undefined;
  const namedLabel =
    rule === undefined || rule.kind === "command"
      ? undefined
      : describeAllowRule(rule, t).label;
  const exactCommand = t("approvalActions.exactCommand");

  // The card passes the public two-argument callback, so one adapter turns the
  // action into that pair.
  const respond = (request: ApprovalActionRequest) => {
    const reply = approvalReply(request);
    onRespond(reply.approved, reply.answer);
  };

  const submitDeny = () => {
    respond({ action: "deny", reason: guidance });
    setDenying(false);
    setGuidance("");
  };

  if (approved !== undefined) {
    const scopeLabel =
      approved && outcome?.allowRuleScope
        ? t(`approvalActions.scope.${outcome.allowRuleScope}`)
        : undefined;

    return (
      <div className="inline-flex items-center gap-1.5 font-medium text-xs text-muted-foreground">
        {approved ? (
          <CheckIcon aria-hidden className="size-3.5 text-success" />
        ) : (
          <XIcon aria-hidden className="size-3.5 text-destructive" />
        )}
        <span>
          {approved
            ? t("approvalActions.approved")
            : t("approvalActions.denied")}
          {scopeLabel ? ` · ${scopeLabel}` : null}
        </span>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-2">
      {requestReason ? (
        <div
          className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-foreground text-xs"
          role="note"
        >
          <AlertTriangleIcon
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0 text-warning"
          />
          <span className="min-w-0 break-words">{requestReason}</span>
        </div>
      ) : null}

      {descriptor?.judgeEscalation === "circuit-breaker" ? (
        <p className="text-warning text-xs" role="note">
          {t("approvalActions.escalation.circuitBreaker")}
        </p>
      ) : null}

      {command ? (
        <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-muted/40 px-2.5 py-1.5 font-mono text-xs">
          {command.command}
        </pre>
      ) : null}

      {command ? (
        <p className="break-words text-muted-foreground text-xs">
          {t("approvalActions.runsIn", { cwd: command.cwd })}
        </p>
      ) : null}

      {denying ? (
        <form
          className="flex w-full flex-wrap items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            submitDeny();
          }}
        >
          <Input
            aria-label={t("approvalActions.denyPlaceholder")}
            className="h-7 min-w-44 flex-1 text-xs"
            disabled={disabled}
            onChange={(event) => setGuidance(event.target.value)}
            placeholder={t("approvalActions.denyPlaceholder")}
            value={guidance}
          />
          <Button
            disabled={disabled}
            size={size}
            type="submit"
            variant="destructive"
          >
            {t("approvalActions.deny")}
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              setDenying(false);
              setGuidance("");
            }}
            size={size}
            type="button"
            variant="ghost"
          >
            {t("approvalActions.cancel")}
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            disabled={disabled}
            onClick={() => respond({ action: "approve-once" })}
            size={size}
            type="button"
          >
            {t("approvalActions.approveOnce")}
          </Button>
          {suggestion ? (
            <>
              <Button
                disabled={disabled}
                onClick={() => respond({ action: "approve-session-rule" })}
                size={size}
                type="button"
                variant="secondary"
              >
                {namedLabel === undefined
                  ? t("approvalActions.alwaysAllowSession", {
                      subject: exactCommand,
                    })
                  : t("approvalActions.alwaysAllowNamedSession", {
                      label: namedLabel,
                    })}
              </Button>
              <Button
                disabled={disabled}
                onClick={() =>
                  respond({
                    action: "approve-persistent-rule",
                    persistentScope: suggestion.persistentScope,
                  })
                }
                size={size}
                type="button"
                variant="secondary"
              >
                {persistentActionCopy(
                  t,
                  suggestion.persistentScope,
                  namedLabel,
                  exactCommand
                )}
              </Button>
            </>
          ) : null}
          <Button
            disabled={disabled}
            onClick={() => setDenying(true)}
            size={size}
            type="button"
            variant="outline"
          >
            {t("approvalActions.deny")}
          </Button>
        </div>
      )}
    </div>
  );
}
