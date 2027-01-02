import type {
  ApprovalOutcome,
  ApprovalRequestDescriptor,
  PersistentAllowRuleScope,
} from "@workspace/agent-client";
import {
  formatApprovalInput,
  isAllShellRule,
  splitMcpToolName,
} from "@workspace/agent-client";
import { ArrowRightIcon, CheckIcon, XIcon } from "@workspace/ui/icons";
import type { TFunction } from "i18next";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { InputGroup, InputGroupInput } from "../../components/input-group";
import { Kbd } from "../../components/kbd";
import { cn } from "../../lib/utils";
import type { ToolApprovalAnswer } from "../transcript/chain-of-turn";
import { describeAllowRule } from "./allow-rule-label";

/**
 * The number of a row: a muted square that sits before the answer.
 *
 * A hovered or focused row lifts its number into a raised chip, as the card
 * that this one follows does. The chip is a `kbd`, so the number reads as a
 * key.
 */
const ROW_BADGE =
  "flex size-5.5 shrink-0 items-center justify-center rounded-sm border border-transparent bg-muted px-0 font-normal text-muted-foreground text-xs tabular-nums transition-[background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none";

/**
 * The surface paint every mount uses for the card.
 *
 * The surface takes the shared 32px row height when the card draws an answered
 * decision.
 */
export const APPROVAL_CARD_SURFACE =
  "rounded-lg border border-border bg-card p-1.5 shadow-xs has-[>[data-slot=approval-decision]]:h-8";

/**
 * How a Tool reads in the card title: `server · tool` for an MCP Tool, its own
 * name otherwise. A reader decides about a Tool, so the name must be the real
 * one and the same in every mount.
 */
export function formatApprovalToolName(toolName: string): string {
  const mcp = splitMcpToolName(toolName);

  return mcp === undefined ? toolName : `${mcp.serverName} · ${mcp.toolName}`;
}

/** The input a card draws, and the two facts that qualify it. */
export type ApprovalPayload = {
  /** The Tool input as text, cut when the host cut it. */
  readonly text: string;
  /** Whether more input exists than the card shows. */
  readonly truncated?: boolean;
  /** One line under the input, such as the directory a command runs in. */
  readonly note?: string;
};

/**
 * One **Approval Action**: one of the replies the card offers, and what it
 * needs.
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

/** What one reply sends: the decision, and what it carries. */
export type ApprovalReply = {
  approved: boolean;
  answer?: ToolApprovalAnswer;
};

/**
 * The reply one Approval Action sends.
 *
 * The server accepts the scope this reply names, so a session grant sent as a
 * persistent one would save at Project or Bot width.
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

/** One row the card draws: an Approval Action, or the input that denies. */
export type ApprovalRow =
  | { kind: "once" }
  | { kind: "session" }
  | { kind: "persistent"; scope: PersistentAllowRuleScope }
  | { kind: "deny" };

/**
 * The rows one card draws, in order.
 *
 * A rule row exists only when the host offered a rule it accepts: a card that
 * offered one the server rejects would teach a person that the answer saved.
 *
 * The all-shell check repeats the reader in `agent-client`. Keep both: this
 * component takes a descriptor from any caller, and a trust for all shell must
 * not reach a card even when one skips the reader.
 */
export function approvalRows(
  descriptor?: ApprovalRequestDescriptor
): ApprovalRow[] {
  const suggestion = descriptor?.suggestion;
  const offerable =
    suggestion !== undefined && !isAllShellRule(suggestion.rule);

  return [
    { kind: "once" },
    ...(offerable
      ? ([
          { kind: "session" },
          { kind: "persistent", scope: suggestion.persistentScope },
        ] as const)
      : []),
    { kind: "deny" },
  ];
}

/**
 * The row a digit names, as an index, or `null` when the digit names none.
 *
 * The digits stay inside the card: a person typing “1.” in the Composer must
 * not approve a command.
 */
export function rowForDigit(key: string, rowCount: number): number | null {
  if (!/^[1-9]$/u.test(key)) {
    return null;
  }

  const index = Number(key) - 1;

  return index < rowCount ? index : null;
}

/**
 * The input a card shows as evidence.
 *
 * A command rule carries the command and the directory it runs in, so the
 * reader checks both. Any other call shows its input as text, cut the same way
 * the Subagent Approval Bar cuts it.
 */
export function approvalPayloadOf(
  descriptor: ApprovalRequestDescriptor | undefined,
  input: unknown,
  t: TFunction
): ApprovalPayload {
  return approvalPayloadFromText(descriptor, formatApprovalInput(input), t);
}

/**
 * The input a card shows when the mount already holds it as text.
 *
 * A command rule carries the command and the directory it runs in, so the
 * reader checks both. Any other call shows the text as the mount cut it.
 */
