import type { Meta, StoryObj } from "@storybook/react-vite";
import type { DesktopUpdateSnapshot } from "@workspace/shared/desktop-update";
import { SidebarProvider } from "@workspace/ui/components/sidebar";

import {
  createStaticDesktopUpdateUpdater,
  updateStorySidebarWorstCaseSnapshot,
  updateStorySnapshots,
} from "../../../.storybook/fixtures/desktop-update";
import { NavBottomContent } from "./nav-bottom";

type SidebarUpdateItemStoryArgs = {
  readonly snapshot: DesktopUpdateSnapshot;
};

const noop = (): void => undefined;

const SIDEBAR_STATES: readonly [string, DesktopUpdateSnapshot][] = [
  ["Available", updateStorySnapshots.available],
  ["Downloading", updateStorySnapshots.downloading],
  ["Verifying", updateStorySnapshots.verifying],
  ["Ready", updateStorySnapshots.ready],
];

const SidebarFrame = ({
  snapshot,
}: {
  readonly snapshot: DesktopUpdateSnapshot;
}) => (
  <SidebarProvider className="min-h-0 w-auto">
    <div className="flex h-40 w-(--sidebar-width) flex-col justify-end bg-sidebar p-2 text-sidebar-foreground">
      <NavBottomContent
        activeSection="bots"
        onOpenSettings={noop}
        onSectionChange={noop}
        updater={createStaticDesktopUpdateUpdater(snapshot)}
      />
    </div>
  </SidebarProvider>
);

const SidebarStatesStory = () => (
  <div className="grid grid-cols-2 gap-8 bg-background p-8 xl:grid-cols-4">
    {SIDEBAR_STATES.map(([label, snapshot]) => (
      <section className="flex min-w-0 flex-col" key={label}>
        <p className="mx-2 mb-2 font-mono font-medium text-muted-foreground text-xs">
          {label}
        </p>
        <SidebarFrame snapshot={snapshot} />
      </section>
    ))}
  </div>
);

const meta = {
  title: "Blocks/SidebarUpdateItem",
  args: { snapshot: updateStorySnapshots.available },
  argTypes: { snapshot: { control: false } },
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <div className="flex min-h-screen bg-background p-8">
      <SidebarFrame snapshot={args.snapshot} />
    </div>
  ),
} satisfies Meta<SidebarUpdateItemStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Available: Story = {};

export const Downloading: Story = {
  args: { snapshot: updateStorySnapshots.downloading },
};

export const Verifying: Story = {
  args: { snapshot: updateStorySnapshots.verifying },
};

export const Ready: Story = {
  args: { snapshot: updateStorySnapshots.ready },
};

export const AllStates: Story = {
  render: () => <SidebarStatesStory />,
};

export const WorstCase: Story = {
  args: { snapshot: updateStorySidebarWorstCaseSnapshot },
};
