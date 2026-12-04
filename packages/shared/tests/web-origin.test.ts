/**
 * Where the web app is served, and the address that signs a device in.
 *
 * The server prints the address and the settings screen shows it, so both read
 * this module. A wrong answer here sends a phone to the development server, or
 * builds a link the page cannot read.
 */
import { describe, expect, test } from "vitest";

import {
  buildSignInUrl,
  PUBLIC_ORIGIN_ENV,
  resolvePublicOrigin,
  resolveWebOrigin,
  WEB_ORIGIN_ENV,
} from "../src/web-origin";

describe(resolvePublicOrigin, () => {
  test("reads the public origin a phone reaches", () => {
    expect(
      resolvePublicOrigin({ [PUBLIC_ORIGIN_ENV]: "https://aify.example.com" })
    ).toBe("https://aify.example.com");
  });

  test("answers nothing when the deployment publishes no origin", () => {
    expect(resolvePublicOrigin({})).toBeUndefined();
  });
});

describe(resolveWebOrigin, () => {
  test("takes the configured web origin", () => {
    expect(
      resolveWebOrigin({ [WEB_ORIGIN_ENV]: "https://aify.example.com" })
    ).toBe("https://aify.example.com");
  });

  test("refuses an origin with a path", () => {
    // A path makes the sign-in address ambiguous, so startup fails instead.
    expect(() =>
      resolveWebOrigin({ [WEB_ORIGIN_ENV]: "https://example.com/aify" })
    ).toThrow(/bare origin/u);
  });

  test("refuses a non-HTTP origin", () => {
    expect(() =>
      resolveWebOrigin({ [WEB_ORIGIN_ENV]: "file:///tmp/index.html" })
    ).toThrow(/bare origin/u);
  });
});

describe(buildSignInUrl, () => {
  test("carries the ticket under its own parameter", () => {
    const url = new URL(
      buildSignInUrl({
        ticket: "ticket-1",
        webOrigin: "http://127.0.0.1:3000",
      })
    );

    expect(url.searchParams.get("ticket")).toBe("ticket-1");

    // A ticket is not a token, and the page reads the two apart.
    expect(url.searchParams.has("token")).toBeFalsy();
    expect(url.origin).toBe("http://127.0.0.1:3000");
  });

  test("escapes a ticket that needs it", () => {
    const url = buildSignInUrl({
      ticket: "a+b/c=",
      webOrigin: "http://127.0.0.1:3000",
    });

    expect(url).toContain("ticket=a%2Bb%2Fc%3D");
  });
});
