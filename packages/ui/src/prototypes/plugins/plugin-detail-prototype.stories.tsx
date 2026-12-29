import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";

import { PluginDetailPrototype } from "./plugin-detail-prototype";
import { setPrototypePluginMockActive } from "./plugin-detail-prototype-mock";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: Infinity },
  },
});

function PrototypeStory() {
  setPrototypePluginMockActive(true);

  useEffect(
    () => () => {
      setPrototypePluginMockActive(false);
    },
    []
  );

  return (
    <QueryClientProvider client={queryClient}>
      <PluginDetailPrototype />
    </QueryClientProvider>
  );
}

const meta = {
  title: "Prototypes/Plugins",
  component: PluginDetailPrototype,
  parameters: {
    controls: { disable: true },
    layout: "fullscreen",
  },
  render: () => <PrototypeStory />,
} satisfies Meta<typeof PluginDetailPrototype>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Detail: Story = {
  name: "Plugin detail",
};
