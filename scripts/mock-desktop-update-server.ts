import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { parseArgs } from "node:util";

import {
  DESKTOP_UPDATE_API_URL_ENV,
  UpdateManifestSchema,
  macUpdateManifestFilename,
} from "@workspace/shared/desktop-update";
import type { UpdateManifest } from "@workspace/shared/desktop-update";

import { normalizeVersionTag } from "../apps/desktop/src/updater/github-releases";
import {
  compareSemVer,
  isPrereleaseVersion,
  parseSemVer,
} from "../apps/desktop/src/updater/semver";

export type MockDesktopUpdateServerOptions = {
  readonly port: number;
  readonly version: string;
  readonly stableVersion?: string;
  readonly prerelease: boolean;
  readonly draft: boolean;
  readonly sizeMb: number;
  readonly throttleKbps: number;
  readonly checkDelayMs: number;
  readonly corruptSha256: boolean;
};

export const DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS = {
  port: 4321,
  version: "0.0.2-beta.1",
  prerelease: true,
  draft: false,
  sizeMb: 8,
  throttleKbps: 1500,
  checkDelayMs: 600,
  corruptSha256: false,
} as const;

export type MockDesktopUpdateCliResult =
  | { readonly help: true }
  | { readonly help: false; readonly options: MockDesktopUpdateServerOptions };

export type RunningMockDesktopUpdateServer = {
  readonly origin: string;
  readonly releasesUrl: string;
  close(): Promise<void>;
};

const HOST = "127.0.0.1";
const ARCHES = ["arm64", "x64"] as const;
type MockArch = (typeof ARCHES)[number];

const MEGABYTE = 1024 * 1024;
const HASH_CHUNK_BYTES = 64 * 1024;
const CORRUPT_SHA256 = "0".repeat(64);

const MOCK_DESKTOP_UPDATE_HELP = `Usage: vp run mock:desktop-update [options]

Serve a local GitHub Releases feed for the desktop update UI.
The server listens on 127.0.0.1 and never changes a real release.

Options:
  --port <number>            Port to listen on (default: ${DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.port}; 0 selects a free port).
  --version <semver>         Version of the main release (default: ${DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.version}).
  --stable-version <semver>  Add a final release for Update Channel tests.
  --prerelease <boolean>     Mark the main release as a prerelease.
                             Default: true for a prerelease version; otherwise false.
  --draft <boolean>          Mark the main release as a draft (default: ${DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.draft}).
  --size-mb <number>         Simulated archive size in MB (default: ${DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.sizeMb}).
  --throttle-kbps <number>   Download rate in KB/s (default: ${DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.throttleKbps}).
  --check-delay-ms <number>  Delay for GET /releases in milliseconds (default: ${DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.checkDelayMs}).
  --corrupt-sha256 <boolean> Write a wrong SHA-256 into each Update Manifest (default: ${DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.corruptSha256}).
  --help, -h                 Show this help and exit.

Boolean flags accept a value: true or false. A flag without a value means true.

Then start the desktop app with the command printed at startup, for example:
  ${DESKTOP_UPDATE_API_URL_ENV}=http://127.0.0.1:${DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.port}/releases vp run dev:desktop

Examples:
  vp run mock:desktop-update
  vp run mock:desktop-update --version 0.0.2-beta.2 --throttle-kbps 500
  vp run mock:desktop-update --version 0.0.2-beta.1 --stable-version 0.0.1
  vp run mock:desktop-update --draft true
  vp run mock:desktop-update --corrupt-sha256 true
`;

const BOOLEAN_OPTIONS = new Set(["prerelease", "draft", "corrupt-sha256"]);

const normalizeBooleanArguments = (args: readonly string[]): string[] => {
  const normalized: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? "";
    if (argument.startsWith("--")) {
      const equalsAt = argument.indexOf("=");
      const name = argument.slice(2, equalsAt === -1 ? undefined : equalsAt);
      if (equalsAt === -1 && BOOLEAN_OPTIONS.has(name)) {
        const next = args[index + 1];
        if (next === undefined || next.startsWith("-")) {
          normalized.push(`${argument}=true`);
          continue;
        }
        normalized.push(`${argument}=${next}`);
        index += 1;
        continue;
      }
    }
    normalized.push(argument);
  }

  return normalized;
};

const parseBoolean = (
  value: string | undefined,
  name: string,
  fallback: boolean
): boolean => {
  if (value === undefined) {
    return fallback;
  }
  if (value.toLowerCase() === "true") {
    return true;
  }
  if (value.toLowerCase() === "false") {
    return false;
  }
  throw new Error(`--${name} must be true or false.`);
};

