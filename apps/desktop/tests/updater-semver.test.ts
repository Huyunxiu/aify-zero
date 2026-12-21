import { describe, expect, it } from "vitest";

import {
  compareSemVer,
  defaultChannelForVersion,
  isNewerVersion,
  isPrereleaseVersion,
  parseSemVer,
} from "../src/updater/semver";

describe("updater semver", () => {
  it("parses valid versions with optional leading v and ignores build metadata", () => {
    expect(parseSemVer("v0.0.1-beta.2+build.9")).toStrictEqual({
      major: 0,
      minor: 0,
      patch: 1,
      prerelease: ["beta", 2],
    });
    expect(parseSemVer("1.2.3")).toStrictEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: [],
    });
    expect(parseSemVer("not-a-version")).toBeNull();
    expect(parseSemVer("0.1")).toBeNull();
  });

  it("orders prereleases and final releases per SemVer 2.0.0", () => {
    const ordered = [
      "0.0.1-alpha.1",
      "0.0.1-beta.1",
      "0.0.1-beta.2",
      "0.0.1-beta.10",
      "0.0.1",
      "0.0.2-beta.1",
      "0.0.2",
      "0.1.0",
    ];

    for (let i = 0; i < ordered.length; i += 1) {
      expect(compareSemVer(ordered[i], ordered[i])).toBe(0);
      for (let j = i + 1; j < ordered.length; j += 1) {
        expect(compareSemVer(ordered[i], ordered[j])).toBeLessThan(0);
        expect(compareSemVer(ordered[j], ordered[i])).toBeGreaterThan(0);
      }
    }
  });

  it("checks newer versions strictly and never allows downgrades", () => {
    expect(isNewerVersion("v0.0.1-beta.2", "0.0.1-beta.1")).toBeTruthy();
    expect(isNewerVersion("0.0.1", "0.0.1-beta.10")).toBeTruthy();
    expect(isNewerVersion("0.0.1-beta.1", "0.0.1-beta.1")).toBeFalsy();
    expect(isNewerVersion("0.0.1-beta.1", "0.0.1")).toBeFalsy();
    expect(isNewerVersion("invalid", "0.0.1")).toBeFalsy();
  });

  it("identifies prerelease versions and derives the default Update Channel", () => {
    expect(isPrereleaseVersion("0.0.1-beta.1")).toBeTruthy();
    expect(isPrereleaseVersion("0.0.1")).toBeFalsy();
    expect(defaultChannelForVersion("0.0.1-beta.1")).toBe("beta");
    expect(defaultChannelForVersion("0.0.1")).toBe("stable");
  });
});
