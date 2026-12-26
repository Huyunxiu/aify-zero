import type {
  CapabilityOrigin,
  InstallRecordStatus,
} from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import {
  CircleAlertIcon,
  InfoIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

export type PluginHealthState = InstallRecordStatus | "warning";

/** Four-value Capability Origin badge with optional orthogonal `Local / Dev` badge. */
export function CapabilityOriginBadge({
  origin,
  isLocalDev = false,
  hostDir,
}: {
  readonly origin: CapabilityOrigin;
  readonly isLocalDev?: boolean;
  readonly hostDir?: string;
}) {
  const { t } = useTranslation();

  return (
    <span className="inline-flex items-center gap-1">
      <Badge className="font-normal" variant="secondary">
        {origin === "host" && hostDir
          ? hostDir
          : t(`capabilities.origin.${origin}`)}
      </Badge>
      {isLocalDev ? (
        <Badge
          className="border-info/30 bg-info/10 font-normal text-info"
          variant="outline"
        >
          {t("capabilities.origin.localDev")}
        </Badge>
      ) : null}
    </span>
  );
}

/** Health badge carrying both shape and text for a Plugin Install Record. */
export function PluginHealthBadge({
  health,
}: {
  readonly health: PluginHealthState;
}) {
  const { t } = useTranslation();

  if (health === "quarantined") {
    return (
      <Badge variant="destructive">
        <ShieldOffIcon aria-hidden className="size-3" />
        {t("capabilities.plugins.status.quarantined")}
      </Badge>
    );
  }
  if (health === "broken") {
    return (
      <Badge variant="destructive">
        <CircleAlertIcon aria-hidden className="size-3" />
        {t("capabilities.plugins.status.broken")}
      </Badge>
    );
  }
  if (health === "warning") {
    return (
      <Badge
        className="border-warning/30 bg-warning/10 font-normal text-warning"
        variant="outline"
      >
        <TriangleAlertIcon aria-hidden className="size-3" />
        {t("capabilities.plugins.status.warning")}
      </Badge>
    );
  }
  return (
    <Badge
      className="border-success/30 bg-success/10 font-normal text-success"
      variant="outline"
    >
      <ShieldCheckIcon aria-hidden className="size-3" />
      {t("capabilities.plugins.status.active")}
    </Badge>
  );
}

/** Two-level diagnostic severity badge (`notice` vs `alert`). */
export function DiagnosticSeverityBadge({
  severity,
}: {
  readonly severity: "notice" | "alert";
}) {
  const { t } = useTranslation();

  if (severity === "alert") {
    return (
      <Badge
        className="border-destructive/30 bg-destructive/10 font-normal text-destructive"
        variant="outline"
      >
        <CircleAlertIcon aria-hidden className="size-3" />
        {t("capabilities.plugins.drawer.diagnostics.severityAlert")}
      </Badge>
    );
  }

  return (
    <Badge
      className="border-info/30 bg-info/10 font-normal text-info"
      variant="outline"
    >
      <InfoIcon aria-hidden className="size-3" />
      {t("capabilities.plugins.drawer.diagnostics.severityNotice")}
    </Badge>
  );
}