const parseInteger = (
  value: string | undefined,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number
): number => {
  if (value === undefined) {
    return fallback;
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new Error(
      `--${name} must be an integer from ${minimum} to ${maximum}.`
    );
  }
  return number;
};

const parsePositiveNumber = (
  value: string | undefined,
  name: string,
  fallback: number
): number => {
  if (value === undefined) {
    return fallback;
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`--${name} must be a positive number.`);
  }
  return number;
};

const normalizeVersion = (raw: string, name: string): string => {
  const normalized = normalizeVersionTag(raw);
  if (parseSemVer(normalized) === null) {
    throw new Error(`--${name} must be a SemVer version: "${raw}".`);
  }
  return normalized;
};

export function parseMockDesktopUpdateArgs(
  args: readonly string[]
): MockDesktopUpdateCliResult {
  const parsed = parseArgs({
    args: normalizeBooleanArguments(args),
    options: {
      port: { type: "string" },
      version: { type: "string" },
      "stable-version": { type: "string" },
      prerelease: { type: "string" },
      draft: { type: "string" },
      "size-mb": { type: "string" },
      "throttle-kbps": { type: "string" },
      "check-delay-ms": { type: "string" },
      "corrupt-sha256": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });

  if (parsed.values.help === true) {
    return { help: true };
  }

  const version = normalizeVersion(
    parsed.values.version ?? DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.version,
    "version"
  );
  const stableRaw = parsed.values["stable-version"];
  const stableVersion =
    stableRaw === undefined
      ? undefined
      : normalizeVersion(stableRaw, "stable-version");

  if (stableVersion !== undefined) {
    if (parseSemVer(stableVersion)?.prerelease.length !== 0) {
      throw new Error("--stable-version must be a final release version.");
    }
    if (stableVersion === version) {
      throw new Error("--stable-version must differ from --version.");
    }
  }

  const versionHasPrerelease = isPrereleaseVersion(version);
  const prerelease = parseBoolean(
    parsed.values.prerelease,
    "prerelease",
    versionHasPrerelease
  );
  const sizeMb = parsePositiveNumber(
    parsed.values["size-mb"],
    "size-mb",
    DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.sizeMb
  );
  if (Math.round(sizeMb * MEGABYTE) < 1) {
    throw new Error("--size-mb must produce an archive of at least one byte.");
  }

  return {
    help: false,
    options: {
      port: parseInteger(
        parsed.values.port,
        "port",
        DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.port,
        0,
        65_535
      ),
      version,
      ...(stableVersion === undefined ? {} : { stableVersion }),
      prerelease,
      draft: parseBoolean(
        parsed.values.draft,
        "draft",
        DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.draft
      ),
      sizeMb,
      throttleKbps: parsePositiveNumber(
        parsed.values["throttle-kbps"],
        "throttle-kbps",
        DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.throttleKbps
      ),
      checkDelayMs: parseInteger(
        parsed.values["check-delay-ms"],
        "check-delay-ms",
        DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.checkDelayMs,
        0,
        Number.MAX_SAFE_INTEGER
      ),
      corruptSha256: parseBoolean(
        parsed.values["corrupt-sha256"],
        "corrupt-sha256",
        DEFAULT_MOCK_DESKTOP_UPDATE_OPTIONS.corruptSha256
      ),
    },
  };
}

const archiveHeader = (version: string, arch: MockArch): Buffer =>
  Buffer.from(`Aify Zero ${version} ${arch} simulated update archive\n`);

const archiveChunk = (
  header: Buffer,
  offset: number,
  length: number
): Buffer => {
  const chunk = Buffer.alloc(length);
  if (offset < header.length) {
    const count = Math.min(length, header.length - offset);
    header.copy(chunk, 0, offset, offset + count);
  }
  return chunk;
};

const archiveDigest = (
  version: string,
  arch: MockArch,
  sizeBytes: number
): string => {
  const header = archiveHeader(version, arch);
  const hash = createHash("sha256");
  let offset = 0;
  while (offset < sizeBytes) {
    const length = Math.min(HASH_CHUNK_BYTES, sizeBytes - offset);
    hash.update(archiveChunk(header, offset, length));
    offset += length;
  }
  return hash.digest("hex");
};

type MockReleasePlan = {
  readonly version: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
};

type MockRelease = {
  readonly version: string;
  readonly tag: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly publishedAt: string | null;
  readonly body: string;
  readonly manifests: Record<MockArch, UpdateManifest>;
};

type MockServerContext = {
  readonly options: MockDesktopUpdateServerOptions;
  readonly sizeBytes: number;
  origin: string;
  releases: readonly MockRelease[];
};

const archiveFilename = (version: string, arch: MockArch): string =>
  `Aify-Zero-${version}-darwin-${arch}.zip`;

const buildRelease = (
  plan: MockReleasePlan,
  context: MockServerContext,
  publishedAt: string
): MockRelease => {
  const { options, origin, sizeBytes } = context;
  const tag = `v${plan.version}`;
  const body = `Local mock release ${plan.version} for desktop update rehearsal.`;
  const manifestFor = (arch: MockArch): UpdateManifest => {
    const digest = archiveDigest(plan.version, arch, sizeBytes);
    return UpdateManifestSchema.parse({
      name: `Aify Zero ${plan.version}`,
      version: plan.version,
      url: `${origin}/assets/${encodeURIComponent(tag)}/${archiveFilename(plan.version, arch)}`,
      sha256: options.corruptSha256 ? CORRUPT_SHA256 : digest,
      size: sizeBytes,
      pub_date: publishedAt,
      notes: body,
    });
  };

  return {
    version: plan.version,
    tag,
    draft: plan.draft,
    prerelease: plan.prerelease,
    publishedAt: plan.draft ? null : publishedAt,
    body,
    manifests: { arm64: manifestFor("arm64"), x64: manifestFor("x64") },
  };
};

const releaseJson = (release: MockRelease, origin: string) => ({
  tag_name: release.tag,
  name: `Aify Zero ${release.version}`,
  draft: release.draft,
  prerelease: release.prerelease,
  published_at: release.publishedAt,
  body: release.body,
  assets: ARCHES.flatMap((arch) => [
    {
      name: macUpdateManifestFilename(arch),
      browser_download_url: `${origin}/assets/${encodeURIComponent(release.tag)}/${macUpdateManifestFilename(arch)}`,
      content_type: "application/json",
    },
    {
      name: archiveFilename(release.version, arch),
      browser_download_url: release.manifests[arch].url,
      content_type: "application/zip",
      size: release.manifests[arch].size,
    },
  ]),
});

const writeJson = (
  response: ServerResponse,
  statusCode: number,
  payload: unknown
): void => {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(body)),
    "content-type": "application/json; charset=utf-8",
  });
  response.end(body);
};

