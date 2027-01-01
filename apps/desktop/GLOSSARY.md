# Desktop

The shell around a session: the window, the tray that keeps the process alive, and the system
notice that tells a person a turn settled. It has no vocabulary for what a session does; those
words come from `packages/agent`.

## Language

**Icon Role**:
One of the two icons that the application shows outside its window: the App Icon and the Tray
Icon. Each role has its own Logo Source.
_Avoid_: icon kind, icon type, icon slot

**Logo Source**:
The one file that an icon is built from, and the authority for every size of that icon. A
square drawing: an SVG, or a PNG when there is no vector.
_Avoid_: 原图, 母版, source image, original artwork

**App Icon**:
The icon of the application itself: one opaque rounded square. It reaches the Dock, the app
bundle, the Windows package, and the browser tab, at the size that each one needs. The file
that a browser reads keeps its own name, `favicon.ico`.
_Avoid_: app logo, brand image

**Tray Icon**:
The flat monochrome glyph that the menu bar shows while the process lives. It has its own Logo
Source, because it has no background and macOS tints it.
_Avoid_: tray logo, status icon, menu bar icon

**Update Channel**:
The release track (`stable` or `beta`) chosen locally on the machine. `stable` accepts only
final releases; `beta` accepts both prereleases and final releases. Switching from `beta` to
`stable` never downgrades the installed build.
_Avoid_: release track, build ring, flavor

**Update Mode**:
The local download policy (`automatic` or `manual`) stored on the machine. `automatic`
downloads eligible updates quietly in the background; `manual` waits for the operator to
click to start the download.
_Avoid_: download policy, update behavior

**Update Manifest**:
The architecture-specific static JSON file (`update-darwin-arm64.json` or
`update-darwin-x64.json`) attached to a GitHub Release. It names the archive URL, version,
SHA-256 digest, byte size, publication date, and optional release notes.
_Avoid_: feed file, release metadata JSON

**External Open**:
Opening a local workspace file, workspace directory, or materialized **Deliverable** in an
installed operating-system application, or revealing it in the OS file manager. It is distinct
from the in-app **Viewer Registry** (`Open with`) switcher that selects a Plugin file viewer.
_Avoid_: open with, system launcher, native open
