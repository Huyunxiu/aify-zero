import type { Meta, StoryObj } from "@storybook/react-vite";

import {
  AlertTriangleIcon,
  InfoIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "../icons";
import { Banner } from "./banner";
import { Button } from "./button";

const meta = {
  title: "Components/Banner",
  component: Banner,
} satisfies Meta<typeof Banner>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The four tones, in the order a page can use them. */
export const Tones: Story = {
  render: () => (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-2 p-6">
      <Banner icon={<InfoIcon className="size-4 shrink-0" />} tone="info">
        Information about the current state.
      </Banner>
      <Banner
        icon={<AlertTriangleIcon className="size-4 shrink-0" />}
        tone="warning"
      >
        A condition needs attention.
      </Banner>
      <Banner
        icon={<TriangleAlertIcon className="size-4 shrink-0" />}
        tone="destructive"
      >
        An action cannot continue.
      </Banner>
      <Banner
        icon={<ShieldCheckIcon className="size-4 shrink-0" />}
        tone="success"
      >
        The action completed.
      </Banner>
    </div>
  ),
};

/** One action sits at the end of the bar. */
export const WithAction: Story = {
  render: () => (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-2 p-6">
      <Banner
        action={
          <Button size="xs" type="button" variant="ghost">
            Show
          </Button>
        }
        icon={<InfoIcon className="size-4 shrink-0" />}
        tone="info"
      >
        2 automation runs wait for your answer.
      </Banner>
    </div>
  ),
};

/** A compact row keeps one 32px line with a small action. */
export const Compact: Story = {
  render: () => (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-2 p-6">
      <Banner
        action={
          <Button size="xs" type="button" variant="ghost">
            Continue
          </Button>
        }
        icon={<AlertTriangleIcon className="size-4 shrink-0" />}
        size="compact"
        tone="warning"
      >
        Run Guard stopped a repeated tool loop.
      </Banner>
    </div>
  ),
};