export function approvalPayloadFromText(
  descriptor: ApprovalRequestDescriptor | undefined,
  input: { readonly text: string; readonly truncated?: boolean },
  t: TFunction
): ApprovalPayload {
  const rule = descriptor?.suggestion?.rule;

  if (rule?.kind === "command") {
    const command = formatApprovalInput(rule.command);

    return {
      ...command,
      note: t("approvalCard.runsIn", { cwd: rule.cwd }),
    };
  }

  return input;
}

export type ApprovalCardProps = {
  /** The Tool that waits, as a row or a title names it. */
  toolName: string;
  descriptor?: ApprovalRequestDescriptor;
  /** The reason the host gave for asking. */
  requestReason?: string;
  /** The input, where the mount draws no input of its own. */
  payload?: ApprovalPayload;
  disabled?: boolean;
  /** The answer, once a person gave one. */
  approved?: boolean;
  outcome?: ApprovalOutcome;
  /** The reason a denial carried. */
  reason?: string;
  onRespond: (approved: boolean, answer?: ToolApprovalAnswer) => void;
};

/**
 * The one card that asks a person about a held Tool call.
 *
 * Every mount draws this card: the strip under the step row and the strip above
 * the Composer. A surface supplies its own frame; the question, the answers,
 * their order, and their keys stay here.
 */
