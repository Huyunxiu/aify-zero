import { Badge } from "@workspace/ui/components/badge";
import { AlertTriangleIcon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

/** The count of Sessions that await review, for one Automation. */
export function WaitReviewBadge({
  compact = false,
  count,
}: {
  readonly compact?: boolean;
  readonly count: number;
}) {
  const { t } = useTranslation();

  if (count <= 0) {
    return null;
  }

  const label = t("automations.waitReviewCount", { count });

  return (
    <Badge
      aria-label={label}
      className="border-warning/40 bg-warning/10 text-warning"
      title={label}
      variant="outline"
    >
      <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
      <span className="tabular-nums">{compact ? count : label}</span>
    </Badge>
  );
}
