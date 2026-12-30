import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./alert-dialog";
import { Button } from "./button";

function AlertDialogStory({
  showDivider,
  size,
}: {
  readonly showDivider: boolean;
  readonly size: "default" | "sm";
}) {
  const [open, setOpen] = useState(true);
  const { t } = useTranslation();

  return (
    <div className="grid min-h-screen place-items-center bg-background p-6">
      <Button
        onClick={() => {
          setOpen(true);
        }}
        variant="outline"
      >
        Open dialog
      </Button>
      <AlertDialog onOpenChange={setOpen} open={open}>
        <AlertDialogContent size={size}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sessions.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sessions.deleteDescription", {
                title: t("sessions.untitled"),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter showDivider={showDivider}>
            <AlertDialogCancel>{t("sessions.deleteCancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setOpen(false);
              }}
              variant="destructive"
            >
              {t("sessions.deleteConfirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const meta = {
  title: "Components/Alert Dialog",
  component: AlertDialogStory,
  args: {
    showDivider: false,
    size: "default",
  },
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta<typeof AlertDialogStory>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Divided: Story = {
  name: "With divider",
  args: {
    showDivider: true,
  },
};

export const Small: Story = {
  args: {
    size: "sm",
  },
};

export const SmallDivided: Story = {
  name: "Small with divider",
  args: {
    showDivider: true,
    size: "sm",
  },
};
