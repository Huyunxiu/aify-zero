import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { ServerResponse } from "node:http";
import path from "node:path";

import { UpdateManifestSchema } from "@workspace/shared/desktop-update";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkGitHubReleases } from "../apps/desktop/src/updater/github-releases";
import {
  DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS,
  parseMockDesktopUpdateArgs,
  startMockDesktopUpdateServer,
} from "./mock-desktop-update-server";
import type {
  MockDesktopUpdateServerOptions,
  RunningMockDesktopUpdateServer,
} from "./mock-desktop-update-server";

const runningServers: RunningMockDesktopUpdateServer[] = [];
const SMALL_ARCHIVE_BYTES = Math.round(0.01 * 1024 * 1024);
const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..");
const CLI_PATH = path.resolve(
  import.meta.dirname,
  "mock-desktop-update-server.ts"
);

const startServer = async (
  overrides: Partial<MockDesktopUpdateServerOptions> = {}
): Promise<RunningMockDesktopUpdateServer> => {
  const server = await startMockDesktopUpdateServer({
    ...DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS,
    port: 0,
    sizeMb: 0.01,
    throttleKbps: 1_000_000,
    checkDelayMs: 0,
    ...overrides,
  });
  runningServers.push(server);
  return server;
};

const getJson = async (url: string): Promise<unknown> => {
  const response = await fetch(url);
  expect(response.status).toBe(200);
  return await response.json();
};

type CliProcessOutput = {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

const runCli = (args: readonly string[]): Promise<CliProcessOutput> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", CLI_PATH, ...args],
      { cwd: REPOSITORY_ROOT }
    );
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });

type SpawnedServer = {
  readonly feedUrl: string;
  stop(): Promise<void>;
};

const startSpawnedServer = (args: readonly string[]) =>
  new Promise<SpawnedServer>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", CLI_PATH, ...args],
      { cwd: REPOSITORY_ROOT }
    );
    let stdout = "";
    let stderr = "";
    let settled = false;

    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      child.kill("SIGTERM");
      reject(new Error(`CLI start timed out.\n${stdout}\n${stderr}`));
    }, 15_000);

    const fail = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    child.once("error", fail);
    child.once("close", (code) => {
      fail(
        new Error(`CLI exited with code ${String(code)}.\n${stdout}\n${stderr}`)
      );
    });
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      const feedUrl =
        /Releases feed: (http:\/\/127\.0\.0\.1:\d+\/releases)/u.exec(
          stdout
        )?.[1];
      if (feedUrl === undefined || settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      const closed = once(child, "close");
      resolve({
        feedUrl,
        stop: async () => {
          child.kill("SIGTERM");
          await closed;
        },
      });
    });
  });

type GitHubReleaseForTest = {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: readonly { readonly name: string }[];
};

const invalidCliCases: readonly {
  readonly name: string;
  readonly args: readonly string[];
  readonly error: RegExp;
}[] = [
  {
    name: "a port above 65535",
    args: ["--port", "65536"],
    error: /--port must be an integer/,
  },
  {
    name: "a zero size",
    args: ["--size-mb", "0"],
    error: /--size-mb must be a positive number/,
  },
  {
    name: "a zero throttle",
    args: ["--throttle-kbps", "0"],
    error: /--throttle-kbps must be a positive number/,
  },
  {
    name: "a negative check delay",
    args: ["--check-delay-ms=-1"],
    error: /--check-delay-ms must be an integer/,
  },
  {
    name: "a non-boolean draft flag",
    args: ["--draft", "sometimes"],
    error: /--draft must be true or false/,
  },
  {
    name: "a non-boolean prerelease flag",
    args: ["--prerelease", "sometimes"],
    error: /--prerelease must be true or false/,
  },
  {
    name: "an invalid version",
    args: ["--version", "not-semver"],
    error: /--version must be a SemVer version/,
  },
  {
    name: "an invalid stable version",
    args: ["--stable-version", "not-semver"],
    error: /--stable-version must be a SemVer version/,
  },
  {
    name: "a prerelease as the stable version",
    args: ["--stable-version", "0.0.2-beta.1"],
    error: /--stable-version must be a final release version/,
  },
  {
    name: "the same version twice",
    args: ["--version", "0.0.2", "--stable-version", "0.0.2"],
    error: /--stable-version must differ from --version/,
  },
  {
    name: "an archive below one byte",
    args: ["--size-mb", "0.0000001"],
    error: /--size-mb must produce an archive of at least one byte/,
  },
];

