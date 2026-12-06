/**
 * The development entry for the completion-notice demos.
 *
 * It mounts only the providers the page uses, so the page does not ask for a
 * server, a credential, or a model.
 */
import "@workspace/ui/styles/globals.css";
import { LangProvider } from "@workspace/ui/blocks/lang-provider";
import { ThemeProvider } from "@workspace/ui/blocks/theme-provider";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { NoticeDemo } from "./notice-demo";

const rootElement = document.querySelector("#root");

if (!rootElement) {
  throw new Error("Root element not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <ThemeProvider>
      <LangProvider>
        <NoticeDemo />
      </LangProvider>
    </ThemeProvider>
  </StrictMode>
);
