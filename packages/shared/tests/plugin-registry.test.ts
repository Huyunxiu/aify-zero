import {
  isBuiltinRegistryNamespace,
  isFloatingVersionPin,
  isValidGitCommitSha,
  isValidRegistryNamespace,
  isValidSemverRange,
  satisfiesSemverRange,
  selectMaxSatisfyingVersion,
} from "@workspace/shared/plugin";
import { describe, expect, it } from "vitest";

describe("plugin registry shared primitives", () => {
  it("validates Registry namespaces and built-in presets", () => {
    expect({
      valid: [
        isValidRegistryNamespace("@acme"),
        isValidRegistryNamespace("@my-store-1"),
      ],
      invalid: [
        isValidRegistryNamespace("acme"),
        isValidRegistryNamespace("@Acme"),
        isValidRegistryNamespace("@bad--name"),
      ],
      builtins: [
        isBuiltinRegistryNamespace("@skills"),
        isBuiltinRegistryNamespace("@mcp"),
        isBuiltinRegistryNamespace("@official"),
        isBuiltinRegistryNamespace("@acme"),
      ],
    }).toStrictEqual({
      valid: [true, true],
      invalid: [false, false, false],
      builtins: [true, true, true, false],
    });
  });

  it("validates Git commit SHAs and rejects floating pins", () => {
    expect({
      shas: [
        isValidGitCommitSha("a".repeat(40)),
        isValidGitCommitSha(`${"0123456789abcdef".repeat(2)}01234567`),
        isValidGitCommitSha("A".repeat(40)),
        isValidGitCommitSha("short"),
      ],
      floating: [
        isFloatingVersionPin("latest"),
        isFloatingVersionPin("@latest"),
        isFloatingVersionPin("pkg@latest"),
        isFloatingVersionPin("*"),
        isFloatingVersionPin("main"),
        isFloatingVersionPin("1.2.3"),
        isFloatingVersionPin("^1.2.3"),
      ],
    }).toStrictEqual({
      shas: [true, true, false, false],
      floating: [true, true, true, true, true, false, false],
    });
  });

  it("evaluates SemVer range validity and matching", () => {
    expect({
      valid: [
        isValidSemverRange("^1.2.3"),
        isValidSemverRange(">=1.0.0 <2.0.0"),
        isValidSemverRange("~1.2"),
        isValidSemverRange("1.x"),
        isValidSemverRange("latest"),
        isValidSemverRange("@latest"),
        isValidSemverRange("* || *"),
      ],
      caret: [
        satisfiesSemverRange("1.5.0", "^1.2.3"),
        satisfiesSemverRange("2.0.0", "^1.2.3"),
        satisfiesSemverRange("0.2.5", "^0.2.3"),
        satisfiesSemverRange("0.3.0", "^0.2.3"),
      ],
      tildeAndComparators: [
        satisfiesSemverRange("1.2.9", "~1.2.3"),
        satisfiesSemverRange("1.3.0", "~1.2.3"),
        satisfiesSemverRange("1.9.0", ">=1.2.0 <2.0.0"),
        satisfiesSemverRange("2.0.0", ">=1.2.0 <2.0.0"),
        satisfiesSemverRange("2.1.0", "^1.0.0 || ^2.0.0"),
        satisfiesSemverRange("1.4.2", "1.x"),
        satisfiesSemverRange("2.0.0", "1.x"),
      ],
    }).toStrictEqual({
      valid: [true, true, true, true, false, false, false],
      caret: [true, false, true, false],
      tildeAndComparators: [true, false, true, false, true, true, false],
    });
  });

  it("picks the highest version satisfying all combined constraints", () => {
    const versions = ["1.0.0", "1.2.0", "1.5.3", "2.0.0"];
    expect(
      selectMaxSatisfyingVersion(versions, ["^1.0.0", ">=1.2.0 <1.6.0"])
    ).toBe("1.5.3");
    expect(
      selectMaxSatisfyingVersion(versions, ["^1.0.0", "^2.0.0"])
    ).toBeNull();
  });
});