export function ApprovalCard({
  approved,
  descriptor,
  disabled = false,
  onRespond,
  outcome,
  payload,
  reason,
  requestReason,
  toolName,
}: ApprovalCardProps) {
  const { t } = useTranslation();
  const [guidance, setGuidance] = React.useState("");
  const denyRef = React.useRef<HTMLInputElement>(null);
  const rowRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const titleId = React.useId();

  const rows = approvalRows(descriptor);
  const suggestion = descriptor?.suggestion;
  const namedLabel =
    suggestion === undefined || suggestion.rule.kind === "command"
      ? undefined
      : describeAllowRule(suggestion.rule, t).label;
  const exactCommand = t("approvalCard.thisCommand");

  const respond = (request: ApprovalActionRequest) => {
    const reply = approvalReply(request);
    onRespond(reply.approved, reply.answer);
  };

  if (approved !== undefined) {
    const scope =
      approved && outcome?.allowRuleScope
        ? t(`approvalCard.scope.${outcome.allowRuleScope}`)
        : undefined;
    const sentence = [
      approved ? t("approvalCard.approved") : t("approvalCard.denied"),
      scope ?? (approved ? undefined : reason),
    ]
      .filter((part) => part !== undefined && part.length > 0)
      .join(" · ");

    return (
      <div
        className="flex h-full min-w-0 items-center gap-1.5 font-medium text-muted-foreground text-xs"
        data-slot="approval-decision"
      >
        {approved ? (
          <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />
        ) : (
          <XIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
        )}
        <span className="min-w-0 truncate">{sentence}</span>
      </div>
    );
  }

  const describeRow = (
    row: ApprovalRow
  ): { label: string; request: ApprovalActionRequest | null } => {
    switch (row.kind) {
      case "once": {
        return {
          label: t("approvalCard.allowOnce"),
          request: { action: "approve-once" },
        };
      }
      case "session": {
        return {
          label:
            namedLabel === undefined
              ? t("approvalCard.allowSession", { subject: exactCommand })
              : t("approvalCard.allowNamedSession", { label: namedLabel }),
          request: { action: "approve-session-rule" },
        };
      }
      case "persistent": {
        return {
          label:
            namedLabel !== undefined
              ? row.scope === "project"
                ? t("approvalCard.allowNamedProject", { label: namedLabel })
                : t("approvalCard.allowNamedBot", { label: namedLabel })
              : row.scope === "project"
                ? t("approvalCard.allowProject", { subject: exactCommand })
                : t("approvalCard.allowBot", { subject: exactCommand }),
          request: {
            action: "approve-persistent-rule",
            persistentScope: row.scope,
          },
        };
      }
      case "deny": {
        return {
          label: t("approvalCard.denyPlaceholder"),
          request: null,
        };
      }
      default: {
        const _exhaustive: never = row;
        throw new Error(`Unsupported Approval Row: ${String(_exhaustive)}`);
      }
    }
  };

  const answerOf = (request: ApprovalActionRequest | null) => {
    if (request === null) {
      denyRef.current?.focus();
      return;
    }

    respond(request);
  };

  const handleDigitKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>
  ) => {
    const index = rowForDigit(event.key, rows.length);
    if (index === null) {
      return;
    }

    event.preventDefault();
    const row = rows[index];
    if (row === undefined) {
      return;
    }
    if (row.kind === "deny") {
      denyRef.current?.focus();
      return;
    }
    rowRefs.current[index]?.focus();
  };

  const deny = () => {
    respond({ action: "deny", reason: guidance });
    setGuidance("");
  };

  return (
    <fieldset
      aria-labelledby={titleId}
      className="flex w-full min-w-0 flex-col gap-1 border-0 p-0"
    >
      <span
        className="min-w-0 break-words px-1.5 pt-0.5 font-semibold text-foreground text-md"
        id={titleId}
      >
        {t("approvalCard.title", { tool: toolName })}
      </span>

      {requestReason ? (
        <p className="min-w-0 break-words px-1.5 text-muted-foreground text-sm">
          {requestReason}
        </p>
      ) : null}

      {descriptor?.judgeEscalation === "circuit-breaker" ? (
        <p className="px-1.5 text-warning text-xs" role="note">
          {t("approvalCard.escalation.circuitBreaker")}
        </p>
      ) : null}

      {payload === undefined ? null : (
        <div className="flex min-w-0 flex-col gap-0.5 px-1.5">
          <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-muted/40 px-2.5 py-1.5 font-mono text-xs">
            {payload.text}
          </pre>
          {payload.note === undefined ? null : (
            <p className="break-words text-muted-foreground text-xs">
              {payload.note}
            </p>
          )}
          {payload.truncated === true ? (
            <p className="text-muted-foreground text-xs" role="note">
              {t("approvalCard.truncated")}
            </p>
          ) : null}
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-0.5">
        {rows.map((row, index) => {
          const { label, request } = describeRow(row);

          return row.kind === "deny" ? (
            <InputGroup
              className="group/field h-9 cursor-text gap-2.5 rounded-md border-0 bg-transparent px-1.5 transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-accent motion-reduce:transition-none dark:bg-transparent dark:hover:bg-accent"
              key={row.kind}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("button, input")) {
                  return;
                }
                denyRef.current?.focus();
              }}
            >
              {guidance.trim().length > 0 ? (
                <button
                  aria-label={t("approvalCard.denySubmit")}
                  className={cn(
                    "grid size-5.5 shrink-0 place-items-center rounded-sm border border-transparent bg-muted text-muted-foreground",
                    "transition-[background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
                    "group-focus-within/field:border-border group-focus-within/field:bg-card group-focus-within/field:shadow-2xs group-hover/field:border-border group-hover/field:bg-card group-hover/field:shadow-2xs"
                  )}
                  disabled={disabled}
                  onClick={deny}
                  onKeyDown={handleDigitKeyDown}
                  type="button"
                >
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </button>
              ) : (
                <Kbd
                  aria-hidden
                  className={cn(
                    ROW_BADGE,
                    "group-focus-within/field:border-border group-focus-within/field:bg-card group-focus-within/field:shadow-2xs group-hover/field:border-border group-hover/field:bg-card group-hover/field:shadow-2xs"
                  )}
                >
                  <span className="font-normal">{index + 1}</span>
                </Kbd>
              )}
              <InputGroupInput
                aria-label={label}
                className="h-9 ps-0 text-sm"
                disabled={disabled}
                onChange={(event) => setGuidance(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") {
                    return;
                  }
                  event.preventDefault();
                  deny();
                }}
                placeholder={label}
                ref={denyRef}
                value={guidance}
              />
            </InputGroup>
          ) : (
            <button
              aria-keyshortcuts={String(index + 1)}
              className={cn(
                "group/row flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-md px-1.5 py-1 text-start font-medium text-foreground text-sm",
                "transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
                "hover:bg-accent hover:text-accent-foreground active:bg-accent",
                "disabled:pointer-events-none disabled:opacity-50",
                "motion-reduce:transition-none"
              )}
              disabled={disabled}
              key={row.kind}
              onClick={() => answerOf(request)}
              onKeyDown={handleDigitKeyDown}
              ref={(node) => {
                rowRefs.current[index] = node;
              }}
              type="button"
            >
              <Kbd
                aria-hidden
                className={cn(
                  ROW_BADGE,
                  "group-focus-visible/row:border-border group-focus-visible/row:bg-card group-focus-visible/row:shadow-2xs group-hover/row:border-border group-hover/row:bg-card group-hover/row:shadow-2xs"
                )}
              >
                <span className="font-normal group-focus-visible/row:hidden group-hover/row:hidden">
                  {index + 1}
                </span>
                <ArrowRightIcon className="hidden size-3.5 group-focus-visible/row:block group-hover/row:block" />
              </Kbd>
              <span className="line-clamp-2 min-w-0 flex-1 break-words">
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
