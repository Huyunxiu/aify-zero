/**
 * Public Brain-hosted pure-Worker routes:
 * - `POST /api/worker/pair`: exchange a 10-minute single-use Pairing Code for a Computer Token
 * - `GET /api/worker/bundle`: serve the compiled single-file Node 22 Worker bundle (`worker.mjs`)
 * - `GET /api/worker/bundle.sha256`: serve the bundle SHA-256 digest and protocol version
 * - `GET /api/worker/install.sh`: POSIX shell pure-Worker one-liner installer
 * - `GET /api/worker/install.ps1`: Windows PowerShell pure-Worker one-liner installer
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import {
  computerOsSchema,
  computerShellKindSchema,
  isolationTierSchema,
} from "@workspace/agent-client";
import {
  posixSingleQuote,
  WORKER_INSTALL_PS1_PATH,
  WORKER_INSTALL_SH_PATH,
} from "@workspace/shared/brain-access";
import type { EnvTable } from "@workspace/shared/web-origin";
import { WORKER_PROTOCOL_VERSION } from "@workspace/worker";
import type { Hono } from "hono";
import z from "zod";

import { ApiError } from "../errors";
import type { HonoEnv } from "../hono-env";
import type { ServerRuntime } from "../runtime";

/** Environment variable pointing to an explicit compiled `worker.mjs` bundle. */
export const WORKER_BUNDLE_PATH_ENV = "AIFY_WORKER_BUNDLE_PATH";

export const WORKER_PAIR_ROUTE = "/api/worker/pair";
export const WORKER_BUNDLE_ROUTE = "/api/worker/bundle";
export const WORKER_BUNDLE_SHA256_ROUTE = "/api/worker/bundle.sha256";
export const WORKER_INSTALL_SH_ROUTE = WORKER_INSTALL_SH_PATH;
export const WORKER_INSTALL_PS1_ROUTE = WORKER_INSTALL_PS1_PATH;

export { posixSingleQuote };

const pairRequestSchema = z.object({
  code: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(100).optional(),
  os: computerOsSchema.optional(),
  arch: z.string().trim().min(1).max(64).optional(),
  shells: z.array(computerShellKindSchema).optional(),
  supportedIsolationTiers: z.array(isolationTierSchema).optional(),
  protocolVersion: z.number().int().positive().optional(),
});

const SAFE_PAIRING_CODE = /^[A-Za-z0-9_-]{4,200}$/u;
const SAFE_PS_LITERAL = /^[A-Za-z0-9._:/@-]+$/u;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.codePointAt(i);
    if (code !== undefined && (code < 0x20 || code === 0x7f)) {
      return true;
    }
  }
  return false;
}

/**
 * Emit a PowerShell expression that evaluates to `value` without risking
 * quote breakout via ASCII `'`, Unicode smart quotes (U+2018..U+201B), or
 * subexpression expansion.
 */
function powerShellStringExpr(value: string): string {
  if (value.length === 0) {
    return "''";
  }
  if (SAFE_PS_LITERAL.test(value)) {
    return `'${value}'`;
  }
  const encoded = Buffer.from(value, "utf-8").toString("base64");
  return `[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${encoded}'))`;
}

function parseInstallQuery(query: {
  readonly code?: string;
  readonly name?: string;
}): {
  readonly pairingCode?: string;
  readonly name?: string;
} {
  const rawCode = query.code?.trim();
  const pairingCode =
    rawCode !== undefined && SAFE_PAIRING_CODE.test(rawCode)
      ? rawCode
      : undefined;
  const rawName = query.name?.trim();
  const name =
    rawName !== undefined &&
    rawName.length > 0 &&
    rawName.length <= 100 &&
    !hasControlChar(rawName)
      ? rawName
      : undefined;
  return {
    ...(pairingCode === undefined ? {} : { pairingCode }),
    ...(name === undefined ? {} : { name }),
  };
}

