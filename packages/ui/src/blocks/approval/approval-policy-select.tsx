import type { ApprovalPolicy } from "@workspace/agent-client";
import { APPROVAL_POLICIES } from "@workspace/agent-client";
import type { IconComponent } from "@workspace/ui/icons";
import {
  LockIcon,
  PencilLineIcon,
  ShieldOffIcon,
  SparklesIcon,
} from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu";
import { cn } from "../../lib/utils";
import { ComposerButton } from "../composer/button";

/** One mark for each posture, so the toolbar reads at a glance and each row repeats it. */
const POLICY_ICONS: Record<ApprovalPolicy, IconComponent> = {
  readonly: LockIcon,
  edit: PencilLineIcon,
  auto: SparklesIcon,
  unrestricted: ShieldOffIcon,
};

export type ApprovalPolicySelectProps = {
  approvalPolicy: ApprovalPolicy;
  onApprovalPolicyChange: (policy: ApprovalPolicy) => void;
};

/**
 * The Approval Policy selector of a session.
 *
 * It selects whether to ask, not whether the action can run: the Sandbox decides that.
 * So the text never says "permission", and the loosest class has its own note.
 *
 * A menu of radio items, not a Command palette: three answers that never change need no
 * search, and `menuitemradio` tells a screen reader which answer is current. The palette
 * painted the current row and left its state unannounced.
 */
export function ApprovalPolicySelect({
  approvalPolicy,
  onApprovalPolicyChange,
}: ApprovalPolicySelectProps) {
  const { t } = useTranslation();
  const CurrentIcon = POLICY_ICONS[approvalPolicy];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<ComposerButton />}>
        <CurrentIcon className="size-4" />
        <span>{t(`approvalPolicy.values.${approvalPolicy}`)}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-[32rem] max-w-[calc(100vw-1rem)] font-normal">
        <DropdownMenuRadioGroup
          onValueChange={(value) => {
            if (APPROVAL_POLICIES.includes(value as ApprovalPolicy)) {
              onApprovalPolicyChange(value as ApprovalPolicy);
            }
          }}
          value={approvalPolicy}
        >
          <DropdownMenuLabel className="font-normal">
            {t("approvalPolicy.label")}
          </DropdownMenuLabel>
          {APPROVAL_POLICIES.map((policy) => {
            const PolicyIcon = POLICY_ICONS[policy];
            const isUnrestricted = policy === "unrestricted";

            return (
              <DropdownMenuRadioItem
                className={cn(
                  "items-start py-1.5",
                  isUnrestricted &&
                    "text-destructive focus:text-destructive focus:**:text-destructive"
                )}
                // `Menu.RadioItem` keeps the menu open by default, unlike
                // `Menu.Item`; a picker closes on the pick.
                closeOnSelect
                key={policy}
                value={policy}
              >
                <PolicyIcon
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    isUnrestricted
                      ? "text-destructive"
                      : "text-muted-foreground"
                  )}
                />
                <div className="flex flex-col gap-0.5">
                  <span>{t(`approvalPolicy.values.${policy}`)}</span>
                  <span
                    className={cn(
                      "text-xs",
                      isUnrestricted
                        ? "text-muted-foreground!"
                        : "text-muted-foreground"
                    )}
                  >
                    {t(`approvalPolicy.hints.${policy}`)}
                  </span>
                </div>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
