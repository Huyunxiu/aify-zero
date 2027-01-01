# Packaging

Both applications ship their own ripgrep executable because the agent `glob` and `grep` tools run
it directly. An executable cannot be bundled into JS or run from inside an `asar` archive.
`scripts/stage-ripgrep.ts` copies the `@vscode/ripgrep` binary for the current platform and sets
its execute bit.

- **Desktop**: `vp run package:desktop` stages the binary into `apps/desktop/resources/bin/rg`
  and stages bundled Built-in Plugins (`@aify/artifacts` offline runtime assets built from
  `plugins/artifacts` plus `@aify/deepseek-tools`) into `apps/desktop/resources/builtin-plugins/`
  before packaging.
  `packagerConfig.extraResource` copies them into `Resources/resources/`, and the main process
  points `AIFY_RIPGREP_PATH` and `AIFY_BUILTIN_PLUGINS_DIR` at them (and prepends `bin` to `PATH`)
  before forking the embedded server.
- **Server**: `vp run package:server` builds `apps/server/dist` with Vite, then runs
  `scripts/stage-server-dist.ts` to add `node_modules/@libsql/`, the platform package for
  `@lydell/node-pty`, `@img` (`sharp`), `bin/rg`, SQL `migrations`, `builtin-plugins`
  (including `artifacts` and `deepseek-tools`), and an ESM `package.json`.
  Start the standalone bundle with `node apps/server/dist/index.js`.

The agent resolves ripgrep in this order: `AIFY_RIPGREP_PATH` -> bundled `bin/rg` -> `rg` on
`PATH`. Local development works without staging the binary.

## Desktop packaging and verification

Desktop packaging stays on Electron Forge 8 (`apps/desktop/forge.config.ts`) and targets macOS
`arm64` and `x64` on native hosts.

- Native dependencies (`@libsql`, `@lydell/node-pty`, `@img/sharp`, and `@vscode/ripgrep`) only
  install optional binaries for the host architecture. Both `prePackage` and `packageAfterCopy`
  fail fast when the target architecture does not match `process.arch`.
- `apps/desktop/vite.main.config.mts` bundles `partysocket` and `ws` into the main-process bundle
  so the packaged app does not fail with a missing `ws` module.
- `packagerConfig.asar.unpack` unpacks both `@lydell` (to keep the macOS `spawn-helper` executable
  with `chmod 0o755`) and `@img` (for `libvips` `.dylib` libraries, which
  `AutoUnpackNativesPlugin` does not unpack on its own).
- `packagerConfig.extendInfo` enables `NSAppTransportSecurity.NSAllowsLocalNetworking` so
  Squirrel.Mac can read the ephemeral `127.0.0.1` loopback feed.

Run `vp run verify:desktop` after `vp run package:desktop` to check bundle entrypoints, native
addons, shared libraries, permissions, `rg`, SQL migrations, `Info.plist`, Mach-O
architectures, bundled Built-in Plugin manifests and Skills, and the absence of standalone
stdio CLI symbols in the bundles.

## macOS CD release flow

The release workflow lives in `.github/workflows/release-desktop.yml`.

1. Bump `apps/desktop/package.json` using SemVer (`0.0.1-beta.1` -> `0.0.1-beta.2` -> `0.0.1`):
   ```sh
   vp run release:version
   ```
   The script uses `bumpp` with commit message `chore(desktop): v%s` and `--no-push` so a
   maintainer reviews before pushing.
2. Push the commit and the `v*` tag when ready to build a Draft Release.
3. GitHub Actions builds on native `macos-15` (`arm64`) and `macos-15-intel` (`x64`) runners.
   Each runner builds `.dmg` (`ULFO`) and `.zip`, runs `scripts/verify-desktop-package.ts`, checks
   codesign/stapler/Gatekeeper when signed, and writes an architecture-specific **Update Manifest**
   with `scripts/generate-mac-update-manifest.ts`.
4. The `publish-release` job creates a **Draft** GitHub Release with generated release notes. Tags
   containing `-` are marked as prereleases automatically.

