/**
 * The oRPC client's module-level side effects and the headers each call carries.
 *
 * The request address is read when a request runs. At module top level it would
 * throw `ReferenceError` in node the moment anything imports this file, so pure
 * functions here could not be tested apart from it. The import test below locks
 * that down; the header tests lock down the credential the server reads.
 */
import { afterEach, describe, expect, test } from "vitest";

import { storeAccessToken } from "../src/lib/transport/access-token";
import { client, link, requestHeaders } from "../src/lib/transport/orpc";
import { installStorage, memoryStorage } from "./support/memory-storage";

const originalLocalStorage = (globalThis as { localStorage?: unknown })
  .localStorage;

/** Present one stored Access Token, or none when `token` is undefined. */
const storeToken = (token?: string): void => {
  installStorage(memoryStorage());

  if (token !== undefined) {
    storeAccessToken(token);
  }
};

describe("orpc client", () => {
  afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: originalLocalStorage,
    });
  });

  test("imports without a DOM", () => {
    expect(client).toBeDefined();
    expect(link).toBeDefined();
  });

  test("presents this device's Access Token on every call", () => {
    storeToken("token-1");

    expect(requestHeaders()).toMatchObject({
      authorization: "Bearer token-1",
    });
  });

  test("sends no credential while this device holds no token", () => {
    storeToken();

    // An honest 401 beats a request that pretends to be signed in.
    expect(requestHeaders()).not.toHaveProperty("authorization");
  });
});
