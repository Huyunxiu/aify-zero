import { createHash } from "node:crypto";

import type { UpdateManifest } from "@workspace/shared/desktop-update";
import { describe, expect, it, vi } from "vitest";

import { checkGitHubReleases } from "../src/updater/github-releases";

const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const makeManifest = (
  version: string,
  arch: string,
  notes?: string
): UpdateManifest => ({
  name: `Aify Zero ${version}`,
  version,
  url: `https://example.com/Aify-Zero-${version}-darwin-${arch}.zip`,
  sha256: sha256(`${version}-${arch}`),
  size: 1024,
  pub_date: "2026-12-21T00:00:00.000Z",
  notes,
});

const jsonResponse = (body: unknown, status = 200): Response =>
  Response.json(body, { status });

const requestUrl = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : input.url;

describe("updater github releases feed", () => {
  it("ignores draft releases and selects the highest matching prerelease on the beta channel", async () => {
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url === "https://mock.local/releases") {
        return Promise.resolve(
          jsonResponse([
            {
              tag_name: "v0.0.1-beta.99",
              draft: true,
              prerelease: true,
              assets: [
                {
                  name: "update-darwin-arm64.json",
                  browser_download_url: "https://mock.local/draft.json",
                },
              ],
            },
            {
              tag_name: "v0.0.1-beta.2",
              draft: false,
              prerelease: true,
              body: "Beta 2 notes",
              assets: [
                {
                  name: "update-darwin-arm64.json",
                  browser_download_url: "https://mock.local/beta2.json",
                },
              ],
            },
            {
              tag_name: "v0.0.1-beta.10",
              draft: false,
              prerelease: true,
              body: "Beta 10 notes",
              assets: [
                {
                  name: "update-darwin-x64.json",
                  browser_download_url: "https://mock.local/beta10-x64.json",
                },
                {
                  name: "update-darwin-arm64.json",
                  browser_download_url: "https://mock.local/beta10-arm64.json",
                },
              ],
            },
          ])
        );
      }
      if (url === "https://mock.local/beta10-arm64.json") {
        return Promise.resolve(
          jsonResponse(makeManifest("0.0.1-beta.10", "arm64", "Beta 10 notes"))
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    });

    const result = await checkGitHubReleases({
      currentVersion: "0.0.1-beta.1",
      channel: "beta",
      arch: "arm64",
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      fetchImpl: fetchMock,
    });

    expect(result?.version).toBe("0.0.1-beta.10");
    expect(result?.releaseNotes).toBe("Beta 10 notes");
    expect(result?.manifest.url).toContain("darwin-arm64.zip");
  });

  it("graduates beta users to a newer stable release", async () => {
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url === "https://mock.local/releases") {
        return Promise.resolve(
          jsonResponse([
            {
              tag_name: "v0.0.1",
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: "update-darwin-arm64.json",
                  browser_download_url: "https://mock.local/stable.json",
                },
              ],
            },
          ])
        );
      }
      return Promise.resolve(jsonResponse(makeManifest("0.0.1", "arm64")));
    });

    const result = await checkGitHubReleases({
      currentVersion: "0.0.1-beta.10",
      channel: "beta",
      arch: "arm64",
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      fetchImpl: fetchMock,
    });

    expect(result?.version).toBe("0.0.1");
  });

  it("ignores prereleases on the stable channel and never downgrades", async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse([
          {
            tag_name: "v0.0.2-beta.1",
            draft: false,
            prerelease: true,
            assets: [
              {
                name: "update-darwin-arm64.json",
                browser_download_url: "https://mock.local/beta.json",
              },
            ],
          },
          {
            tag_name: "v0.0.1",
            draft: false,
            prerelease: false,
            assets: [
              {
                name: "update-darwin-arm64.json",
                browser_download_url: "https://mock.local/stable.json",
              },
            ],
          },
        ])
      )
    );

    const fromStable = await checkGitHubReleases({
      currentVersion: "0.0.1",
      channel: "stable",
      arch: "arm64",
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      fetchImpl: fetchMock,
    });
    expect(fromStable).toBeNull();

    const fromBetaSwitchedToStable = await checkGitHubReleases({
      currentVersion: "0.0.2-beta.1",
      channel: "stable",
      arch: "arm64",
      env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
      fetchImpl: fetchMock,
    });
    expect(fromBetaSwitchedToStable).toBeNull();
  });

  it("rejects a manifest whose version does not match the release tag", async () => {
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = requestUrl(input);
      if (url === "https://mock.local/releases") {
        return Promise.resolve(
          jsonResponse([
            {
              tag_name: "v0.0.2",
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: "update-darwin-arm64.json",
                  browser_download_url: "https://mock.local/bad.json",
                },
              ],
            },
          ])
        );
      }
      return Promise.resolve(jsonResponse(makeManifest("0.0.1", "arm64")));
    });

    await expect(
      checkGitHubReleases({
        currentVersion: "0.0.1",
        channel: "stable",
        arch: "arm64",
        env: { AIFY_UPDATE_API_URL: "https://mock.local/releases" },
        fetchImpl: fetchMock,
      })
    ).rejects.toThrow("does not match");
  });
});
