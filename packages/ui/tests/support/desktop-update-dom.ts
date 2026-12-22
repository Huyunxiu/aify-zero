import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";

export const flushAct = (run: () => void): Promise<void> =>
  act(() => {
    run();
    return Promise.resolve();
  });

export const mount = async (node: ReactNode) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  await flushAct(() => {
    root.render(node);
  });

  return {
    container,
    unmount: async () => {
      await flushAct(() => {
        root.unmount();
      });
      container.remove();
    },
  };
};

export const findButton = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(text)
  );
