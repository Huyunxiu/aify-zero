import {
  DESKTOP_UPDATE_API_URL_ENV,
  DESKTOP_UPDATE_GITHUB_REPO,
  macUpdateManifestFilename,
  UpdateManifestSchema,
} from "@workspace/shared/desktop-update";
import type {
  UpdateChannel,
  UpdateManifest,
} from "@workspace/shared/desktop-update";
import { z } from "zod";

import { compareSemVer, isNewerVersion, isPrereleaseVersion } from "./semver";

const GitHubAssetSchema = z.object({
  name: z.string(),
  browser_download_url: z.url(),
});

const GitHubReleaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean().default(false),
  prerelease: z.boolean().default(false),
  published_at: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  assets: z.array(GitHubAssetSchema).default([]),
});

const GitHubReleasesArraySchema = z.array(GitHubReleaseSchema);

/** Candidate release resolved from the GitHub Releases API and its manifest asset. */
export type ResolvedUpdateRelease = {
  readonly version: string;
  readonly manifest: UpdateManifest;
  readonly releaseNotes?: string;
  readonly publishedAt?: string;
};

/** Options for querying GitHub Releases for the latest Update Manifest. */
export type CheckGitHubReleasesOptions = {
  readonly currentVersion: string;
  readonly channel: UpdateChannel;
  readonly arch: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
};

const REQUEST_HEADERS = {
  Accept: "application/vnd.github+json",
  "User-Agent": "Aify-Zero-Updater",
};

/** Resolve the GitHub Releases endpoint, allowing local rehearsal overrides. */
export function resolveUpdateApiUrl(
  env: NodeJS.ProcessEnv = process.env
): string {
  const override = env[DESKTOP_UPDATE_API_URL_ENV]?.trim();
  if (override !== undefined && override !== "") {
    return override;
  }

  return `https://api.github.com/repos/${DESKTOP_UPDATE_GITHUB_REPO.owner}/${DESKTOP_UPDATE_GITHUB_REPO.repo}/releases?per_page=100`;
}

function hasCustomUpdateApiUrl(env: NodeJS.ProcessEnv = process.env): boolean {
  const override = env[DESKTOP_UPDATE_API_URL_ENV]?.trim();
  return override !== undefined && override !== "";
}

function assertAllowedArchiveUrl(url: string, allowHttp: boolean): void {
  const parsed = new URL(url);
  if (parsed.protocol === "https:") {
    return;
  }
  if (allowHttp && parsed.protocol === "http:") {
    return;
  }
  throw new Error(
    `Refusing update archive URL with unsupported protocol "${parsed.protocol}"`
  );
}

/** Normalize a tag or version string by stripping an optional leading `v`. */
export function normalizeVersionTag(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
}

/**
 * Query GitHub Releases for the newest eligible release on the selected channel
 * and fetch its architecture-specific Update Manifest.
 */
export async function checkGitHubReleases(
  options: CheckGitHubReleasesOptions
): Promise<ResolvedUpdateRelease | null> {
  const fetchFn = options.fetchImpl ?? fetch;
  const apiUrl = resolveUpdateApiUrl(options.env);
  const manifestName = macUpdateManifestFilename(options.arch);

  const response = await fetchFn(apiUrl, {
    headers: REQUEST_HEADERS,
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(
      `Failed to check updates: HTTP ${response.status} ${response.statusText}`.trim()
    );
  }

  const releases = GitHubReleasesArraySchema.parse(await response.json());

  const candidates = releases
    .filter((release) => {
      if (release.draft) {
        return false;
      }
      const isPre = release.prerelease || isPrereleaseVersion(release.tag_name);
      if (options.channel === "stable" && isPre) {
        return false;
      }
      if (!isNewerVersion(release.tag_name, options.currentVersion)) {
        return false;
      }
      return release.assets.some((asset) => asset.name === manifestName);
    })
    .toSorted((left, right) => compareSemVer(right.tag_name, left.tag_name));

  const [selected] = candidates;
  if (selected === undefined) {
    return null;
  }

  const manifestAsset = selected.assets.find(
    (asset) => asset.name === manifestName
  );
  if (manifestAsset === undefined) {
    return null;
  }

  const manifestResponse = await fetchFn(manifestAsset.browser_download_url, {
    headers: { "User-Agent": "Aify-Zero-Updater" },
    signal: options.signal,
  });
  if (!manifestResponse.ok) {
    throw new Error(
      `Failed to load update manifest: HTTP ${manifestResponse.status} ${manifestResponse.statusText}`.trim()
    );
  }

  const manifest = UpdateManifestSchema.parse(await manifestResponse.json());
  assertAllowedArchiveUrl(manifest.url, hasCustomUpdateApiUrl(options.env));
  const expectedVersion = normalizeVersionTag(selected.tag_name);
  const manifestVersion = normalizeVersionTag(manifest.version);

  if (manifestVersion !== expectedVersion) {
    throw new Error(
      `Update manifest version "${manifest.version}" does not match release tag "${selected.tag_name}"`
    );
  }
  if (!isNewerVersion(manifest.version, options.currentVersion)) {
    return null;
  }

  const notes = manifest.notes ?? selected.body ?? undefined;
  const publishedAt = selected.published_at ?? manifest.pub_date;

  return {
    version: expectedVersion,
    manifest,
    ...(notes !== undefined && notes !== "" ? { releaseNotes: notes } : {}),
    ...(publishedAt ? { publishedAt } : {}),
  };
}