### GitHub Secrets

Configure secrets in repository **Settings -> Secrets and variables -> Actions**. Never commit or
paste secret values in chat.

| Purpose                            | Secret Name                    | Notes                                          |
| ---------------------------------- | ------------------------------ | ---------------------------------------------- |
| Code signing                       | `APPLE_CERTIFICATE_P12_BASE64` | Base64-encoded Developer ID Application `.p12` |
| Code signing                       | `APPLE_CERTIFICATE_PASSWORD`   | Password for the `.p12` file                   |
| Notarization (Option A, preferred) | `APPLE_API_KEY_P8_BASE64`      | Base64-encoded App Store Connect `.p8` key     |
| Notarization (Option A)            | `APPLE_API_KEY_ID`             | App Store Connect API Key ID                   |
| Notarization (Option A)            | `APPLE_API_ISSUER`             | Issuer UUID (required for Team keys)           |
| Notarization (Option B, fallback)  | `APPLE_ID`                     | Apple ID email                                 |
| Notarization (Option B)            | `APPLE_PASSWORD`               | App-specific password                          |
| Notarization (Option B)            | `APPLE_TEAM_ID`                | 10-character Developer Team ID                 |

Local builds and PR CI checks run unsigned when these secrets are absent.

## Safe rehearsal and testing

- **Workflow dry run**: Trigger `.github/workflows/release-desktop.yml` with `workflow_dispatch`
  and `dry_run: true`. Both architectures build, sign, notarize, verify, and upload Actions
  artifacts without creating a GitHub Release.
- **Local update feed override**: Set `AIFY_UPDATE_API_URL` to a local mock GitHub Releases JSON
  endpoint to test progress percentage, transfer speed, cancellation, channel filtering, and
  draft-unpublish stop-the-bleed without publishing real releases.
- **PR regression check**: `.github/workflows/ci.yml` runs unsigned `vp run package:desktop` and
  `vp run verify:desktop` on every push and pull request.

## Local update UI workbench

Run Storybook to see the desktop update states without an Electron window:

```sh
vp run storybook
```

Open `Blocks/Settings/UpdateSettings` or `Blocks/SidebarUpdateItem`. The toolbar changes the theme,
the light or dark mode, and the language. `UpdateSettings/InteractiveFlow` moves through checking,
available, downloading, cancel or retry, verifying, and ready with the card buttons.

## Local update feed

`vp run mock:desktop-update` starts a GitHub Releases JSON feed on `127.0.0.1:4321`. The server
prints the current scenario and a command that starts the desktop app against this feed:

```sh
vp run mock:desktop-update
AIFY_UPDATE_API_URL=http://127.0.0.1:4321/releases vp run dev:desktop
```

The mock serves arm64 and x64 Update Manifests. It also streams archive downloads at 1500 KB/s by
default. Run `vp run mock:desktop-update --help` to see all options. Some common scenarios are:

```sh
# A slower check and a 1024 KB/s download.
vp run mock:desktop-update --version 0.0.2-beta.2 --check-delay-ms 1000 --throttle-kbps 1024

# One beta release and one final release.
vp run mock:desktop-update --version 0.0.2-beta.1 --stable-version 0.0.1

# A draft release, or a manifest with a wrong SHA-256.
vp run mock:desktop-update --draft true
vp run mock:desktop-update --corrupt-sha256 true
```

The mock server makes no external requests. Stop it with Ctrl+C.

## Rollback SOP

1. **Pre-release gate**: Inspect the Draft GitHub Release artifacts and verify the `.dmg` opens
   cleanly before publishing.
2. **Immediate stop**: If a published release has a bug, revert the GitHub Release back to
   **Draft** immediately. Clients stop seeing it on their next check.
3. **Forward-fix recovery**: Fix the defect on `main` and ship `v0.0.1-beta.N+1` (or the next
   higher SemVer). The updater never downgrades automatically, so forward-only database migrations
   stay safe.
4. **Severe startup crash fallback**: Direct affected operators to download and drag-install the
   previous working `.dmg` manually from GitHub Releases.
