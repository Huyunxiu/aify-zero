import type { Meta, StoryObj } from "@storybook/react-vite";
import { PlusIcon } from "@workspace/ui/icons";
import type { ChatStatus } from "ai";
import { useTranslation } from "react-i18next";
import { fn } from "storybook/test";

import { useSeededDraft } from "../../../.storybook/fixtures/draft";
import type { ComposerQuestion } from "../../../src/blocks/composer";
import {
  Composer,
  ComposerAddAttachments,
  ComposerAttachments,
  ComposerButton,
  ComposerEditor,
  ComposerFooter,
  ComposerSubmit,
  ComposerTools,
} from "../../../src/blocks/composer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../../../src/components/dropdown-menu";

/** What a story controls. The Draft is built from the two seed values. */
type ComposerStoryArgs = {
  /** How many image Attachments the Draft holds. */
  attachments: number;
  /** Whether the caller can take a send at all. */
  canSubmit: boolean;
  /** The text the editor holds. */
  text: string;
  /** The submit state the send feedback shows. */
  status: ChatStatus;
  onSubmit: (question: ComposerQuestion) => void;
};

const LONG_TEXT = [
  "Review the session bottom area and tell me what a reader misses:",
  "1. The missing-model warning banner.",
  "2. The queued inbox items above the Composer.",
  "3. The Background Dock chips.",
  "4. The steering and follow-up toggle while a turn runs.",
  "5. The stop menu with its two choices.",
  "6. The Context Occupancy gauge of a nearly full window.",
].join("\n");

const ComposerStory = ({
  attachments,
  canSubmit,
  onSubmit,
  status,
  text,
}: ComposerStoryArgs) => {
  const { t } = useTranslation();
  const draft = useSeededDraft({ attachments, text });

  return (
    <div className="mx-auto w-full max-w-3xl p-6">
      <Composer
        canSubmit={canSubmit}
        draft={draft}
        multiple
        onSubmit={onSubmit}
      >
        <ComposerAttachments />
        <ComposerEditor commands={[]} skills={[]} />
        <ComposerFooter>
          <ComposerTools>
            <DropdownMenu>
              <DropdownMenuTrigger render={<ComposerButton />}>
                <PlusIcon className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-max">
                <ComposerAddAttachments />
              </DropdownMenuContent>
            </DropdownMenu>
          </ComposerTools>
          <ComposerSubmit label={t("composer.send.default")} status={status} />
        </ComposerFooter>
      </Composer>
    </div>
  );
};

const meta = {
  title: "Blocks/Composer",
  args: {
    attachments: 0,
    canSubmit: true,
    onSubmit: fn(),
    status: "ready",
    text: "",
  },
  argTypes: {
    onSubmit: { control: false },
    status: {
      control: "select",
      options: ["ready", "submitted", "streaming", "error"],
    },
  },
  parameters: { layout: "padded" },
  render: (args) => <ComposerStory {...args} />,
} satisfies Meta<ComposerStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Nothing yet: the placeholder shows and the send is disabled. */
export const Empty: Story = {};

/** A Draft with text, and a send that is ready. */
export const WithDraft: Story = {
  args: {
    text: "Explain why the Storybook workbench stays out of `vp run ready`.",
  },
};

/** Image Attachments beside the text; remove one to see the grid close. */
export const WithAttachments: Story = {
  args: {
    attachments: 3,
    text: "Compare these three screenshots of the footer.",
  },
};

/** A send in flight: the submit button shows the spinner. */
export const Submitted: Story = {
  args: { status: "submitted", text: "Write the ADR." },
};

/** A failed send: the submit button shows the error mark. */
export const Error: Story = {
  args: { status: "error", text: "Write the ADR." },
};

/** No Model chosen: the Composer takes no send, and the text stays. */
export const CannotSubmit: Story = {
  args: {
    canSubmit: false,
    text: "This text stays, but the send is disabled.",
  },
};

/** The limits: a long multi-line text and many Attachments at once. */
export const WorstCase: Story = {
  args: { attachments: 9, text: LONG_TEXT },
};