/** Locate the compiled single-file Worker bundle on disk. */
export function resolveWorkerBundlePath(
  env: EnvTable = process.env,
  explicitPath?: string
): string | undefined {
  const candidates = [
    explicitPath,
    env[WORKER_BUNDLE_PATH_ENV]?.trim(),
    // Packaged server (`apps/server/dist/worker/worker.mjs` next to `index.js`).
    path.resolve(import.meta.dirname, "worker", "worker.mjs"),
    path.resolve(import.meta.dirname, "..", "worker", "worker.mjs"),
    // Monorepo checkout (`packages/worker/dist/worker.mjs`).
    path.resolve(import.meta.dirname, "../../../worker/dist/worker.mjs"),
    path.resolve(process.cwd(), "packages/worker/dist/worker.mjs"),
  ];

  for (const candidate of candidates) {
    if (
      candidate !== undefined &&
      candidate.length > 0 &&
      existsSync(candidate)
    ) {
      return candidate;
    }
  }
  return undefined;
}

interface CachedWorkerBundle {
  readonly path: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly content: Buffer;
  readonly sha256: string;
}

const bundleCache = new Map<string, CachedWorkerBundle>();

async function readBundleWithDigest(
  env: EnvTable,
  explicitPath?: string
): Promise<{
  readonly content: Buffer;
  readonly sha256: string;
} | null> {
  const bundlePath = resolveWorkerBundlePath(env, explicitPath);
  if (bundlePath === undefined) {
    return null;
  }
  const info = await stat(bundlePath);
  const cached = bundleCache.get(bundlePath);
  if (
    cached !== undefined &&
    cached.mtimeMs === info.mtimeMs &&
    cached.size === info.size
  ) {
    return { content: cached.content, sha256: cached.sha256 };
  }
  const content = await readFile(bundlePath);
  const sha256 = createHash("sha256").update(content).digest("hex");
  bundleCache.set(bundlePath, {
    path: bundlePath,
    mtimeMs: info.mtimeMs,
    size: info.size,
    content,
    sha256,
  });
  return { content, sha256 };
}

/** Read the SHA-256 hex digest of the Brain's compiled Worker bundle, if built. */
export async function readWorkerBundleDigest(
  env: EnvTable = process.env,
  explicitPath?: string
): Promise<string | null> {
  const bundle = await readBundleWithDigest(env, explicitPath);
  return bundle?.sha256 ?? null;
}

/** Render the Brain-hosted POSIX shell pure-Worker installer script. */
export function renderInstallShScript(options: {
  readonly brainOrigin: string;
  readonly pairingCode?: string;
  readonly name?: string;
}): string {
  const quotedOrigin = posixSingleQuote(options.brainOrigin);
  const quotedCode = posixSingleQuote(options.pairingCode ?? "");
  const quotedName = posixSingleQuote(options.name ?? "");

  return `#!/usr/bin/env sh
set -eu

BRAIN_URL=${quotedOrigin}
DEFAULT_PAIRING_CODE=${quotedCode}
DEFAULT_COMPUTER_NAME=${quotedName}
PAIRING_CODE="\${AIFY_PAIRING_CODE:-$DEFAULT_PAIRING_CODE}"
COMPUTER_NAME="\${AIFY_COMPUTER_NAME:-$DEFAULT_COMPUTER_NAME}"
INSTALL_DIR="\${AIFY_WORKER_DIR:-$HOME/.aify-worker}"
BIN_DIR="\${AIFY_WORKER_BIN_DIR:-$HOME/.local/bin}"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js >= 22 is required to run the Aify Worker." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Error: Node.js >= 22 is required (found $(node -v))." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR" "$BIN_DIR"

TMP_BUNDLE="$INSTALL_DIR/worker.mjs.tmp"
curl -fsSL "$BRAIN_URL${WORKER_BUNDLE_ROUTE}" -o "$TMP_BUNDLE"
EXPECTED_SHA="$(curl -fsSL "$BRAIN_URL${WORKER_BUNDLE_SHA256_ROUTE}?format=text" | tr -d '\\r\\n[:space:]')"

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA="$(sha256sum "$TMP_BUNDLE" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA="$(shasum -a 256 "$TMP_BUNDLE" | awk '{print $1}')"
else
  ACTUAL_SHA="$(node -e 'const fs=require("node:fs"),c=require("node:crypto");console.log(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"))' "$TMP_BUNDLE")"
fi

if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  rm -f "$TMP_BUNDLE"
  echo "Error: Worker bundle SHA-256 verification failed." >&2
  exit 1
fi

mv "$TMP_BUNDLE" "$INSTALL_DIR/worker.mjs"
chmod 755 "$INSTALL_DIR/worker.mjs"

cat > "$BIN_DIR/aify-worker" <<'EOF'
#!/usr/bin/env sh
exec node "\${AIFY_WORKER_DIR:-$HOME/.aify-worker}/worker.mjs" "$@"
EOF
chmod 755 "$BIN_DIR/aify-worker"

if [ -n "$PAIRING_CODE" ]; then
  if [ -n "$COMPUTER_NAME" ]; then
    exec node "$INSTALL_DIR/worker.mjs" worker join "$BRAIN_URL" "$PAIRING_CODE" --name "$COMPUTER_NAME"
  else
    exec node "$INSTALL_DIR/worker.mjs" worker join "$BRAIN_URL" "$PAIRING_CODE"
  fi
fi

echo "Installed Aify Worker to $INSTALL_DIR/worker.mjs"
echo "Run: node \\"$INSTALL_DIR/worker.mjs\\" worker join \\"$BRAIN_URL\\" <pairing-code>"
`;
}

