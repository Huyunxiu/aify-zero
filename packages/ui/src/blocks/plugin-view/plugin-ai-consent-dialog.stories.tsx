import type { Meta, StoryObj } from "@storybook/react-vite";

import { PluginAiConsentDialog } from "./plugin-ai-consent-dialog";

const noop = () => undefined;

const meta: Meta<typeof PluginAiConsentDialog> = {
  title: "Blocks/PluginView/PluginAiConsentDialog",
  component: PluginAiConsentDialog,
  args: {
    open: true,
    title: "Flashcard Tutor",
    modelName: "openai/gpt-5",
    onAllow: noop,
    onDeny: noop,
  },
};

export default meta;

type Story = StoryObj<typeof PluginAiConsentDialog>;

export const Default: Story = {};
