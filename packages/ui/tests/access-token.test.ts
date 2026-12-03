/**
 * This device's Access Token, as the page sees it.
 *
 * The token is the whole credential: it reaches the server in a header and a
 * subprotocol, and nothing arrives from the browser on its own. These cases pin
 * the three places it can come from (page storage, the sign-in address, the
 * desktop shell), the order they are tried in, and the one thing the sign-in
 * address must not leave behind.
 */
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  accessTokenHeaders,
  ensureAccessToken,
  forgetAccessToken,
  readAccessToken,
  readAccessTokenFromUrl,
  storeAccessToken,
  stripAccessTokenFromUrl,
} from "../src/lib/access-token";
import { installStorage, memoryStorage } from "./support/memory-storage";
import type { MemoryStorage } from "./support/memory-storage";

/** A storage that throws on every call, like one a browser blocks. */
const refusingStorage: MemoryStorage = {
  entries: () => ({}),
  getItem: () => {
    throw new Error("storage is blocked");
  },
  removeItem: () => {
    throw new Error("storage is blocked");
  },
  setItem: () => {
    throw new Error("storage is blocked");
  },
};

interface BrowserOptions {
  readonly href?: string;
  readonly shellToken?: string;
  readonly storage?: MemoryStorage;
}

const replaceState =
  vi.fn<(data: unknown, unused: string, url?: string | URL | null) => void>();

const original = {
  desktop: (globalThis as { aifyDesktop?: unknown }).aifyDesktop,
  history: (globalThis as { history?: unknown }).history,
  localStorage: (globalThis as { localStorage?: unknown }).localStorage,
  location: (globalThis as { location?: unknown }).location,
};

const define = (key: string, value: unknown): void => {
  Object.defineProperty(globalThis, key, { configurable: true, value });
};

/** Install one page: an address, page storage, and optionally the shell. */
const install = ({
  href = "http://127.0.0.1:3000/",
  shellToken,
  storage = memoryStorage(),
}: BrowserOptions = {}): MemoryStorage => {
  replaceState.mockClear();
  define("location", { href });
  define("history", { replaceState, state: { index: 3 } });
  installStorage(storage);

  if (shellToken === undefined) {
    Reflect.deleteProperty(globalThis, "aifyDesktop");
  } else {
    define("aifyDesktop", {
      accessToken: () => Promise.resolve(shellToken),
    });
  }

  return storage;
};

describe("this device's Access Token", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    define("aifyDesktop", original.desktop);
    define("history", original.history);
    define("localStorage", original.localStorage);
    define("location", original.location);
  });

  describe("the stored token", () => {
    test("reads what the app stored", () => {
      install();

      storeAccessToken("token-1");

      expect(readAccessToken()).toBe("token-1");
    });

    test("treats an empty value as no token", () => {
      install();

      storeAccessToken("   ");

      expect(readAccessToken()).toBeUndefined();
    });

    test("survives a storage that refuses to answer", () => {
      install({ storage: refusingStorage });

      expect(readAccessToken()).toBeUndefined();
    });

    test("writes under the one key and forgets it again", () => {
      const storage = install();

      storeAccessToken("token-2");

      // The key is part of the contract: changing it signs every device out.
      expect(storage.entries()).toStrictEqual({
        "aify.access-token": "token-2",
      });

      forgetAccessToken();

      expect(storage.entries()).toStrictEqual({});
    });
  });

  describe("the token in the sign-in address", () => {
    test("reads the parameter", () => {
      install({ href: "http://127.0.0.1:3000/?token=token-3" });

      expect(readAccessTokenFromUrl()).toBe("token-3");
    });

    test("reports none when the address carries none", () => {
      install();

      expect(readAccessTokenFromUrl()).toBeUndefined();
    });

    test("strips the parameter and keeps the rest of the address", () => {
      install({ href: "http://127.0.0.1:3000/sessions?token=token-4&tab=2" });

      stripAccessTokenFromUrl();

      expect(replaceState).toHaveBeenCalledOnce();

      const written = replaceState.mock.calls.at(0)?.at(2);

      expect(String(written)).toBe("http://127.0.0.1:3000/sessions?tab=2");
    });

    test("leaves the history state alone", () => {
      install({ href: "http://127.0.0.1:3000/?token=token-5" });

      stripAccessTokenFromUrl();

      expect(replaceState).toHaveBeenCalledWith(
        { index: 3 },
        "",
        expect.anything()
      );
    });

    test("survives a document that refuses to rewrite its address", () => {
      install({ href: "http://127.0.0.1:3000/?token=token-7" });

      replaceState.mockImplementation(() => {
        throw new Error("the document refuses to rewrite its address");
      });

      // The gate has already stored the token; a refused rewrite must not leave
      // it stuck on its checking state.
      expect(() => {
        stripAccessTokenFromUrl();
      }).not.toThrow();
    });

    test("does not touch history when the address carries no token", () => {
      install({ href: "http://127.0.0.1:3000/sessions?tab=2" });

      stripAccessTokenFromUrl();

      expect(replaceState).not.toHaveBeenCalled();
    });
  });

  describe("the token this device presents", () => {
    test("prefers the stored one", async () => {
      install({
        href: "http://127.0.0.1:3000/?token=from-url",
        shellToken: "from-shell",
      });

      storeAccessToken("stored");

      await expect(ensureAccessToken()).resolves.toBe("stored");
    });

    test("takes the one the sign-in address carried", async () => {
      install({
        href: "http://127.0.0.1:3000/?token=from-url",
        shellToken: "from-shell",
      });

      await expect(ensureAccessToken()).resolves.toBe("from-url");
    });

    test("asks the desktop shell on a fresh install", async () => {
      install({ shellToken: "from-shell" });

      await expect(ensureAccessToken()).resolves.toBe("from-shell");
    });

    test("reports none when nothing holds one", async () => {
      install();

      await expect(ensureAccessToken()).resolves.toBeUndefined();
    });

    test("does not store the token it only read", async () => {
      const storage = install({
        href: "http://127.0.0.1:3000/?token=from-url",
      });

      await ensureAccessToken();

      // Storing is the gate's decision, after the server accepts the token.
      expect(storage.entries()).toStrictEqual({});
    });

    test("builds the header that presents it", () => {
      install();

      storeAccessToken("token-6");

      expect(accessTokenHeaders()).toStrictEqual({
        authorization: "Bearer token-6",
      });
    });

    test("builds no header while nothing holds one", () => {
      install();

      expect(accessTokenHeaders()).toStrictEqual({});
    });
  });
});
