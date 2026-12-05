/** The order the renderer's Access Token is resolved in, and what each branch answers. */
import { describe, expect, test, vi } from "vitest";

import { resolveRendererToken } from "../src/renderer-token";

/** A source that reports the token this run minted only after the server is up. */
const sourceOf = (options: {
  readonly accessToken?: () => string | undefined;
  readonly remember?: (token: string) => void;
  readonly storedToken?: () => string | undefined;
  readonly waitForServer?: () => Promise<unknown>;
}) => ({
  accessToken: options.accessToken ?? (() => {}),
  rememberToken: options.remember ?? (() => {}),
  storedToken: options.storedToken ?? (() => {}),
  waitForServer: options.waitForServer ?? (() => Promise.resolve()),
});

describe(resolveRendererToken, () => {
  test("reads the minted token only after the server reports ready", async () => {
    let started = false;

    const token = await resolveRendererToken(
      sourceOf({
        accessToken: () => (started ? "minted" : undefined),
        waitForServer: () => {
          started = true;

          return Promise.resolve();
        },
      })
    );

    // Reading it first would have answered undefined on a first install.
    expect(token).toBe("minted");
  });

  test("keeps the token it hands to the renderer", async () => {
    const remember = vi.fn<(token: string) => void>();

    await resolveRendererToken(
      sourceOf({ accessToken: () => "minted", remember })
    );

    expect(remember).toHaveBeenCalledWith("minted");
  });

  test("offers the token a previous run kept when this run minted none", async () => {
    const token = await resolveRendererToken(
      sourceOf({ storedToken: () => "kept" })
    );

    expect(token).toBe("kept");
  });

  test("prefers the token this run minted", async () => {
    const token = await resolveRendererToken(
      sourceOf({ accessToken: () => "minted", storedToken: () => "kept" })
    );

    expect(token).toBe("minted");
  });

  test("answers anyway when the server never reports ready", async () => {
    const token = await resolveRendererToken(
      sourceOf({
        storedToken: () => "kept",
        waitForServer: () => Promise.reject(new Error("the server died")),
      })
    );

    // A page that hangs on a rejected request never shows the sign-in screen.
    expect(token).toBe("kept");
  });

  test("reports none when there is nothing to hand over", async () => {
    await expect(resolveRendererToken(sourceOf({}))).resolves.toBeUndefined();
  });
});
