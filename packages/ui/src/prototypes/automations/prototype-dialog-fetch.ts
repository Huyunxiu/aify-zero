type AutomationSaveEvent = {
  readonly path: string;
  readonly input: unknown;
};

type AutomationSaveHandler = (event: AutomationSaveEvent) => unknown;

let saveHandler: AutomationSaveHandler | null = null;
let installed = false;

/**
 * Lets the prototype Automation dialog answer its own save request.
 *
 * The production dialog sends Automation writes through its own client. The
 * prototype replaces the response while the dialog is open and clears the
 * handler as soon as it closes.
 */
export const setPrototypeAutomationSaveHandler = (
  handler: AutomationSaveHandler
): (() => void) => {
  saveHandler = handler;

  return () => {
    if (saveHandler === handler) {
      saveHandler = null;
    }
  };
};

/**
 * Installs the save bridge before the production client captures `fetch`.
 *
 * Storybook runs this once from the preview module. Other requests pass through
 * unchanged, and the bridge is active only while the prototype dialog is open.
 */
export const installPrototypeAutomationFetch = (): void => {
  if (installed || typeof window === "undefined") {
    return;
  }

  installed = true;

  const originalFetch = window.fetch;

  window.fetch = async (input, init) => {
    if (saveHandler !== null) {
      const request =
        input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;

      if (
        path === "/api/rpc/automation/create" ||
        path === "/api/rpc/automation/update"
      ) {
        const envelope = JSON.parse(await request.clone().text()) as {
          readonly json?: unknown;
        };

        if (envelope.json !== undefined) {
          return Response.json({
            json: saveHandler({ input: envelope.json, path }),
          });
        }
      }
    }

    return await originalFetch(input, init);
  };
};
