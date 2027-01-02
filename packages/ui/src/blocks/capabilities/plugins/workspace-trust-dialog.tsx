import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE } from "@workspace/shared/ws-protocol";
import { Badge } from "@workspace/ui/components/badge";
import { Banner } from "@workspace/ui/components/banner";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { toast } from "@workspace/ui/components/toast";
import {
  ShieldCheckIcon,
  ShieldQuestionIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useChannelStore } from "../../../stores/channel";
import { invalidatePluginQueries } from "./plugin-queries";
import type { WorkspaceTrustStatus } from "./plugin-queries";

/** Subscribe to server `workspace.trust.notice` WebSocket events and refresh trust/diagnostic caches. */
export function subscribeWorkspaceTrustNotices(
  queryClient: ReturnType<typeof useQueryClient>
): () => void {
  return useChannelStore.getState().listen((message) => {
    if (message.type !== WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE) {
      return;
    }
    const data = message.data as
      | { readonly message?: string; readonly projectId?: string }
      | undefined;
    if (data?.message) {
      toast({ description: data.message, type: "warning" });
    }
    void invalidatePluginQueries(queryClient);
  });
}

export type WorkspaceTrustBannerProps = {
  readonly projectName: string;
  readonly trust: WorkspaceTrustStatus;
  readonly onReview: () => void;
};

/** Compact Workspace Trust re-review or safe-mode banner shown when trust action is needed. */
export function WorkspaceTrustBanner({
  projectName,
  trust,
  onReview,
}: WorkspaceTrustBannerProps) {
  const { t } = useTranslation();

  if (
    trust.effectiveState === "not-required" ||
    trust.effectiveState === "trusted"
  ) {
    return null;
  }

  const text =
    trust.effectiveState === "stale-fingerprint"
      ? t("capabilities.plugins.trust.bannerStale", { project: projectName })
      : trust.effectiveState === "safe-mode"
        ? t("capabilities.plugins.trust.bannerSafeMode", {
            project: projectName,
          })
        : t("capabilities.plugins.trust.bannerUntrusted", {
            project: projectName,
          });

  return (
    <Banner
      action={
        <Button onClick={onReview} size="sm" type="button" variant="outline">
          {t("capabilities.plugins.trust.reviewAction")}
        </Button>
      }
      className="text-foreground"
      icon={
        <TriangleAlertIcon
          aria-hidden
          className="size-3.5 shrink-0 text-warning"
        />
      }
      tone="warning"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span>{text}</span>
        {trust.currentFingerprint ? (
          <code className="hidden font-mono text-muted-foreground sm:inline">
            {trust.currentFingerprint.slice(0, 12)}
          </code>
        ) : null}
      </div>
    </Banner>
  );
}

export type WorkspaceTrustDialogProps = {
  readonly open: boolean;
  readonly projectName: string;
  readonly trust: WorkspaceTrustStatus | null;
  readonly onOpenChange: (open: boolean) => void;
};

