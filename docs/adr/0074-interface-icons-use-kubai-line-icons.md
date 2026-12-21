# Interface icons use Kubai line icons

The interface uses the Kubai line icons for every icon that Lucide supplied. The default
**Icon Style** is Line. The **ThemeProvider** holds the active **Icon Style** and exposes
`iconStyle` and `setIconStyle`; a caller can select Line, Line two-tone, Solid, or Solid tint.
This change adds no settings UI and keeps no Lucide fallback.

The interface imports icons from `@workspace/ui/icons`, which keeps the names that the
interface already used. The wrapper reads the **Icon Style** from the **ThemeProvider**,
applies the interface stroke width, and lets the icon motion follow the closest button, link,
or menu item.

## Considered Options

- **Keep the Lucide icons.** Lucide has no motion and no Icon Style family. The interface would
  keep a second icon library beside the Kubai line icons.
- **Use the Kubai layered or two-tone solid icons.** These packages lack the generic controls
  (plus, check, x, chevrons) that the interface uses. Covering the whole interface would need
  new icons for those controls.
- **Keep Lucide as a fallback.** A fallback would keep the Lucide dependency and a second icon
  path. This change removes both.
- **Add a settings UI.** This change adds no user-facing control for the Icon Style. A caller
  changes it through the ThemeProvider.

## Consequences

- `lucide-react` is removed from the UI package, the desktop package, the workspace catalog, and
  the lockfile.
- The interface icons live in `packages/ui/src/icons`. A new icon adds a wrapper there and
  imports it by name.
- The Icon Style is stored under `icon-style` and follows the ThemeProvider across tabs.
- The custom `FolderIcon` in `packages/ui/src/blocks/folder-icon.tsx` is not a Lucide icon and
  stays separate.
- The shadcn CLI has no Kubai icon library. New shadcn components must import icons from
  `@workspace/ui/icons`.
