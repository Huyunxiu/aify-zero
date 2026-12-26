import { APP_SCHEME, SANDBOX_SCHEME } from "@workspace/shared/app-url";
import { protocol } from "electron";

/**
 * Register custom privileged schemes once before `app.whenReady()`.
 *
 * Electron allows only one `registerSchemesAsPrivileged` call, so `aify-app`
 * and `aify-sandbox` are registered together with distinct origins.
 */
export const registerAppScheme = (): void => {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        codeCache: true,
      },
    },
    {
      scheme: SANDBOX_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
};
