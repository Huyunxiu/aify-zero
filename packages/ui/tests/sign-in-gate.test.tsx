// @vitest-environment happy-dom

import { act } from "react";
import * as React from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { SignInGate } from "../src/blocks/sign-in-gate";
import "../src/i18n";
import {
  readAccessToken,
  storeAccessToken,
} from "../src/lib/transport/access-token";
import { installStorage, memoryStorage } from "./support/memory-storage";

const STORED_TOKEN = "token-stored";
const REFUSED_TOKEN = "token-refused";
const URL_TOKEN = "token-legacy";
const TICKET = "ticket-current";
const STRICT_TICKET = "ticket-strict";
const FAILED_TICKET = "ticket-failed";
const MIXED_TICKET = "ticket-mixed";
const NEW_TOKEN = "token-new";
const ACCEPTED_TOKEN = "token-accepted";
const SIGNED_IN = "application content ready";

type FetchHandler = (
  authorization: string | undefined,
  path: string
) => Response | Promise<Response>;

const answer = (authorization: string | undefined, token: string): Response =>
  authorization === `Bearer ${token}`
    ? Response.json({})
    : Response.json({}, { status: 401 });

const installFetch = (handler: FetchHandler): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const href =
      input instanceof URL
        ? input.href
        : input instanceof Request
          ? input.url
          : input;
    const url = new URL(href, window.location.origin);
    const authorization = new Headers(init?.headers).get("authorization");

    return await handler(authorization ?? undefined, url.pathname);
  });

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
};

const acceptStoredAndTicket = (): ReturnType<typeof vi.fn> =>
  installFetch((authorization, path) => {
    if (path === "/api/auth/redeem") {
      return authorization === `Bearer ${TICKET}`
        ? Response.json({ token: NEW_TOKEN })
        : Response.json({}, { status: 401 });
    }

    if (path === "/api/rpc/lang") {
      return authorization === `Bearer ${NEW_TOKEN}` ||
        authorization === `Bearer ${STORED_TOKEN}`
        ? Response.json({})
        : Response.json({}, { status: 401 });
    }

    throw new Error(`unexpected request: ${path}`);
  });

describe(SignInGate, () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    installStorage(memoryStorage());
    window.history.replaceState({}, "", "/");
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    if (root !== undefined) {
      act(() => {
        root?.unmount();
      });
    }

    container.remove();
    window.history.replaceState({}, "", "/");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = (): void => {
    root = createRoot(container);

    act(() => {
      root?.render(
        <React.StrictMode>
          <SignInGate>
            <p>{SIGNED_IN}</p>
          </SignInGate>
        </React.StrictMode>
      );
    });
  };

  test("redeems a valid ticket after the server refuses the stored token", async () => {
    window.history.replaceState({}, "", `/?ticket=${TICKET}`);
    storeAccessToken(REFUSED_TOKEN);
    const fetchMock = acceptStoredAndTicket();

    mount();

    await vi.waitFor(() => {
      expect(container.textContent).toContain(SIGNED_IN);
    });

    expect(readAccessToken()).toBe(NEW_TOKEN);
    expect(window.location.search).toBe("");
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/auth/redeem")
      )
    ).toHaveLength(1);
  });

  test("does not redeem the ticket when the stored token works", async () => {
    window.history.replaceState({}, "", `/?ticket=${TICKET}`);
    storeAccessToken(STORED_TOKEN);
    const fetchMock = acceptStoredAndTicket();

    mount();

    await vi.waitFor(() => {
      expect(container.textContent).toContain(SIGNED_IN);
    });

    expect(readAccessToken()).toBe(STORED_TOKEN);
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/auth/redeem")
      )
    ).toHaveLength(0);
  });

  test("redeems a valid ticket once when the page mounts in StrictMode", async () => {
    window.history.replaceState({}, "", `/?ticket=${STRICT_TICKET}`);
    const fetchMock = installFetch((authorization, path) => {
      if (path === "/api/auth/redeem") {
        return authorization === `Bearer ${STRICT_TICKET}`
          ? Response.json({ token: ACCEPTED_TOKEN })
          : Response.json({}, { status: 401 });
      }

      if (path === "/api/rpc/lang") {
        return answer(authorization, ACCEPTED_TOKEN);
      }

      throw new Error(`unexpected request: ${path}`);
    });

    mount();

    await vi.waitFor(() => {
      expect(container.textContent).toContain(SIGNED_IN);
    });

    expect(readAccessToken()).toBe(ACCEPTED_TOKEN);
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/auth/redeem")
      )
    ).toHaveLength(1);
  });

  test("tries an unused legacy URL token after the stored token is refused", async () => {
    window.history.replaceState({}, "", `/?token=${URL_TOKEN}`);
    storeAccessToken(REFUSED_TOKEN);
    const fetchMock = installFetch((authorization, path) => {
      if (path === "/api/rpc/lang") {
        return answer(authorization, URL_TOKEN);
      }

      throw new Error(`unexpected request: ${path}`);
    });

    mount();

    await vi.waitFor(() => {
      expect(container.textContent).toContain(SIGNED_IN);
    });

    expect(readAccessToken()).toBe(URL_TOKEN);
    expect(window.location.search).toBe("");
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/rpc/lang")
      )
    ).toHaveLength(2);
  });

  test("tries one URL credential when the address carries a token and a ticket", async () => {
    window.history.replaceState(
      {},
      "",
      `/?token=${URL_TOKEN}&ticket=${MIXED_TICKET}`
    );
    storeAccessToken(REFUSED_TOKEN);
    const fetchMock = installFetch((authorization, path) => {
      if (path === "/api/rpc/lang") {
        return answer(authorization, ACCEPTED_TOKEN);
      }

      throw new Error(`unexpected request: ${path}`);
    });

    mount();

    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "This sign-in link no longer works"
      );
    });

    expect(window.location.search).toBe("");
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/rpc/lang")
      )
    ).toHaveLength(2);
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/auth/redeem")
      )
    ).toHaveLength(0);
  });

  test("keeps the ticket when the first exchange fails", async () => {
    window.history.replaceState({}, "", `/?ticket=${FAILED_TICKET}`);
    const fetchMock = installFetch((authorization, path) => {
      if (path === "/api/auth/redeem") {
        return authorization === `Bearer ${FAILED_TICKET}`
          ? Response.json({}, { status: 401 })
          : Response.json({}, { status: 401 });
      }

      throw new Error(`unexpected request: ${path}`);
    });

    mount();

    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "This sign-in link no longer works"
      );
    });

    expect(window.location.search).toBe(`?ticket=${FAILED_TICKET}`);
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/auth/redeem")
      )
    ).toHaveLength(1);
  });

  test("refuses a rejected legacy URL token without retrying it", async () => {
    window.history.replaceState({}, "", `/?token=${REFUSED_TOKEN}`);
    const fetchMock = installFetch((authorization, path) => {
      if (path === "/api/rpc/lang") {
        return answer(authorization, ACCEPTED_TOKEN);
      }

      throw new Error(`unexpected request: ${path}`);
    });

    mount();

    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "This sign-in link no longer works"
      );
    });

    expect(readAccessToken()).toBeUndefined();
    expect(window.location.search).toBe("");
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/rpc/lang")
      )
    ).toHaveLength(1);
  });
});
