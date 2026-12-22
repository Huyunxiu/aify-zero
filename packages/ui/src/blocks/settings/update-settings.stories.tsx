import type { Meta, StoryObj } from "@storybook/react-vite";
import type { DesktopUpdateSnapshot } from "@workspace/shared/desktop-update";
import { useEffect, useState, useSyncExternalStore } from "react";

import {
  createInteractiveDesktopUpdateUpdater,
  createStaticDesktopUpdateUpdater,
  updateStorySnapshots,
  updateStoryWorstCaseSnapshot,
} from "../../../.storybook/fixtures/desktop-update";
import { UpdateSettings } from "./update-settings";

type UpdateSettingsStoryArgs = {
  readonly snapshot: DesktopUpdateSnapshot;
};

const SettingsPreview = ({
  snapshot,
}: {
  readonly snapshot: DesktopUpdateSnapshot;
}) => (
  <div className="mx-auto flex w-full max-w-2xl flex-col p-6">
    <UpdateSettings updater={createStaticDesktopUpdateUpdater(snapshot)} />
  </div>
);

const ALL_STATES: readonly [string, DesktopUpdateSnapshot][] = [
  ["Idle", updateStorySnapshots.idle],
  ["Checking", updateStorySnapshots.checking],
  ["Up to date", updateStorySnapshots.upToDate],
  ["Available", updateStorySnapshots.available],
  ["Downloading", updateStorySnapshots.downloading],
  ["Verifying", updateStorySnapshots.verifying],
  ["Ready", updateStorySnapshots.ready],
  ["Check error", updateStorySnapshots.checkError],
  ["Download error", updateStorySnapshots.downloadError],
];

const AllStatesStory = () => (
  <div className="grid grid-cols-1 gap-x-6 gap-y-8 p-6 lg:grid-cols-2 2xl:grid-cols-3">
    {ALL_STATES.map(([label, snapshot]) => (
      <section aria-label={label} className="flex min-w-0 flex-col" key={label}>
        <p className="mx-2 mb-2 font-mono font-medium text-muted-foreground text-xs">
          {label}
        </p>
        <UpdateSettings updater={createStaticDesktopUpdateUpdater(snapshot)} />
      </section>
    ))}
  </div>
);

function InteractiveFlowStory() {
  const [updater] = useState(createInteractiveDesktopUpdateUpdater);
  useEffect(() => () => updater.dispose(), [updater]);
  useSyncExternalStore(
    (listener) => updater.subscribe(listener),
    () => updater.getSnapshot()
  );

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col p-6">
      <UpdateSettings updater={updater} />
    </div>
  );
}

const meta = {
  title: "Blocks/Settings/UpdateSettings",
  args: { snapshot: updateStorySnapshots.idle },
  argTypes: { snapshot: { control: false } },
  parameters: { layout: "fullscreen" },
  render: (args) => <SettingsPreview snapshot={args.snapshot} />,
} satisfies Meta<UpdateSettingsStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Idle: Story = {};

export const Checking: Story = {
  args: { snapshot: updateStorySnapshots.checking },
};

export const UpToDate: Story = {
  args: { snapshot: updateStorySnapshots.upToDate },
};

export const Available: Story = {
  args: { snapshot: updateStorySnapshots.available },
};

export const Downloading: Story = {
  args: { snapshot: updateStorySnapshots.downloading },
};

export const Verifying: Story = {
  args: { snapshot: updateStorySnapshots.verifying },
};

export const Ready: Story = {
  args: { snapshot: updateStorySnapshots.ready },
};

export const CheckError: Story = {
  args: { snapshot: updateStorySnapshots.checkError },
};

export const DownloadError: Story = {
  args: { snapshot: updateStorySnapshots.downloadError },
};

export const AllStates: Story = {
  render: () => <AllStatesStory />,
};

export const InteractiveFlow: Story = {
  render: () => <InteractiveFlowStory />,
};

export const WorstCase: Story = {
  args: { snapshot: updateStoryWorstCaseSnapshot },
};
