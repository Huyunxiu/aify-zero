import { useNavigate } from "@tanstack/react-router";
import { Island, IslandGroup } from "@workspace/ui/blocks/island";
import { Button } from "@workspace/ui/components/button";
import {
  SidebarTriggerSlot,
  useSidebar,
} from "@workspace/ui/components/sidebar";
import { ArrowLeftIcon } from "@workspace/ui/icons";
import { isDesktopShell } from "@workspace/ui/lib/desktop";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { AutomationForm } from "./automation-form";

const CREATE_FORM_ID = "automation-create-form";

/** The New Automation page. It is a page under Automations, not a dialog. */
export function NewAutomationPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { state: sidebarState } = useSidebar();
  const sidebarCollapsed = sidebarState === "collapsed";
  const clearsWindowControls = isDesktopShell && sidebarCollapsed;
  const showsSidebarTrigger = !isDesktopShell || sidebarCollapsed;
  const [saving, setSaving] = React.useState(false);

  const leave = (): void => {
    void navigate({ to: "/automations" });
  };

  return (
    <IslandGroup orientation="horizontal">
      <Island
        className="flex min-h-0 flex-col overflow-hidden"
        defaultSize="100%"
      >
        <div className="flex h-full min-h-0 flex-col">
          <header
            className={cn(
              "flex shrink-0 items-center gap-2 border-b border-border px-4 py-3.5 sm:px-5",
              clearsWindowControls ? "pl-20" : undefined
            )}
          >
            <SidebarTriggerSlot shown={showsSidebarTrigger} />
            <Button
              aria-label={t("automations.detail.back")}
              disabled={saving}
              onClick={leave}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <ArrowLeftIcon />
            </Button>
            <h1 className="min-w-0 flex-1 truncate font-semibold text-base">
              {t("automations.newAutomation")}
            </h1>
            <Button
              disabled={saving}
              onClick={leave}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t("automations.cancel")}
            </Button>
            <Button
              disabled={saving}
              form={CREATE_FORM_ID}
              loading={saving}
              size="sm"
              type="submit"
            >
              {t("automations.create")}
            </Button>
          </header>

          <AutomationForm
            automation={null}
            formId={CREATE_FORM_ID}
            onSaved={(saved) => {
              setSaving(false);
              void navigate({
                params: { automationId: saved.id },
                replace: true,
                search: {},
                to: "/automations/$automationId",
              });
            }}
            onSavingChange={setSaving}
            showEnabled={false}
          />
        </div>
      </Island>
    </IslandGroup>
  );
}