const writeNotFound = (response: ServerResponse): void => {
  writeJson(response, 404, { error: "Not found" });
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const writeArchive = async (
  response: ServerResponse,
  release: MockRelease,
  arch: MockArch,
  context: MockServerContext
): Promise<void> => {
  const { options, sizeBytes } = context;
  response.writeHead(200, {
    "cache-control": "no-store",
    "content-disposition": `attachment; filename="${archiveFilename(release.version, arch)}"`,
    "content-length": String(sizeBytes),
    "content-type": "application/zip",
  });

  const header = archiveHeader(release.version, arch);
  const bytesPerSecond = Math.max(1, Math.floor(options.throttleKbps * 1024));
  const chunkBytes = Math.max(
    1024,
    Math.min(256 * 1024, Math.floor(bytesPerSecond / 10))
  );
  let offset = 0;

  while (offset < sizeBytes) {
    if (response.destroyed) {
      return;
    }
    const length = Math.min(chunkBytes, sizeBytes - offset);
    response.write(archiveChunk(header, offset, length));
    offset += length;

    if (offset < sizeBytes) {
      const waitMs = Math.max(1, Math.round((length / bytesPerSecond) * 1000));
      await sleep(waitMs);
    }
  }

  if (!response.destroyed) {
    response.end();
  }
};

const handleRequest = async (
  context: MockServerContext,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  const { origin, options, releases } = context;
  if (request.method !== "GET") {
    response.writeHead(405, { allow: "GET" });
    response.end();
    return;
  }

  const url = new URL(request.url ?? "/", origin);
  if (url.pathname === "/releases") {
    if (options.checkDelayMs > 0) {
      await sleep(options.checkDelayMs);
    }
    if (response.destroyed) {
      return;
    }
    writeJson(
      response,
      200,
      releases.map((release) => releaseJson(release, origin))
    );
    return;
  }

  const match = /^\/assets\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  if (match === null) {
    writeNotFound(response);
    return;
  }

  let tag: string;
  let filename: string;
  try {
    tag = decodeURIComponent(match[1] ?? "");
    filename = decodeURIComponent(match[2] ?? "");
  } catch {
    writeJson(response, 400, { error: "Invalid asset path" });
    return;
  }

  const release = releases.find((entry) => entry.tag === tag);
  if (release === undefined) {
    writeNotFound(response);
    return;
  }

  for (const arch of ARCHES) {
    if (filename === macUpdateManifestFilename(arch)) {
      writeJson(response, 200, release.manifests[arch]);
      return;
    }
    if (filename === archiveFilename(release.version, arch)) {
      await writeArchive(response, release, arch, context);
      return;
    }
  }

  writeNotFound(response);
};

/** Start the local feed on 127.0.0.1 and wait until it accepts connections. */
export async function startMockDesktopUpdateServer(
  options: MockDesktopUpdateServerOptions
): Promise<RunningMockDesktopUpdateServer> {
  const sizeBytes = Math.round(options.sizeMb * MEGABYTE);
  if (sizeBytes < 1) {
    throw new Error("The mock update size must be at least one byte.");
  }

  const context: MockServerContext = {
    releases: [],
    options,
    origin: `http://${HOST}:${options.port}`,
    sizeBytes,
  };

  const server = createServer((request, response) => {
    void handleRequest(context, request, response).catch((error: unknown) => {
      console.error("[mock-desktop-update] request failed:", error);
      if (!response.headersSent) {
        writeJson(response, 500, { error: "Mock server failure" });
      } else {
        response.destroy();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };
    server.once("error", onError);
    server.listen(options.port, HOST, () => {
      server.off("error", onError);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    throw new Error("Could not read the mock server address");
  }
  context.origin = `http://${HOST}:${address.port}`;

  const publishedAt = new Date().toISOString();
  const plans: MockReleasePlan[] = [
    {
      version: options.version,
      draft: options.draft,
      prerelease: options.prerelease,
    },
  ];
  if (options.stableVersion !== undefined) {
    plans.push({
      version: options.stableVersion,
      draft: false,
      prerelease: false,
    });
  }
  context.releases = plans
    .map((plan) => buildRelease(plan, context, publishedAt))
    .toSorted((left, right) => compareSemVer(right.version, left.version));

  return {
    origin: context.origin,
    releasesUrl: `${context.origin}/releases`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}

const printStartup = (
  server: RunningMockDesktopUpdateServer,
  options: MockDesktopUpdateServerOptions,
  sizeBytes: number
): void => {
  const tag = `v${options.version}`;
  const lines = [
    "Mock desktop update server is ready.",
    `  Releases feed: ${server.releasesUrl}`,
    `  arm64 manifest: ${server.origin}/assets/${encodeURIComponent(tag)}/${macUpdateManifestFilename("arm64")}`,
    `  x64 manifest:   ${server.origin}/assets/${encodeURIComponent(tag)}/${macUpdateManifestFilename("x64")}`,
    "",
    "Scenario:",
    `  version=${options.version} prerelease=${String(options.prerelease)} draft=${String(options.draft)}`,
    ...(options.stableVersion === undefined
      ? []
      : [`  stable-version=${options.stableVersion}`]),
    `  size-mb=${options.sizeMb} (${sizeBytes} bytes) throttle-kbps=${options.throttleKbps} KB/s`,
    `  check-delay-ms=${options.checkDelayMs} corrupt-sha256=${String(options.corruptSha256)}`,
    "",
    "Start the desktop app with this command:",
    `${DESKTOP_UPDATE_API_URL_ENV}=${server.releasesUrl} vp run dev:desktop`,
    "",
    "Press Ctrl+C to stop the server.",
  ];
  console.log(lines.join("\n"));
};

const main = async (): Promise<void> => {
  let cli: MockDesktopUpdateCliResult;
  try {
    cli = parseMockDesktopUpdateArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error("Run `vp run mock:desktop-update --help` for usage.");
    process.exitCode = 1;
    return;
  }

  if (cli.help) {
    console.log(MOCK_DESKTOP_UPDATE_HELP);
    return;
  }

  let server: RunningMockDesktopUpdateServer;
  try {
    server = await startMockDesktopUpdateServer(cli.options);
  } catch (error) {
    console.error(
      `[mock-desktop-update] ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
    return;
  }

  printStartup(server, cli.options, Math.round(cli.options.sizeMb * MEGABYTE));

  const stop = (): void => {
    void server.close().then(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
};

if (process.argv[1] === import.meta.filename) {
  await main();
}