describe("mock desktop update server CLI", () => {
  it("uses the documented defaults", () => {
    expect(parseMockDesktopUpdateArgs([])).toStrictEqual({
      help: false,
      options: {
        port: 4321,
        version: "0.0.2-beta.1",
        prerelease: true,
        draft: false,
        sizeMb: 8,
        throttleKbps: 1500,
        checkDelayMs: 600,
        corruptSha256: false,
      },
    });
  });

  it("derives prerelease from the version and accepts explicit overrides", () => {
    expect(parseMockDesktopUpdateArgs(["--version", "0.0.3"])).toMatchObject({
      help: false,
      options: { prerelease: false },
    });
    expect(
      parseMockDesktopUpdateArgs([
        "--version",
        "0.0.3",
        "--prerelease",
        "true",
        "--stable-version",
        "0.0.2",
        "--draft",
        "true",
        "--corrupt-sha256",
        "true",
      ])
    ).toMatchObject({
      help: false,
      options: {
        prerelease: true,
        stableVersion: "0.0.2",
        draft: true,
        corruptSha256: true,
      },
    });
    expect(parseMockDesktopUpdateArgs(["--help"])).toStrictEqual({
      help: true,
    });
    expect(
      parseMockDesktopUpdateArgs(["--draft", "--corrupt-sha256"])
    ).toMatchObject({
      help: false,
      options: { draft: true, corruptSha256: true },
    });
  });

  it("normalizes version tags and treats build metadata as stable", () => {
    expect(
      parseMockDesktopUpdateArgs(["--version", "1.2.3+build-7"])
    ).toMatchObject({
      help: false,
      options: { version: "1.2.3+build-7", prerelease: false },
    });
    expect(
      parseMockDesktopUpdateArgs([
        "--version",
        "1.2.3+build-7",
        "--prerelease",
        "true",
      ])
    ).toMatchObject({
      help: false,
      options: { prerelease: true },
    });
    expect(parseMockDesktopUpdateArgs(["--version", "v0.0.3"])).toMatchObject({
      help: false,
      options: { version: "0.0.3", prerelease: false },
    });
    expect(
      parseMockDesktopUpdateArgs([
        "--version",
        "0.0.4-beta.1",
        "--prerelease",
        "false",
      ])
    ).toMatchObject({
      help: false,
      options: { version: "0.0.4-beta.1", prerelease: false },
    });
  });

  it.each(invalidCliCases)("rejects $name", ({ args, error }) => {
    expect(() => parseMockDesktopUpdateArgs(args)).toThrow(error);
  });

  it("runs the CLI entrypoint with help text and argument errors", async () => {
    const help = await runCli(["--help"]);
    const invalid = await runCli(["--port", "70000"]);

    expect({
      help: {
        code: help.code,
        hasUsage: help.stdout.startsWith("Usage: vp run mock:desktop-update"),
        hasCommand: help.stdout.includes("vp run dev:desktop"),
      },
      invalid: {
        code: invalid.code,
        explainsPort: invalid.stderr.includes(
          "--port must be an integer from 0 to 65535."
        ),
        givesUsageHint: invalid.stderr.includes(
          "vp run mock:desktop-update --help"
        ),
      },
    }).toStrictEqual({
      help: { code: 0, hasUsage: true, hasCommand: true },
      invalid: { code: 1, explainsPort: true, givesUsageHint: true },
    });
  });
});

