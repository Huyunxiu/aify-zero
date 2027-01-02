import { describe, expect, test } from "vitest";

import {
  buildPairingCommands,
  normalizeHttpOrigin,
  posixSingleQuote,
} from "../src/brain-access";

describe("shared brain-access contracts", () => {
  test("normalizes bare HTTP(S) origins and rejects paths, credentials, or invalid schemes", () => {
    expect({
      https: normalizeHttpOrigin("https://Brain.Example.com:8443/"),
      lan: normalizeHttpOrigin("http://192.168.1.20:18086"),
    }).toStrictEqual({
      https: "https://brain.example.com:8443",
      lan: "http://192.168.1.20:18086",
    });

    expect(() => normalizeHttpOrigin("https://example.com/subpath")).toThrow(
      /bare origin/u
    );
    expect(() => normalizeHttpOrigin("https://user:pass@example.com")).toThrow(
      /bare origin/u
    );
    expect(() => normalizeHttpOrigin("wss://relay.example.com")).toThrow(
      /http:\/\/ or https:\/\//u
    );
    expect(() => normalizeHttpOrigin("not-a-url")).toThrow(/absolute/u);
  });

  test("builds consistent pairing commands and deep link for any candidate endpoint without re-minting code", () => {
    const first = buildPairingCommands({
      brainOrigin: "http://192.168.1.10:18086/",
      code: "aify-pair-abc123",
      brainId: "aify_br_test123",
      name: "Alex's Mac",
    });
    const switched = buildPairingCommands({
      brainOrigin: "https://brain.example.com",
      code: "aify-pair-abc123",
      brainId: "aify_br_test123",
      name: "Alex's Mac",
    });

    expect({
      origin: first.brainOrigin,
      hasSh: first.installShCommand.includes(
        "http://192.168.1.10:18086/api/worker/install.sh?code=aify-pair-abc123"
      ),
      hasPs1: first.installPs1Command.includes(
        "http://192.168.1.10:18086/api/worker/install.ps1?code=aify-pair-abc123"
      ),
      hasCli: first.cliCommand.includes(
        `aify worker join 'http://192.168.1.10:18086' 'aify-pair-abc123' --name ${posixSingleQuote("Alex's Mac")}`
      ),
      deepLink: first.deepLink,
    }).toStrictEqual({
      origin: "http://192.168.1.10:18086",
      hasSh: true,
      hasPs1: true,
      hasCli: true,
      deepLink:
        "aify://pair?origin=http%3A%2F%2F192.168.1.10%3A18086&code=aify-pair-abc123&brainId=aify_br_test123&name=Alex%27s+Mac",
    });

    // Switching origin updates every command and the deep link while keeping the exact same code.
    expect({
      hasSh: switched.installShCommand.includes("https://brain.example.com"),
      hasPs1: switched.installPs1Command.includes("https://brain.example.com"),
      hasCli: switched.cliCommand.includes("'https://brain.example.com'"),
      keepsCode: switched.deepLink.includes("code=aify-pair-abc123"),
      updatedOrigin: switched.deepLink.includes(
        "origin=https%3A%2F%2Fbrain.example.com"
      ),
    }).toStrictEqual({
      hasSh: true,
      hasPs1: true,
      hasCli: true,
      keepsCode: true,
      updatedOrigin: true,
    });
  });
});
