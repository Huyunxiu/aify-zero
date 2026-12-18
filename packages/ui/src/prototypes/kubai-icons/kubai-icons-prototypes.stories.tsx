import type { Meta, StoryObj } from "@storybook/react-vite";

import { KubaiIconsPrototype } from "./kubai-icons-prototype";

const meta = {
  title: "Prototypes/Kubai Icons",
  component: KubaiIconsPrototype,
  parameters: {
    controls: { disable: true },
    layout: "fullscreen",
  },
} satisfies Meta<typeof KubaiIconsPrototype>;

export default meta;

type Story = StoryObj<typeof meta>;

/** One session, with every icon in the selected Kubai drawing. */
export const Compare: Story = {
  name: "Compare",
};