describe("mock desktop update server", () => {
  afterEach(async () => {
    await Promise.all(runningServers.splice(0).map((server) => server.close()));
  });

  it("serves a GitHub Releases list that the desktop updater consumes", async () => {
    const server = await startServer({ stableVersion: "0.0.1" });

    const releases = (await getJson(
      server.releasesUrl
    )) as GitHubReleaseForTest[];
    const beta = releases.find(
      (release) => release.tag_name === "v0.0.2-beta.1"
    );
    const stable = releases.find((release) => release.tag_name === "v0.0.1");

    expect({
      count: releases.length,
      beta:
        beta === undefined
          ? undefined
          : {
              draft: beta.draft,
              prerelease: beta.prerelease,
              assets: beta.assets.map((asset) => asset.name).toSorted(),
            },
      stable:
        stable === undefined
          ? undefined
          : { draft: stable.draft, prerelease: stable.prerelease },
    }).toStrictEqual({
      count: 2,
      beta: {
        draft: false,
        prerelease: true,
        assets: [
          "Aify-Zero-0.0.2-beta.1-darwin-arm64.zip",
          "Aify-Zero-0.0.2-beta.1-darwin-x64.zip",
          "update-darwin-arm64.json",
          "update-darwin-x64.json",
        ],
      },
      stable: { draft: false, prerelease: false },
    });

    const env = { AIFY_UPDATE_API_URL: server.releasesUrl };
    const betaMatch = await checkGitHubReleases({
      currentVersion: "0.0.1-beta.1",
      channel: "beta",
      arch: "arm64",
      env,
    });
    const stableMatch = await checkGitHubReleases({
      currentVersion: "0.0.1-beta.1",
      channel: "stable",
      arch: "x64",
      env,
    });
    expect({
      beta: betaMatch?.version,
      stable: stableMatch?.version,
    }).toStrictEqual({ beta: "0.0.2-beta.1", stable: "0.0.1" });
  });

  it("serves a custom version with an explicit prerelease flag", async () => {
    const server = await startServer({ version: "0.0.3", prerelease: true });
    const releases = (await getJson(
      server.releasesUrl
    )) as GitHubReleaseForTest[];
    const manifest = UpdateManifestSchema.parse(
      await getJson(`${server.origin}/assets/v0.0.3/update-darwin-arm64.json`)
    );

    expect({
      releases: releases.map(({ tag_name, prerelease }) => ({
        tag_name,
        prerelease,
      })),
      manifestVersion: manifest.version,
    }).toStrictEqual({
      releases: [{ tag_name: "v0.0.3", prerelease: true }],
      manifestVersion: "0.0.3",
    });
  });

  it("starts the CLI process with build metadata and default prerelease false", async () => {
    const server = await startSpawnedServer([
      "--port",
      "0",
      "--version",
      "1.2.3+build-7",
      "--size-mb",
      "0.01",
      "--throttle-kbps",
      "1000000",
      "--check-delay-ms",
      "0",
    ]);

    try {
      const releases = (await getJson(
        server.feedUrl
      )) as GitHubReleaseForTest[];
      const { origin } = new URL(server.feedUrl);
      const manifest = UpdateManifestSchema.parse(
        await getJson(
          `${origin}/assets/${encodeURIComponent("v1.2.3+build-7")}/update-darwin-arm64.json`
        )
      );

      expect({
        releases: releases.map(({ tag_name, prerelease }) => ({
          tag_name,
          prerelease,
        })),
        manifestVersion: manifest.version,
      }).toStrictEqual({
        releases: [{ tag_name: "v1.2.3+build-7", prerelease: false }],
        manifestVersion: "1.2.3+build-7",
      });
    } finally {
      await server.stop();
    }
  });

  it("serves valid arm64 and x64 manifests and archives with their real digest", async () => {
    const server = await startServer();
    const checks: unknown[] = [];

    for (const arch of ["arm64", "x64"] as const) {
      const manifestUrl = `${server.origin}/assets/v0.0.2-beta.1/update-darwin-${arch}.json`;
      const manifest = UpdateManifestSchema.parse(await getJson(manifestUrl));
      const response = await fetch(manifest.url);
      const archive = Buffer.from(await response.arrayBuffer());

      checks.push({
        arch,
        name: manifest.name,
        version: manifest.version,
        url: manifest.url,
        status: response.status,
        contentType: response.headers.get("content-type"),
        contentLength: Number(response.headers.get("content-length")),
        bytes: archive.byteLength,
        sha256Matches:
          createHash("sha256").update(archive).digest("hex") ===
          manifest.sha256,
      });
    }

    expect(checks).toStrictEqual(
      (["arm64", "x64"] as const).map((arch) => ({
        arch,
        name: "Aify Zero 0.0.2-beta.1",
        version: "0.0.2-beta.1",
        url: `${server.origin}/assets/v0.0.2-beta.1/Aify-Zero-0.0.2-beta.1-darwin-${arch}.zip`,
        status: 200,
        contentType: "application/zip",
        contentLength: SMALL_ARCHIVE_BYTES,
        bytes: SMALL_ARCHIVE_BYTES,
        sha256Matches: true,
      }))
    );
  });

  it("returns a valid but false digest when --corrupt-sha256 is true", async () => {
    const server = await startServer({ corruptSha256: true });
    const manifest = UpdateManifestSchema.parse(
      await getJson(
        `${server.origin}/assets/v0.0.2-beta.1/update-darwin-arm64.json`
      )
    );

    const response = await fetch(manifest.url);
    const archive = Buffer.from(await response.arrayBuffer());
    const actualDigest = createHash("sha256").update(archive).digest("hex");

    expect({
      manifestSha256: manifest.sha256,
      actualDigestMatches: actualDigest === manifest.sha256,
    }).toStrictEqual({
      manifestSha256: "0".repeat(64),
      actualDigestMatches: false,
    });
  });

  it("hides a draft release and serves the stable release on its own channel", async () => {
    const server = await startServer({
      draft: true,
      stableVersion: "0.0.1",
    });

    const env = { AIFY_UPDATE_API_URL: server.releasesUrl };
    const betaMatch = await checkGitHubReleases({
      currentVersion: "0.0.1-beta.1",
      channel: "beta",
      arch: "arm64",
      env,
    });
    expect(betaMatch?.version).toBe("0.0.1");

    const hidden = await startServer({ draft: true });
    const hiddenEnv = { AIFY_UPDATE_API_URL: hidden.releasesUrl };
    const hiddenMatch = await checkGitHubReleases({
      currentVersion: "0.0.1-beta.1",
      channel: "beta",
      arch: "arm64",
      env: hiddenEnv,
    });
    expect(hiddenMatch).toBeNull();
  });

  it("rejects a server size that is less than one byte", async () => {
    await expect(
      startMockDesktopUpdateServer({
        ...DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS,
        port: 0,
        sizeMb: 0,
      })
    ).rejects.toThrow("at least one byte");
  });

  it("allows GET only and reports malformed or missing asset paths", async () => {
    const server = await startServer();
    const wrongMethod = await fetch(server.releasesUrl, { method: "POST" });
    const missingRoute = await fetch(`${server.origin}/unknown`);
    const missingRelease = await fetch(
      `${server.origin}/assets/v9.9.9/update-darwin-arm64.json`
    );
    const missingAsset = await fetch(
      `${server.origin}/assets/v0.0.2-beta.1/not-an-asset`
    );
    const malformedPath = await fetch(
      `${server.origin}/assets/%E0%A4%A/update-darwin-arm64.json`
    );

    expect({
      wrongMethod: wrongMethod.status,
      allow: wrongMethod.headers.get("allow"),
      missingRoute: missingRoute.status,
      missingRelease: missingRelease.status,
      missingAsset: missingAsset.status,
      malformedPath: malformedPath.status,
    }).toStrictEqual({
      wrongMethod: 405,
      allow: "GET",
      missingRoute: 404,
      missingRelease: 404,
      missingAsset: 404,
      malformedPath: 400,
    });
  });

  it("waits for the configured check delay before it answers", async () => {
    const server = await startServer({ checkDelayMs: 40 });
    const startedAt = performance.now();
    const response = await fetch(server.releasesUrl);
    await response.arrayBuffer();

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(30);
  });

  it("does not answer a delayed check after the client aborts", async () => {
    const server = await startServer({ checkDelayMs: 80 });
    const consoleError = vi.spyOn(console, "error");
    const responseEnd = vi.spyOn(ServerResponse.prototype, "end");
    try {
      const controller = new AbortController();
      const request = fetch(server.releasesUrl, { signal: controller.signal });
      setTimeout(() => {
        controller.abort();
      }, 10);

      await expect(request).rejects.toThrow(/abort/u);
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });

      expect(consoleError).not.toHaveBeenCalled();
      expect(responseEnd).not.toHaveBeenCalled();
      const response = await fetch(server.releasesUrl);
      expect(response.status).toBe(200);
    } finally {
      responseEnd.mockRestore();
      consoleError.mockRestore();
    }
  });

  it("paces archive chunks at the configured download rate", async () => {
    const server = await startServer({ sizeMb: 0.004, throttleKbps: 10 });
    const manifest = UpdateManifestSchema.parse(
      await getJson(
        `${server.origin}/assets/v0.0.2-beta.1/update-darwin-arm64.json`
      )
    );
    const startedAt = performance.now();
    const response = await fetch(manifest.url);
    if (response.body === null) {
      throw new Error("The archive response has no body.");
    }
    const reader = response.body.getReader();
    let bytes = 0;
    let firstChunkMs: number | undefined;
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      firstChunkMs ??= performance.now() - startedAt;
      bytes += value.byteLength;
    }
    const elapsedMs = performance.now() - startedAt;

    expect({
      bytes,
      tookAtLeast300ms: elapsedMs >= 300,
      streamedBeforeEnd:
        firstChunkMs !== undefined && elapsedMs - firstChunkMs >= 250,
    }).toStrictEqual({
      bytes: 4194,
      tookAtLeast300ms: true,
      streamedBeforeEnd: true,
    });
  });

  it("stops a throttled archive after the client aborts", async () => {
    const consoleError = vi.spyOn(console, "error");
    const responseWrite = vi.spyOn(ServerResponse.prototype, "write");
    const server = await startServer({ sizeMb: 0.02, throttleKbps: 1 });
    try {
      const manifest = UpdateManifestSchema.parse(
        await getJson(
          `${server.origin}/assets/v0.0.2-beta.1/update-darwin-arm64.json`
        )
      );
      const controller = new AbortController();
      const response = await fetch(manifest.url, {
        signal: controller.signal,
      });
      if (response.body === null) {
        throw new Error("The archive response has no body.");
      }
      const reader = response.body.getReader();
      const firstChunk = await reader.read();
      expect(firstChunk.done).toBeFalsy();

      const writesBeforeAbort = responseWrite.mock.calls.length;
      controller.abort();
      await expect(reader.read()).rejects.toThrow(/abort|terminated/u);
      await new Promise((resolve) => {
        setTimeout(resolve, 1100);
      });

      expect(responseWrite).toHaveBeenCalledTimes(writesBeforeAbort);
      expect(consoleError).not.toHaveBeenCalled();
      const afterAbort = await fetch(server.releasesUrl);
      expect(afterAbort.status).toBe(200);
    } finally {
      responseWrite.mockRestore();
      consoleError.mockRestore();
    }
  });
});