/** Render the Brain-hosted Windows PowerShell pure-Worker installer script. */
export function renderInstallPs1Script(options: {
  readonly brainOrigin: string;
  readonly pairingCode?: string;
  readonly name?: string;
}): string {
  const originExpr = powerShellStringExpr(options.brainOrigin);
  const codeExpr = powerShellStringExpr(options.pairingCode ?? "");
  const nameExpr = powerShellStringExpr(options.name ?? "");

  return `$ErrorActionPreference = 'Stop'

$BrainUrl = ${originExpr}
$PairingCode = if ($env:AIFY_PAIRING_CODE) { $env:AIFY_PAIRING_CODE } else { ${codeExpr} }
$ComputerName = if ($env:AIFY_COMPUTER_NAME) { $env:AIFY_COMPUTER_NAME } else { ${nameExpr} }
$InstallDir = if ($env:AIFY_WORKER_DIR) { $env:AIFY_WORKER_DIR } else { Join-Path $HOME '.aify-worker' }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'Node.js >= 22 is required to run the Aify Worker.'
  exit 1
}

$NodeMajor = [int](node -p 'Number(process.versions.node.split(".")[0])')
if ($NodeMajor -lt 22) {
  Write-Error "Node.js >= 22 is required (found $(node -v))."
  exit 1
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$TmpBundle = Join-Path $InstallDir 'worker.mjs.tmp'
$BundlePath = Join-Path $InstallDir 'worker.mjs'

Invoke-WebRequest -UseBasicParsing -Uri "$BrainUrl${WORKER_BUNDLE_ROUTE}" -OutFile $TmpBundle
$ExpectedSha = (Invoke-WebRequest -UseBasicParsing -Uri "$BrainUrl${WORKER_BUNDLE_SHA256_ROUTE}?format=text").Content.Trim().ToLowerInvariant()
$ActualSha = (Get-FileHash -Path $TmpBundle -Algorithm SHA256).Hash.ToLowerInvariant()

if ($ActualSha -ne $ExpectedSha) {
  Remove-Item -Force $TmpBundle -ErrorAction SilentlyContinue
  Write-Error 'Worker bundle SHA-256 verification failed.'
  exit 1
}

Move-Item -Force $TmpBundle $BundlePath

if ($PairingCode) {
  if ($ComputerName) {
    & node $BundlePath worker join $BrainUrl $PairingCode --name $ComputerName
  } else {
    & node $BundlePath worker join $BrainUrl $PairingCode
  }
  exit $LASTEXITCODE
}

Write-Host "Installed Aify Worker to $BundlePath"
Write-Host "Run: node \`"$BundlePath\`" worker join \`"$BrainUrl\`" <pairing-code>"
`;
}

/**
 * Register public Worker pairing, bundle download, and installer script routes
 * before the Operator Access Token middleware.
 */
