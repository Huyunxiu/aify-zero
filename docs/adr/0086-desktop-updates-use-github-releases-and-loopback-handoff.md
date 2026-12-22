# Desktop updates use GitHub Releases and a loopback handoff

The macOS desktop shell checks GitHub Releases for updates, downloads the archive in the main
process with real progress, speed, cancellation, and SHA-256 verification, and then hands the
verified archive to Electron `autoUpdater` (`serverType: "json"`) through an ephemeral
`127.0.0.1` HTTP server. The shell stays on Electron Forge and uses per-architecture static
**Update Manifest** files (`update-darwin-arm64.json` and `update-darwin-x64.json`).

## Considered Options

- **Use `update-electron-app` and `update.electronjs.org`.** That public service ignores GitHub
  Prereleases, so builds on `0.0.1-beta.1` would never receive `0.0.1-beta.2` or later beta
  releases. It also cannot expose download speed, cancellation, or local **Update Channel**
  filtering.
- **Migrate packaging from Electron Forge to `electron-builder`.** The repository already builds
  and verifies the desktop shell with Electron Forge 8 and its Vite plugin. Migrating the whole
  packaging toolchain adds unnecessary churn when Electron Forge already ships `MakerZIP`,
  `MakerDMG`, `osxSign`, and `osxNotarize`.
- **GitHub Releases API with a loopback handoff (chosen).** The main process reads the GitHub
  Releases API (overridable with `AIFY_UPDATE_API_URL` for local rehearsal), applies strict SemVer
  and **Update Channel** rules that never downgrade, streams the `.zip` archive to disk while
  reporting progress and transfer speed, checks SHA-256, and serves the local manifest and archive
  over a token-protected `127.0.0.1` port to Squirrel.Mac.

## Consequences

- **Update Mode** (`automatic` or `manual`) and **Update Channel** (`stable` or `beta`) live in
  desktop `userData` (`update-preferences.json`), not in server SQLite.
- Draft releases stay invisible to end users, and reverting a bad release to Draft halts further
  downloads immediately. Recovery uses a forward-fix release (`v0.0.1-beta.N+1`) instead of
  downgrades.
- `apps/desktop/forge.config.ts` sets `NSAppTransportSecurity.NSAllowsLocalNetworking` to `true`
  so Squirrel.Mac can read the ephemeral loopback **Update Manifest**.
- Each macOS architecture produces its own **Update Manifest** so `arm64` and `x64` uploads never
  overwrite each other on a shared GitHub Release.
