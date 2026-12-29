/**
 * The `Subagent Approval Bar`: the approval strip above the Background Dock.
 *
 * A Subagent that waits on a Tool decision writes no message and sends no
 * notice, so nothing in the conversation says it is blocked. This bar puts the
 * blocked decision where the reader already looks: one Approval Card, one
 * decision at a time, with a pager when several wait and Later to fold it away.
 */
import type {
  BackgroundSubagentItem,
  SubagentPendingApproval,
} from "@workspace/agent-client";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
} from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { cn } from "../../lib/utils";
import {
  APPROVAL_CARD_SURFACE,
  ApprovalCard,
  approvalPayloadFromText,
  formatApprovalToolName,
} from "../approval/approval-card";
import { BotAvatar } from "../bots/bot-avatar";
import type { ToolApprovalAnswer } from "../transcript/chain-of-turn";
import { useBackgroundActivity } from "./context";

/** One icon control in the bar: Later in the head, Show in the folded line. */
const BAR_ICON_BUTTON =
  "grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground";

/** One Subagent and one decision it waits on. */
type WaitingApproval = {
  readonly item: BackgroundSubagentItem;
  readonly approval: SubagentPendingApproval;
};

/** Every decision the Subagents of this session wait on, in list order. */
function listWaitingApprovals(
  items: readonly BackgroundSubagentItem[]
): WaitingApproval[] {
  return items.flatMap((item) =>
    (item.pendingApprovals ?? []).map((approval) => ({ approval, item }))
  );
}

export function SubagentApprovalBar() {
  const { t } = useTranslation();
  const { activities, controls, selectSubagent } = useBackgroundActivity();
  const waiting = listWaitingApprovals(activities?.subagents ?? []);
  const [index, setIndex] = React.useState(0);
  const [folded, setFolded] = React.useState(false);

  if (waiting.length === 0) {
    return null;
  }

  const position = Math.min(index, waiting.length - 1);
  const current = waiting[position];

  if (current === undefined) {
    return null;
  }

  if (folded) {
    return (
      <section
        aria-label={t("backgroundActivity.approval.title")}
        className={APPROVAL_CARD_SURFACE}
      >
        <button
          className="group flex min-h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-start"
          onClick={() => setFolded(false)}
          title={t("backgroundActivity.approval.show")}
          type="button"
        >
          <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
            {t("backgroundActivity.approval.waiting", {
              count: waiting.length,
            })}
          </span>
          <span
            aria-hidden
            className={cn(
              BAR_ICON_BUTTON,
              "group-hover:bg-accent group-hover:text-accent-foreground"
            )}
          >
            <ChevronDownIcon className="size-3.5" />
          </span>
          <span className="sr-only">
            {t("backgroundActivity.approval.show")}
          </span>
        </button>
      </section>
    );
  }

  const { item, approval } = current;
  const pending = controls.pending.has(`approval:${approval.approvalId}`);
  const identity = item.delegateBot;
  const many = waiting.length > 1;

  const respond = (approved: boolean, answer?: ToolApprovalAnswer) => {
    void controls.respondSubagentApproval({
      approvalId: approval.approvalId,
      approved,
      subagentSessionId: item.sessionId,
      ...(answer?.reason === undefined ? {} : { reason: answer.reason }),
      ...(answer?.allowRuleScope === undefined
        ? {}
        : { allowRuleScope: answer.allowRuleScope }),
    });
  };

  const payload = approvalPayloadFromText(
    approval.descriptor,
    {
      text: approval.inputText,
      truncated: approval.inputTruncated === true,
    },
    t
  );

  return (
    <section
      aria-label={t("backgroundActivity.approval.title")}
      className={APPROVAL_CARD_SURFACE}
    >
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-2 px-1.5">
        <button
          className="flex min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-md text-left"
          onClick={() => selectSubagent(item.sessionId)}
          type="button"
        >
          {identity === undefined ? (
            <BotIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : (
            <BotAvatar
              avatarPath={identity.avatarPath}
              botId={identity.id}
              name={identity.name}
              size="xs"
            />
          )}
          <span className="truncate text-muted-foreground text-xs">
            {identity?.name ?? item.name}
          </span>
        </button>
        <div className="ms-auto flex shrink-0 items-center gap-2">
          {many ? (
            <span className="flex items-center gap-0.5 text-muted-foreground text-xs">
              <button
                aria-label={t("backgroundActivity.approval.previous")}
                className="grid size-5.5 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-40"
                disabled={position === 0}
                onClick={() => setIndex(Math.max(0, position - 1))}
                type="button"
              >
                <ChevronLeftIcon aria-hidden className="size-3" />
              </button>
              <span className="min-w-12 text-center tabular-nums">
                {t("backgroundActivity.approval.of", {
                  index: position + 1,
                  total: waiting.length,
                })}
              </span>
              <button
                aria-label={t("backgroundActivity.approval.next")}
                className="grid size-5.5 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-40"
                disabled={position >= waiting.length - 1}
                onClick={() =>
                  setIndex(Math.min(waiting.length - 1, position + 1))
                }
                type="button"
              >
                <ChevronRightIcon aria-hidden className="size-3" />
              </button>
            </span>
          ) : null}
          <button
            aria-label={t("backgroundActivity.approval.later")}
            className={cn(
              BAR_ICON_BUTTON,
              "hover:bg-accent hover:text-accent-foreground"
            )}
            onClick={() => setFolded(true)}
            title={t("backgroundActivity.approval.later")}
            type="button"
          >
            <ChevronUpIcon aria-hidden className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="pb-0.5 pt-1">
        <ApprovalCard
          descriptor={approval.descriptor}
          disabled={pending}
          onRespond={respond}
          payload={payload}
          requestReason={approval.requestReason}
          toolName={formatApprovalToolName(approval.toolName)}
        />
      </div>
    </section>
  );
}