export function registerWorkerDistRoutes(
  app: Hono<HonoEnv>,
  options: {
    readonly runtime: ServerRuntime;
    readonly env?: EnvTable;
    readonly workerBundlePath?: string;
  }
): void {
  const env = options.env ?? process.env;

  app.post(WORKER_PAIR_ROUTE, async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: "BAD_REQUEST", message: "Request body must be valid JSON." },
        400
      );
    }

    const parsed = pairRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "BAD_REQUEST", message: "Invalid pairing payload." },
        400
      );
    }

    try {
      const paired = await options.runtime.computerService.exchangePairingCode(
        parsed.data
      );
      const requestOrigin = new URL(c.req.url).origin;
      const [identity, workerPayload] = await Promise.all([
        options.runtime.brainAccess.getIdentity(),
        options.runtime.brainAccess.getWorkerEndpointsPayload(requestOrigin),
      ]);
      return c.json(
        {
          ...paired,
          brainId: identity.brainId,
          brainPublicKey: identity.ed25519.publicKey,
          brainX25519PublicKey: identity.x25519.publicKey,
          endpoints: workerPayload.endpoints ?? [],
        },
        200
      );
    } catch (error) {
      if (error instanceof ApiError) {
        return c.json(
          {
            error: error.code,
            message: error.message,
          },
          error.status as 400 | 401 | 404 | 409
        );
      }
      throw error;
    }
  });

  app.get(WORKER_BUNDLE_ROUTE, async (c) => {
    const bundle = await readBundleWithDigest(env, options.workerBundlePath);
    if (bundle === null) {
      return c.json(
        {
          error: "WORKER_BUNDLE_UNAVAILABLE",
          message:
            "Worker bundle is not built yet. Run `vp run @workspace/worker#build`.",
        },
        503
      );
    }

    return new Response(new Uint8Array(bundle.content), {
      status: 200,
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "no-store",
        etag: `"${bundle.sha256}"`,
        "x-aify-worker-sha256": bundle.sha256,
        "x-aify-worker-protocol": String(WORKER_PROTOCOL_VERSION),
      },
    });
  });

  app.get(WORKER_BUNDLE_SHA256_ROUTE, async (c) => {
    const bundle = await readBundleWithDigest(env, options.workerBundlePath);
    if (bundle === null) {
      return c.json(
        {
          error: "WORKER_BUNDLE_UNAVAILABLE",
          message:
            "Worker bundle is not built yet. Run `vp run @workspace/worker#build`.",
        },
        503
      );
    }

    if (c.req.query("format") === "text") {
      return c.text(`${bundle.sha256}\n`, 200, {
        "cache-control": "no-store",
      });
    }

    return c.json(
      {
        sha256: bundle.sha256,
        protocolVersion: WORKER_PROTOCOL_VERSION,
        size: bundle.content.byteLength,
      },
      200,
      { "cache-control": "no-store" }
    );
  });

  app.get(WORKER_INSTALL_SH_ROUTE, async (c) => {
    const { pairingCode, name } = parseInstallQuery({
      code: c.req.query("code"),
      name: c.req.query("name"),
    });

    const script = renderInstallShScript({
      brainOrigin: await options.runtime.brainAccess.resolveScriptOrigin(
        c.req.url
      ),
      ...(pairingCode === undefined ? {} : { pairingCode }),
      ...(name === undefined ? {} : { name }),
    });

    return c.text(script, 200, {
      "content-type": "text/x-shellscript; charset=utf-8",
      "cache-control": "no-store",
    });
  });

  app.get(WORKER_INSTALL_PS1_ROUTE, async (c) => {
    const { pairingCode, name } = parseInstallQuery({
      code: c.req.query("code"),
      name: c.req.query("name"),
    });

    const script = renderInstallPs1Script({
      brainOrigin: await options.runtime.brainAccess.resolveScriptOrigin(
        c.req.url
      ),
      ...(pairingCode === undefined ? {} : { pairingCode }),
      ...(name === undefined ? {} : { name }),
    });

    return c.text(script, 200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
  });
}
