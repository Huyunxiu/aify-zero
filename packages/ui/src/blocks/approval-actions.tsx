import type { ApprovalRequestDescriptor } from "@workspace/agent-client";
import { AlertTriangleIcon, CheckIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../components/button";
import { Input } from "../components/input";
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
  const suggestion = descriptor?.suggestion;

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
                {t("approvalActions.alwaysAllowSession", {
                  label: suggestion.label,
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
                {suggestion.persistentScope === "project"
                  ? t("approvalActions.alwaysAllowProject", {
                      label: suggestion.label,
                    })
                  : t("approvalActions.alwaysAllowBot", {
                      label: suggestion.label,
                    })}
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
