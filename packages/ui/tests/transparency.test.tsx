// @vitest-environment happy-dom
import { createAgent } from "@ui-sdk/react/agent";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { describe, expect, test } from "vitest";

import { AppearanceSettings } from "../src/blocks/settings/appearance-settings";
import { ThemeProvider } from "../src/blocks/theme-provider";
import "../src/i18n";
import { installStorage, memoryStorage } from "./support/memory-storage";

describe("Appearance", () => {
  test("the UI agent can change Transparency and its level", async () => {
    installStorage(memoryStorage({ "transparency-level": "125" }));
    const agent = createAgent();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      flushSync(() => {
        root.render(
          <ThemeProvider>
            <AppearanceSettings />
          </ThemeProvider>
        );
      });
      const toggle = await agent.act({
        steps: [{ ref: "Transparency", action: "setChecked", args: [true] }],
      });
      expect(toggle).toMatchObject({ ok: true });
      expect(container.textContent).toContain("60%");
      const labels = agent
        .snapshot()
        .flatMap((entry) => ("label" in entry ? [entry.label] : []));
      expect(labels).toContain("Transparency level");
      const change = await agent.act({
        steps: [{ ref: "Transparency level", action: "setValue", args: [75] }],
      });
      expect(change).toMatchObject({ ok: true });
      expect(container.textContent).toContain("75%");
    } finally {
      root.unmount();
      container.remove();
    }
  });
});
