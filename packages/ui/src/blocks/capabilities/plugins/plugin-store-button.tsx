import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getErrorMessage } from "@workspace/shared/errors";
import type {
  RegistryItemKind,
  RegistryItemRef,
  RequestedPin,
} from "@workspace/shared/plugin";
import { Button } from "@workspace/ui/components/button";
import { toast } from "@workspace/ui/components/toast";
import { GlobeIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PluginInstallConfirmDialog } from "./plugin-install-confirm-dialog";
import type { InstallPlanPreview } from "./plugin-queries";
import { PluginRegistryDialog } from "./plugin-registry-dialog";

export type PluginStoreButtonProps = {
  /** The item kind that the Store shows first. */
  readonly initialKind?: "all" | RegistryItemKind;
};

/** The Store button with its install preview and confirmation dialogs. */
export function PluginStoreButton({
  initialKind = "all",
}: PluginStoreButtonProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [pendingInstall, setPendingInstall] = useState<{
    readonly item: RegistryItemRef;
    readonly pin?: RequestedPin;
    readonly displayName?: string;
  } | null>(null);
  const [installPreview, setInstallPreview] =
    useState<InstallPlanPreview | null>(null);

  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: async () => await client.plugin.list(),
  });

  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });

  const installedCanonicalIds = useMemo(
    () =>
      new Set(
        (pluginsQuery.data?.items ?? []).map(
          (item) => item.record.canonicalId
        )
      ),
    [pluginsQuery.data?.items]
  );

  const previewInstallMutation = useMutation({
    mutationFn: async (input: { item: RegistryItemRef; pin?: RequestedPin }) =>
      await client.plugin.previewInstall(input),
    onSuccess: (preview) => {
      setInstallPreview(preview);
    },
    onError: (error: unknown) => {
      setPendingInstall(null);
      setInstallPreview(null);
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
        size="sm"
        type="button"
      >
        <GlobeIcon aria-hidden className="size-3.5" />
        {t("capabilities.plugins.actions.browseStore")}
      </Button>

      <PluginRegistryDialog
        initialKind={initialKind}
        installedCanonicalIds={installedCanonicalIds}
        onOpenChange={setOpen}
        onRequestInstall={(request) => {
          setOpen(false);
          setPendingInstall(request);
          setInstallPreview(null);
          previewInstallMutation.mutate({
            item: request.item,
            ...(request.pin === undefined ? {} : { pin: request.pin }),
          });
        }}
        open={open}
      />

      <PluginInstallConfirmDialog
        bots={assignmentsQuery.data?.bots ?? []}
        displayName={pendingInstall?.displayName}
        isPreviewLoading={previewInstallMutation.isPending}
        item={pendingInstall?.item ?? null}
        onInstalled={(installId) => {
          setOpen(false);
          void navigate({
            params: { installId },
            search: { tab: "config" },
            to: "/capabilities/plugins/$installId",
          });
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPendingInstall(null);
            setInstallPreview(null);
          }
        }}
        open={pendingInstall !== null}
        pin={pendingInstall?.pin}
        preview={installPreview}
      />
    </>
  );
}
