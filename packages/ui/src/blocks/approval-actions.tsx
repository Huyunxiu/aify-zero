import type {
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
  requestReason?: string;
  descriptor?: ApprovalRequestDescriptor;
  disabled?: boolean;
  compact?: boolean;
  onRespond: (approved: boolean, answer?: ToolApprovalAnswer) => void;
};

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

  const submitDeny = () => {
    const trimmed = guidance.trim();
    setDenying(false);
    setGuidance("");
    onRespond(false, trimmed.length > 0 ? { reason: trimmed } : undefined);
  };

  if (approved !== undefined) {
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
            onClick={() => onRespond(true)}
            size={size}
            type="button"
          >
            {t("approvalActions.approveOnce")}
          </Button>
          {suggestion ? (
            <>
              <Button
                disabled={disabled}
                onClick={() => onRespond(true, { allowRuleScope: "session" })}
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
                  onRespond(true, {
                    allowRuleScope: suggestion.persistentScope,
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
