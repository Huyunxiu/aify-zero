import type { UpdateChannel } from "@workspace/shared/desktop-update";

/** Parsed SemVer 2.0.0 version without build metadata. */
export type ParsedSemVer = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (number | string)[];
};

const SEMVER_PATTERN =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENTIFIER = /^\d+$/;

/** Parse a SemVer version string, stripping an optional leading `v`. */
export function parseSemVer(input: string): ParsedSemVer | null {
  const match = SEMVER_PATTERN.exec(input.trim());
  if (match === null) {
    return null;
  }

  const [, rawMajor, rawMinor, rawPatch, rawPrerelease] = match;
  const major = Number(rawMajor);
  const minor = Number(rawMinor);
  const patch = Number(rawPatch);

  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }

  const prerelease: (number | string)[] = [];
  if (rawPrerelease !== undefined && rawPrerelease !== "") {
    for (const part of rawPrerelease.split(".")) {
      if (part === "") {
        return null;
      }
      prerelease.push(NUMERIC_IDENTIFIER.test(part) ? Number(part) : part);
    }
  }

  return { major, minor, patch, prerelease };
}

function comparePrerelease(
  left: readonly (number | string)[],
  right: readonly (number | string)[]
): number {
  if (left.length === 0 && right.length === 0) {
    return 0;
  }
  if (left.length === 0) {
    return 1;
  }
  if (right.length === 0) {
    return -1;
  }

  const maxLength = Math.max(left.length, right.length);
  for (let index = 0; index < maxLength; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) {
      return -1;
    }
    if (b === undefined) {
      return 1;
    }
    if (a === b) {
      continue;
    }
    if (typeof a === "number" && typeof b === "number") {
      return a < b ? -1 : 1;
    }
    if (typeof a === "number") {
      return -1;
    }
    if (typeof b === "number") {
      return 1;
    }
    return a < b ? -1 : 1;
  }

  return 0;
}

/** Compare two valid SemVer strings according to SemVer 2.0.0 precedence. */
export function compareSemVer(left: string, right: string): number {
  const parsedLeft = parseSemVer(left);
  const parsedRight = parseSemVer(right);
  if (parsedLeft === null || parsedRight === null) {
    throw new Error(`Invalid SemVer comparison: "${left}" vs "${right}"`);
  }

  if (parsedLeft.major !== parsedRight.major) {
    return parsedLeft.major < parsedRight.major ? -1 : 1;
  }
  if (parsedLeft.minor !== parsedRight.minor) {
    return parsedLeft.minor < parsedRight.minor ? -1 : 1;
  }
  if (parsedLeft.patch !== parsedRight.patch) {
    return parsedLeft.patch < parsedRight.patch ? -1 : 1;
  }

  return comparePrerelease(parsedLeft.prerelease, parsedRight.prerelease);
}

/** Return true when the version carries a SemVer prerelease suffix. */
export function isPrereleaseVersion(version: string): boolean {
  const parsed = parseSemVer(version);
  return parsed !== null && parsed.prerelease.length > 0;
}

/** Return true strictly when `candidate` is a valid SemVer newer than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  if (parseSemVer(candidate) === null || parseSemVer(current) === null) {
    return false;
  }

  return compareSemVer(candidate, current) > 0;
}

/** Derive the initial Update Channel from the installed application version. */
export function defaultChannelForVersion(version: string): UpdateChannel {
  return isPrereleaseVersion(version) ? "beta" : "stable";
}
