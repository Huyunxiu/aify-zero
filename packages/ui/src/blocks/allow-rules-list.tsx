import type { AllowRule } from "@workspace/agent-client";
import { allowRuleKey } from "@workspace/agent-client";
import { ShieldCheckIcon, Trash2Icon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import { Button } from "../components/button";
import { describeAllowRule } from "../lib/allow-rule-label";

export type AllowRulesListProps = {
  rules: readonly AllowRule[];
  disabled?: boolean;
  onChange: (nextRules: AllowRule[]) => void;
  emptyText?: string;
};

/**
 * Reusable list for viewing and removing scoped Allow Rules across
 * Session, Project, and Bot settings.
 */
export function AllowRulesList({
  rules,
  disabled = false,
  onChange,
  emptyText,
}: AllowRulesListProps) {
  const { t } = useTranslation();

  if (rules.length === 0) {
    return (
      <p className="text-muted-foreground text-xs">
        {emptyText ?? t("allowRules.empty")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-end">
        <Button
          disabled={disabled}
          onClick={() => onChange([])}
          size="xs"
          type="button"
          variant="ghost"
        >
          {t("allowRules.clearAll")}
        </Button>
      </div>
      <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
        {rules.map((rule) => {
          const key = allowRuleKey(rule);
          const { label, detail } = describeAllowRule(rule, t);
          const accessible = detail ? `${label}, ${detail}` : label;

          return (
            <li
              className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs"
              key={key}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ShieldCheckIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <code className="min-w-0 truncate font-mono" title={accessible}>
                  {label}
                </code>
                {detail ? (
                  <span
                    className="min-w-0 truncate text-muted-foreground"
                    title={detail}
                  >
                    {detail}
                  </span>
                ) : null}
              </span>
              <Button
                aria-label={`${t("allowRules.remove")} ${accessible}`}
                disabled={disabled}
                onClick={() =>
                  onChange(
                    rules.filter((candidate) => allowRuleKey(candidate) !== key)
                  )
                }
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
