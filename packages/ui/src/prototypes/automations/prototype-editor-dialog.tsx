import type { Automation } from "@workspace/agent-client";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
} from "@workspace/ui/components/dialog";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { AutomationForm } from "./prototype-editor-form";

/**
 * The create and edit dialog of the Automations prototype.
 *
 * Storybook uses it with the reference story. The shipping Automation pages
 * edit the Overview directly.
 */
export function AutomationDialog({
  open,
  onOpenChange,
  automation,
  onSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly automation: Automation | null;
  readonly onSaved: () => void;
}) {
  const { t } = useTranslation();
  const nameRef = React.useRef<HTMLInputElement>(null);
  const [saving, setSaving] = React.useState(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-label={
          automation === null
            ? t("automations.newAutomation")
            : t("automations.edit")
        }
        className="flex h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl md:h-[min(36rem,calc(100dvh-2rem))]"
        initialFocus={() => nameRef.current}
        showCloseButton={false}
        size="large"
      >
        <AutomationForm
          automation={automation}
          formId="automation-form"
          nameRef={nameRef}
          onSaved={() => {
            onSaved();
            onOpenChange(false);
          }}
          onSavingChange={setSaving}
        />

        <DialogFooter className="mx-0 mb-0 shrink-0 rounded-none p-4">
          <DialogClose render={<Button type="button" variant="ghost" />}>
            {t("automations.cancel")}
          </DialogClose>
          <Button
            disabled={saving}
            form="automation-form"
            loading={saving}
            type="submit"
          >
            {automation === null
              ? t("automations.create")
              : t("automations.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