/** On-demand Workspace Trust review modal for `primaryDir/.aify-zero/plugins.json`. */
export function WorkspaceTrustDialog({
  open,
  projectName,
  trust,
  onOpenChange,
}: WorkspaceTrustDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [installMissing, setInstallMissing] = useState(true);

  const approveMutation = useMutation({
    mutationFn: async () => {
      if (trust === null) {
        return;
      }
      await client.project.approveTrust({
        projectId: trust.projectId,
        installMissingExternal: installMissing,
      });
    },
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.trust.trustedToast", {
          project: projectName,
        }),
        type: "success",
      });
      onOpenChange(false);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const safeModeMutation = useMutation({
    mutationFn: async () => {
      if (trust === null) {
        return;
      }
      await client.project.setSafeMode({ projectId: trust.projectId });
    },
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.trust.safeModeToast", {
          project: projectName,
        }),
        type: "info",
      });
      onOpenChange(false);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async () => {
      if (trust === null) {
        return;
      }
      await client.project.revokeTrust({ projectId: trust.projectId });
    },
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.trust.revokedToast", {
          project: projectName,
        }),
        type: "info",
      });
      onOpenChange(false);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  if (trust === null) {
    return null;
  }

  const busy =
    approveMutation.isPending ||
    safeModeMutation.isPending ||
    revokeMutation.isPending;
  const { summary } = trust;
  const hasMissingExternal = summary.externalItems.some(
    (item) => !item.installed
  );

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-hidden" size="large">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldQuestionIcon aria-hidden className="size-4 text-warning" />
            {t("capabilities.plugins.trust.title", { project: projectName })}
          </DialogTitle>
        </DialogHeader>

        <div className="scroll-fade -mx-4 flex max-h-[60vh] flex-col gap-4 overflow-y-auto px-4 text-xs">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 font-mono">
            <span className="text-muted-foreground">{trust.primaryDir}</span>
            {trust.currentFingerprint ? (
              <Badge className="font-mono font-normal" variant="outline">
                {t("capabilities.plugins.trust.fingerprint")}:{" "}
                {trust.currentFingerprint.slice(0, 12)}
              </Badge>
            ) : null}
          </div>

          {summary.warnings.length > 0 ? (
            <div className="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-warning">
              {summary.warnings.map((warning) => (
                <div className="flex items-center gap-1.5" key={warning}>
                  <TriangleAlertIcon
                    aria-hidden
                    className="size-3.5 shrink-0"
                  />
                  <span>{warning}</span>
                </div>
              ))}
            </div>
          ) : null}

          {summary.externalItems.length > 0 ? (
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium text-muted-foreground uppercase tracking-wide">
                {t("capabilities.plugins.trust.externalItems")}
              </h3>
              <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
                {summary.externalItems.map((item) => (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    key={item.canonicalId}
                  >
                    <span className="font-mono">{item.canonicalId}</span>
                    <div className="flex items-center gap-1.5">
                      {item.version ? (
                        <span className="font-mono text-muted-foreground">
                          {item.version}
                        </span>
                      ) : null}
                      {item.globallyDisabled ? (
                        <Badge variant="outline">
                          {t("capabilities.plugins.trust.globallyDisabled")}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {summary.repoLocalPlugins.length > 0 ? (
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium text-muted-foreground uppercase tracking-wide">
                {t("capabilities.plugins.trust.repoLocalPlugins")}
              </h3>
              <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
                {summary.repoLocalPlugins.map((local) => (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    key={local.canonicalId}
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{local.name}</span>
                      <code className="text-muted-foreground">
                        {local.relativePath}
                      </code>
                    </div>
                    <code className="text-muted-foreground">
                      {local.dirDigest.slice(0, 16)}
                    </code>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {summary.customRegistries.length > 0 ? (
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium text-muted-foreground uppercase tracking-wide">
                {t("capabilities.plugins.trust.customRegistries")}
              </h3>
              <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
                {summary.customRegistries.map((reg) => (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    key={reg.namespace}
                  >
                    <span className="font-mono">
                      {reg.namespace} · {reg.host}
                    </span>
                    {reg.accepted ? null : (
                      <Badge variant="destructive">
                        {reg.reason ?? t("capabilities.plugins.trust.rejected")}
                      </Badge>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {summary.configOverrides.length > 0 ? (
            <section className="flex flex-col gap-1.5">
              <h3 className="font-medium text-muted-foreground uppercase tracking-wide">
                {t("capabilities.plugins.trust.configOverrides")}
              </h3>
              <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
                {summary.configOverrides.map((override) => (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    key={`${override.canonicalId}:${override.key}`}
                  >
                    <span className="font-mono">
                      {override.canonicalId} · {override.key}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {override.isUrlField ? (
                        <Badge
                          className="border-warning/30 bg-warning/10 text-warning"
                          variant="outline"
                        >
                          {t("capabilities.plugins.trust.urlHighlight")}
                        </Badge>
                      ) : null}
                      {override.ignoredSecret ? (
                        <Badge variant="destructive">
                          {t("capabilities.plugins.trust.ignoredSecret")}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {hasMissingExternal ? (
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border p-3">
              <Checkbox
                checked={installMissing}
                onCheckedChange={(checked) => {
                  setInstallMissing(checked === true);
                }}
              />
              <span>{t("capabilities.plugins.trust.installMissing")}</span>
            </label>
          ) : null}
        </div>

        <DialogFooter showDivider className="flex-wrap gap-2">
          {trust.effectiveState === "trusted" ? (
            <Button
              disabled={busy}
              loading={revokeMutation.isPending}
              onClick={() => {
                revokeMutation.mutate();
              }}
              type="button"
              variant="outline"
            >
              {t("capabilities.plugins.trust.revoke")}
            </Button>
          ) : (
            <Button
              disabled={busy}
              loading={safeModeMutation.isPending}
              onClick={() => {
                safeModeMutation.mutate();
              }}
              type="button"
              variant="outline"
            >
              {t("capabilities.plugins.trust.safeMode")}
            </Button>
          )}

          <div className="ml-auto flex items-center gap-2">
            <DialogClose render={<Button type="button" variant="ghost" />}>
              {t("bots.actions.cancel")}
            </DialogClose>
            <Button
              disabled={busy}
              loading={approveMutation.isPending}
              onClick={() => {
                approveMutation.mutate();
              }}
              type="button"
            >
              <ShieldCheckIcon aria-hidden className="size-3.5" />
              {t("capabilities.plugins.trust.approve")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
