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
  readPastedCredential,
  readSignInTicketFromUrl,
  redeemSignInTicket,
  storeAccessToken,
  stripAccessTokenFromUrl,
  stripSignInTicketFromUrl,
} from "../src/lib/transport/access-token";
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
  document: (globalThis as { document?: unknown }).document,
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
  define("document", { baseURI: href });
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

describe(redeemSignInTicket, () => {
  test("answers the token the exchange returned", async () => {
    install();

    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ token: "exchanged-2" }))
    );

    await expect(redeemSignInTicket("ticket-6")).resolves.toBe("exchanged-2");
  });

  test("spends the ticket once when two callers ask at the same time", async () => {
    install();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ token: "exchanged-3" }));

    vi.stubGlobal("fetch", fetchMock);

    // React runs an effect twice on mount, so the gate asks twice at once. A
    // second exchange would spend a ticket the first already spent, and the page
    // would report a working link as expired.
    const answers = await Promise.all([
      redeemSignInTicket("ticket-8"),
      redeemSignInTicket("ticket-8"),
    ]);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(answers).toStrictEqual(["exchanged-3", "exchanged-3"]);
  });

  test("answers nothing when the server never replied", async () => {
    install();

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"))
    );

    await expect(redeemSignInTicket("ticket-7")).resolves.toBeUndefined();
  });
});

describe("this device's Access Token", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    define("aifyDesktop", original.desktop);
    define("document", original.document);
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

  describe("the ticket in the sign-in address", () => {
    test("reads the parameter under its own name", () => {
      install({ href: "http://127.0.0.1:3000/?ticket=ticket-1" });

      expect(readSignInTicketFromUrl()).toBe("ticket-1");
    });

    test("strips only the ticket and keeps the rest of the address", () => {
      install({ href: "http://127.0.0.1:3000/sessions?ticket=ticket-2&tab=2" });

      stripSignInTicketFromUrl();

      const written = replaceState.mock.calls.at(0)?.at(2);

      expect(String(written)).toBe("http://127.0.0.1:3000/sessions?tab=2");
    });

    test("does not touch history when the address carries no ticket", () => {
      install({ href: "http://127.0.0.1:3000/?token=token-3" });

      stripSignInTicketFromUrl();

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

    test("exchanges a ticket for a token it does not store", async () => {
      const storage = install({
        href: "http://127.0.0.1:3000/?ticket=ticket-4",
      });
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ token: "exchanged" }));

      vi.stubGlobal("fetch", fetchMock);

      await expect(ensureAccessToken()).resolves.toBe("exchanged");

      const [address, init] = fetchMock.mock.calls[0] ?? [];

      // The ticket rides in the header, and the address names the exchange.
      expect(address).toHaveProperty(
        "href",
        "http://127.0.0.1:3000/api/auth/redeem"
      );
      expect(
        (init?.headers as Record<string, string> | undefined)?.authorization
      ).toBe("Bearer ticket-4");

      // Storing is the gate's decision, after the exchange answered.
      expect(storage.entries()).toStrictEqual({});

      // The exchange spent the ticket, so the address must not offer it again.
      const stripped = replaceState.mock.calls.at(0)?.at(2);

      expect(String(stripped)).toBe("http://127.0.0.1:3000/");
    });

    test("reports nothing when the exchange refuses the ticket", async () => {
      install({
        href: "http://127.0.0.1:3000/?ticket=ticket-5",
        shellToken: "from-shell",
      });

      vi.stubGlobal(
        "fetch",
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(Response.json({}, { status: 401 }))
      );

      // A refused ticket must not fall through to another credential: that would
      // make the sign-in wall say "anonymous" while the link is why we are here.
      await expect(ensureAccessToken()).resolves.toBeUndefined();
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

describe(readPastedCredential, () => {
  test("reads the ticket out of a pasted Sign-in Link", () => {
    expect(
      readPastedCredential("http://127.0.0.1:3000/?ticket=ticket-9")
    ).toStrictEqual({ ticket: "ticket-9" });
  });

  test("reads a token out of a legacy link", () => {
    expect(
      readPastedCredential("http://127.0.0.1:3000/?token=token-9")
    ).toStrictEqual({ token: "token-9" });
  });

  test("prefers the ticket when the address carries both", () => {
    expect(
      readPastedCredential(
        "http://127.0.0.1:3000/?token=token-9&ticket=ticket-9"
      )
    ).toStrictEqual({ ticket: "ticket-9" });
  });

  test("answers nothing for an address that carries neither", () => {
    expect(readPastedCredential("http://127.0.0.1:3000/")).toBeUndefined();
  });

  test("answers nothing for something that is not an address", () => {
    expect(readPastedCredential("ticket-9")).toBeUndefined();
    expect(readPastedCredential("   ")).toBeUndefined();
  });

  test("ignores a parameter with an empty value", () => {
    expect(
      readPastedCredential("http://127.0.0.1:3000/?ticket=")
    ).toBeUndefined();
  });
});
