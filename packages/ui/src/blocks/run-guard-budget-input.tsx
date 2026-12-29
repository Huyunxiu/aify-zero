import { Input } from "@workspace/ui/components/input";
import { MIN_RUN_GUARD_BUDGET_K } from "@workspace/ui/lib/run-guard-budget";
import { cn } from "@workspace/ui/lib/utils";

export type RunGuardBudgetInputProps = {
  readonly ariaLabel: string;
  readonly className?: string;
  readonly invalid?: boolean;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly value: string;
};

/** Compact Equivalent Tokens budget field in `k` units with invalid-state framing. */
export function RunGuardBudgetInput({
  ariaLabel,
  className,
  invalid = false,
  onChange,
  placeholder,
  value,
}: RunGuardBudgetInputProps) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Input
        aria-invalid={invalid || undefined}
        aria-label={ariaLabel}
        className={cn("w-28 shadow-2xs", className)}
        min={MIN_RUN_GUARD_BUDGET_K}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        placeholder={placeholder}
        step={50}
        type="number"
        value={value}
      />
      <span className="text-muted-foreground text-xs">k</span>
    </div>
  );
}
