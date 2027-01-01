import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Field, FieldGroup, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { toast } from "@workspace/ui/components/toast";
import { FolderPlusIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { invalidatePluginQueries, pluginDisplayName } from "./plugin-queries";
import type { PluginOverviewItem } from "./plugin-queries";

export type PluginLocalLinkDialogProps = {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onLinked?: (item: PluginOverviewItem) => void;
};

/** Modal for linking a local Plugin or single-Skill directory in `local-link` dev mode. */
export function PluginLocalLinkDialog({
  open,
  onOpenChange,
  onLinked,
}: PluginLocalLinkDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const formId = useId();
  const pathId = useId();
  const canonicalIdInputId = useId();
  const [dirPath, setDirPath] = useState("");
  const [canonicalId, setCanonicalId] = useState("");

  const linkMutation = useMutation({
    mutationFn: async (input: { path: string; canonicalId?: string }) =>
      await client.plugin.linkLocal(input),
    onSuccess: async (linked) => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.localLink.linkedToast", {
          name: pluginDisplayName(linked),
        }),
        type: "success",
      });
      setDirPath("");
      setCanonicalId("");
      onOpenChange(false);
      onLinked?.(linked);
    },
  });

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      linkMutation.reset();
    }
    onOpenChange(next);
  };

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent size="medium">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderPlusIcon aria-hidden className="size-4" />
            {t("capabilities.plugins.localLink.title")}
          </DialogTitle>
        </DialogHeader>

        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            const trimmedPath = dirPath.trim();
            if (!trimmedPath || linkMutation.isPending) {
              return;
            }
            const trimmedCanonical = canonicalId.trim();
            linkMutation.mutate({
              path: trimmedPath,
              ...(trimmedCanonical ? { canonicalId: trimmedCanonical } : {}),
            });
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={pathId}>
                {t("capabilities.plugins.localLink.pathLabel")}
              </FieldLabel>
              <Input
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                className="font-mono text-xs"
                id={pathId}
                onChange={(event) => {
                  setDirPath(event.target.value);
                }}
                placeholder={t(
                  "capabilities.plugins.localLink.pathPlaceholder"
                )}
                required
                spellCheck={false}
                value={dirPath}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor={canonicalIdInputId}>
                {t("capabilities.plugins.localLink.canonicalLabel")}
              </FieldLabel>
              <Input
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect="off"
                className="font-mono text-xs"
                id={canonicalIdInputId}
                onChange={(event) => {
                  setCanonicalId(event.target.value);
                }}
                placeholder={t(
                  "capabilities.plugins.localLink.canonicalPlaceholder"
                )}
                spellCheck={false}
                value={canonicalId}
              />
            </Field>
          </FieldGroup>
        </form>

        {linkMutation.isError ? (
          <p className="text-destructive text-xs" role="alert">
            {getErrorMessage(linkMutation.error)}
          </p>
        ) : null}

        <DialogFooter showDivider>
          <DialogClose render={<Button type="button" variant="outline" />}>
            {t("bots.actions.cancel")}
          </DialogClose>
          <Button
            disabled={dirPath.trim().length === 0 || linkMutation.isPending}
            form={formId}
            loading={linkMutation.isPending}
            type="submit"
          >
            {t("capabilities.plugins.localLink.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
