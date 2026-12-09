/**
 * The `Subagent Approval Bar`: the approval strip above the Background Dock.
 *
 * A Subagent that waits on a Tool decision writes no message and sends no
 * notice, so nothing in the conversation says it is blocked. This bar puts each
 * blocked decision where the reader already looks, shows the Tool and its input,
 * and takes the answer in one click. It exists only while a decision is open.
 */
import type {
  BackgroundSubagentItem,
  SubagentPendingApproval,
} from "@workspace/agent-client";
import { splitMcpToolName } from "@workspace/agent-client";
import { AlertTriangleIcon, BotIcon, ChevronRightIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/collapsible";
import { cn } from "../../lib/utils";
import { ApprovalActions } from "../approval-actions";
import { BotAvatar } from "../bot-avatar";
import type { ToolApprovalAnswer } from "../chain-of-turn";
import { useBackgroundActivity } from "./context";
import type { BackgroundActivityControls } from "./use-activity-actions";

/** One Subagent and one decision it waits on. */
type WaitingApproval = {
  readonly item: BackgroundSubagentItem;
  readonly approval: SubagentPendingApproval;
};

/**
 * How a Tool reads in the bar: `server · tool` for an MCP Tool, its own name
 * otherwise. A reader decides about a Tool, so the name must be the real one.
 */
export function formatApprovalToolName(toolName: string): string {
  const mcp = splitMcpToolName(toolName);

  return mcp === undefined ? toolName : `${mcp.serverName} · ${mcp.toolName}`;
}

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

  if (waiting.length === 0) {
    return null;
  }

  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-card px-2.5 py-2 shadow-2xs">
      <AlertTriangleIcon
        aria-hidden
        className="mt-1 size-3.5 shrink-0 text-warning"
      />
      <ul
        aria-label={t("backgroundActivity.approval.title")}
        // A Step can hold many calls at once, and this strip sits above the
        // Composer: it scrolls instead of pushing the Composer off the page.
        className="flex max-h-56 min-w-0 flex-1 flex-col gap-2 overflow-y-auto"
      >
        {waiting.map(({ item, approval }) => (
          <SubagentApprovalRow
            approval={approval}
            controls={controls}
            item={item}
            key={`${item.sessionId}:${approval.approvalId}`}
            onSelect={selectSubagent}
          />
        ))}
      </ul>
    </div>
  );
}

function SubagentApprovalRow({
  approval,
  controls,
  item,
  onSelect,
}: {
  readonly approval: SubagentPendingApproval;
  readonly controls: BackgroundActivityControls;
  readonly item: BackgroundSubagentItem;
  readonly onSelect: (subagentSessionId: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = React.useState(false);
  const pending = controls.pending.has(`approval:${approval.approvalId}`);
  const identity = item.delegateBot;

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

  return (
    <li className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button
          className="flex min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => onSelect(item.sessionId)}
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
          <span className="truncate text-sm">
            {identity?.name ?? item.name}
          </span>
        </button>
        <span aria-hidden className="text-muted-foreground/50">
          ·
        </span>
        <span
          className="min-w-0 truncate font-medium text-sm"
          title={approval.toolName}
        >
          {formatApprovalToolName(approval.toolName)}
        </span>
        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          <ApprovalActions
            compact
            descriptor={approval.descriptor}
            disabled={pending}
            onRespond={respond}
            requestReason={approval.requestReason}
          />
        </div>
      </div>
      <Collapsible onOpenChange={setOpen} open={open}>
        <CollapsibleTrigger
          render={
            <button
              aria-label={t("backgroundActivity.approval.input")}
              className="flex cursor-pointer items-center gap-1 rounded-md ps-5 text-muted-foreground text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              type="button"
            />
          }
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3 transition-transform duration-150", {
              "rotate-90": open,
            })}
          />
          {t("backgroundActivity.approval.input")}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-muted px-2 py-1.5 font-mono text-xs">
            {approval.inputText}
          </pre>
          {approval.inputTruncated === true ? (
            // The cut is not silent: a reader must know the Tool got more than
            // the bar shows before deciding. It sits with the payload, so a
            // closed control says nothing it does not draw.
            <p className="mt-1 ps-5 text-muted-foreground text-xs">
              {t("backgroundActivity.approval.truncated")}
            </p>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}
