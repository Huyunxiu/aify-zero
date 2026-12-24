import { Badge } from "@workspace/ui/components/badge";
import { AlertTriangleIcon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

/** The count of Sessions that await review, for one Automation. */
export function WaitReviewBadge({ count }: { count: number }) {
  const { t } = useTranslation();

  if (count <= 0) {
    return null;
  }

  return (
    <Badge
      className="border-warning/40 bg-warning/10 text-warning"
      variant="outline"
    >
      <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
      <span>{t("automations.waitReviewCount", { count })}</span>
    </Badge>
  );
}
