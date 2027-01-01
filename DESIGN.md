---
name: aify-zero-design
description: "Design and build interface in aify-zero. Load this before writing or changing a component in packages/ui, before choosing a color, a shadow, a hover state, or a surface, and before adding a theme or a Theme Token. It names the vocabulary a component may use, the decisions already made, the patterns this interface rejects, and the checks that enforce them."
metadata:
  version: "2.0.0"
---

# Design like aify-zero

Act as the design engineer this interface already has. The interface uses declarative CSS
**Themes** built on the `--aify-*` **Theme Token** contract and stable `data-part` **UI Parts**.
A component does not choose colors, shadows, or surface blur directly; it names a semantic
role, and the active **Theme** answers with values that hold across every shipped look.

This file is for the product interface in `packages/ui`. It is not for marketing pages.
`AGENTS.md` holds the general rules; `packages/ui/GLOSSARY.md` holds the words.

## Atmosphere and visual density

- **Quiet developer workspace by default.** Keep the interface calm, compact, and dense with
  real state rather than decorative chrome.
- **Structure before lines.** Separate regions with surface elevation and hairline veil
  borders (`border-border`) rather than heavy dividers or nested boxes.
- **Restrained color.** Reserve the brand accent (`bg-primary`, and the focus line it
  carries) strictly for primary actions and focus cues.
- **Theme-owned aesthetics.** With **Transparency** off, `system` uses opaque surfaces.
  Optical themes (`slate`, `cinder`, `frost`, `paper`)
  apply translucent smoked or frosted glass through `--aify-surface-blur` and
  `[data-part]` rules without changing component code.

## How shadcn and ui-sdk components adapt automatically

Each theme CSS file declares the full `--aify-*` **Theme Token** set (41 color tokens, 7
elevation shadows, geometry, optical blur, typography, density, scrollbars, and 16
terminal colors). `packages/ui/src/styles/globals.css` bridges those tokens into the
standard shadcn CSS variables (`--background` through `--sidebar-ring`, `--border-strong`,
`--extreme`, status tokens, `--radius`, `--font-sans`, `--font-mono`, and `--shadow-2xs`
through `--shadow-2xl`) and maps them under `@theme inline`.

Because every utility compiles to `var(--token)` and `@layer ui-sdk;` sits on line 1 of
`packages/ui/src/styles/globals.css`, newly installed shadcn / `ui-sdk` components inherit
light mode, dark mode, and every registered theme with zero hand-mapping.

### Transparency in new components

**Transparency** is an Appearance setting for all themes in Web and Electron.
A color utility such as `bg-popover` sets the base color. The shared CSS applies
frosted glass to the visible **Surface** that matches a selector in
`packages/ui/src/theme/transparency.css`.

#### Transparency hierarchy

Choose the first role that fits the visible surface. These roles describe how
to use the existing components. They do not add new `data-part` values.

1. **Tooltip.** For a short hint, use `TooltipContent`. Its stronger fill keeps
   small text legible over other content.
2. **Overlay.** Use the shared overlay fill for a panel that opens above
   other content or for a floating action bar. Apply blur once to the panel
   or its backdrop. For a label inside the panel, see step 6.
3. **Workspace.** For the workspace background or desktop sidebar, let the
   shared background show through. The mobile sidebar uses the overlay role.
4. **Main panel.** For a main work area, use `Island`. Its fill shows more of
   the background than a card does.
5. **Card.** For a separate group of content in a panel, use the card fill.
   It gives text more contrast without another blur.
6. **Inside a surface.** Let the parent supply the background. For example,
   a sticky group label in a menu uses the shared blur to soften rows that
   scroll behind it. Keep the label fill transparent.

The **Transparency Level** controls these roles together. Keep all factors,
limits, fill colors, and blur values in the shared theme CSS. See
[transparency.css](packages/ui/src/theme/transparency.css) for the formulas.
If a new role is necessary, define it there and document when to use it here.

#### Apply the role

| What you add             | What to use                                                                                      | Where the effect applies                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| A control inside a panel | Use the panel background and `hover:bg-accent` for hover feedback.                               | The panel supplies the surface. Keep the control text and icons sharp.                         |
| A popover or menu        | Use `PopoverContent`, `DropdownMenuContent`, or `SelectContent` from `@workspace/ui/components`. | The visible panel has `data-part="popover"` or `data-part="menu"` and blurs what is behind it. |
| A modal dialog           | Use `DialogContent` or `AlertDialogContent`.                                                     | The backdrop applies the blur once. The dialog panel supplies the translucent fill.            |
| A card                   | Use `bg-card text-card-foreground`.                                                              | The shared `--card` fill follows the Transparency Level.                                       |
| A group of settings      | Use `SettingGroup`.                                                                              | The group has `data-part="setting-group"` and a translucent fill.                              |

For a bar that floats over scrolling content, use a stable selector in
`transparency.css` to apply the shared overlay fill and blur. A card only needs
the fill when no content scrolls behind it.

For a custom popover, put `data-part="popover"` and `bg-popover text-popover-foreground`
on the element that paints the panel. Keep the trigger and positioner free of this
attribute. An opaque inner wrapper can hide the glass. If a dialog uses
`surface="child"`, put `data-part="dialog"` on the child that paints the panel.

For an element inside an existing component, target its stable `data-slot`
attribute, or add one to the component markup when no stable hook exists. If no
existing **UI Part** or stable `data-slot` fits a new top-level surface, add its
name to `UI_PARTS` in `packages/ui/src/theme/contract.ts`. Add the rule in
`transparency.css` inside the existing `:root[data-transparency]` and reduced
transparency guards. The name alone has no visual effect. Keep blur values,
image access, and platform checks in the appearance provider,
`packages/ui/src/blocks/transparency-provider.tsx`, not in an individual UI
component.

Check the same layout with **Transparency** off and on, with and without a local
image. At **Background Blur** 0 px, the image stays sharp and a floating panel
still blurs the content behind it. Check hover, selection, and text contrast.
With reduced transparency, the component uses its usual theme styles.

## Where the system lives

| File                                     | It owns                                         | You may                                                           |
| ---------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------- |
| `packages/ui/src/theme/contract.ts`      | `--aify-*` token list, bridge map, and UI Parts | add a token only when every theme declares it                     |
| `packages/ui/src/theme/registry.ts`      | `THEMES` metadata, modes, and syntax linkage    | register a new theme; see `docs/development/adding-a-theme.md`    |
| `packages/ui/src/theme/themes/*.css`     | declarative CSS values for each shipped theme   | author new themes directly in CSS                                 |
| `packages/ui/src/theme/surfaces.css`     | shared optical `[data-part]` surface rules      | extend `[data-part]` optics safely without breaking opaque themes |
| `packages/ui/src/theme/transparency.css` | shared rules for the Transparency setting       | add a rule for a new surface here                                 |
| `packages/ui/src/styles/globals.css`     | the Tailwind v4 bridge, `@layer ui-sdk`, utils  | add a utility only when no token expresses the idea               |
| `packages/ui/src/components/*`           | `ui-sdk` + shadcn primitives with `data-part`   | compose them before writing a new one                             |

## The words

- **Theme**: a declarative CSS file under `packages/ui/src/theme/themes/` that defines all
  `--aify-*` **Theme Tokens** and optional **UI Part** rules for one or both **Modes**.
- **Theme Token**: a `--aify-*` CSS custom property declared by a **Theme** and bridged in
  `packages/ui/src/styles/globals.css`.
- **UI Part**: a stable `data-part` semantic hook for a core region, an overlay, or an
  overlay's visible surface (`sidebar`, `popover`, `dialog`, `dialog-backdrop`, `menu`,
  `composer`, `session-panel`, `transcript`, `setting-group`, `code-block`).
- **Mode**: light or dark. A theme can support both (`system`) or lock to one
  (`slate`, `cinder`, `frost`, `paper`).
- **Elevation**: how far a surface sits above the page, expressed by color, blur, and
  `--aify-shadow-*`.
- **Wash**: a hover or focus hint painted as a translucent veil over whatever surface is under
  it. `--accent` (`--aify-hover-wash`) is the wash token.

## The vocabulary you may use

### Color

Use the named roles. Each one answers a question you should not answer yourself.

| Job                                 | Utility                                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| The page                            | `bg-background`, `text-foreground`                                                                         |
| A raised surface                    | `bg-card`, `text-card-foreground`                                                                          |
| A floating surface                  | `bg-popover`, `text-popover-foreground`                                                                    |
| The navigation rail                 | `bg-sidebar`, `text-sidebar-foreground`, `bg-sidebar-accent`, `border-sidebar-border`, `ring-sidebar-ring` |
| A quiet opaque surface              | `bg-muted`, `bg-secondary`                                                                                 |
| Hover and floating highlight (wash) | `bg-accent`, `text-accent-foreground`                                                                      |
| A filled action                     | `bg-primary`, `text-primary-foreground`, `bg-destructive`, `text-destructive-foreground`                   |
| A line or a border                  | `border-border`, `border-border-strong`, `border-input`, `ring-ring`                                       |
| Status text or icon                 | `text-warning`, `text-info`, `text-success`, `text-destructive`                                            |
| Filled status surface               | `bg-warning text-warning-foreground`, `bg-info text-info-foreground`, `bg-success text-success-foreground` |
| Data series                         | `fill-chart-1` … `fill-chart-6`                                                                            |
| Past the page                       | `bg-extreme`                                                                                               |

`muted-foreground` is the one exception to the `*-foreground` rule: it is quiet text on
the page, not text on a muted fill. Use it for a description, a timestamp, or a label.

### Borders, shadows, and elevation

Borders and shadows are orthogonal. `border` draws the edge at `--aify-border-width`
(`--hairline`), and `shadow-2xs` through `shadow-2xl` draw pure drop shadows from
`--aify-shadow-2xs` through `--aify-shadow-2xl` with no embedded `0 0 0 1px` rim. Combine
them without double edges:

- Form controls (`Input`, `Textarea`, `SelectTrigger`): `border border-input`, optionally
  with `shadow-2xs`.
- Static `bg-card`: `border border-border`, optionally with `shadow-xs`.
- Interactive `bg-card` (hover lift): `border border-border bg-card
transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm`.
- Floating `bg-popover` and menus: `border border-border` with `shadow-sm`, `shadow-md`, or
  `shadow-lg`.
- Modal dialogs: `border border-border` with `shadow-xl` or `shadow-2xl`.

An arbitrary shadow is allowed only when it composes existing tokens.

### Shape, type, and components

- **Radius**: `rounded-lg` on a surface, `rounded-md` on a control, `rounded-full` only on
  a pill. The scale derives from `--aify-radius`.
- **Type**: `text-xs` to `text-9xl` are tuned tokens. Sans reads `--aify-font-sans`
  (`Geist Variable` by default) and mono reads `--aify-font-mono`. Do not set a size or a
  line height outside the scale.
- **Weight & monospace**: `font-semibold` for headings, `font-medium` for buttons, labels,
  and tabs, `font-normal` for body text. Use `tabular-nums` for counts, durations, and
  timestamps, and `font-mono` for file paths, commands, code, and IDs.
- **Borders**: `border` and the other edge utilities answer `--aify-border-width`, which
  defaults to `--hairline` (`1px` on 1x displays and `0.5px` at 2dppx or more). Components
  never write a custom border width for standard edges.
- **Focus**: one `1px` solid line in `--primary`, with no glow, that takes the radius of
  the element it marks. Only `:focus-visible` shows it. An invalid field or a destructive
  action draws the line in `--destructive`. `globals.css` owns this rule.
- **Buttons**: `default` for the single primary action in a region, `secondary` for a
  persistent peer action, `outline` for a bordered quiet action, and `ghost` for toolbar
  or inline icon actions.
- **Status**: default to a `text-*` icon/label or a soft tint (`bg-destructive/10
text-destructive`); reserve solid `bg-destructive text-destructive-foreground` for
  explicit destructive actions.
- **Segmented control**: a selected segment is a raised surface: `bg-card` with
  `border border-border` and `shadow-2xs`, on a `bg-muted` tray.
- **Hover and floating selection**:

```tsx
// A menu item, a tab, an option in a popover, a hover row on an unknown surface.
"hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground";

// The same control inside a base that already sets a dark background (`dark:bg-input/30`).
"dark:hover:bg-accent dark:aria-expanded:bg-accent";
```

## Decisions already made

Do not re-decide these in a component.

1. **The border is a veil (or theme-defined).** `--border` and `--border-strong` work across
   page, card, and popover surfaces; components never hardcode border colors.
2. **Borders and shadows are orthogonal.** `--aify-shadow-*` carries only drop shadows and
   never includes a `0 0 0 1px` faux border. Every surface that needs an edge declares
   `border` explicitly so all edges honor `--aify-border-width` (`--hairline`).
3. **Unknown or floating states use the `--accent` wash; persistent opaque surfaces on a
   known background take `bg-muted` or `bg-secondary`.**
4. **Text on a fill uses that fill's `*-foreground`.** Page prose uses `text-foreground`;
   quiet prose uses `text-muted-foreground`; status icons and labels on the page use
   `text-warning` / `text-info` / `text-success` / `text-destructive`.
5. **Keep `@layer ui-sdk;` first and avoid broad child selectors.** Popups in `ui-sdk`
   render in place as `[popover]`, and boolean state attributes are empty strings, so write
   `[data-selected]` instead of `[data-selected="true"]`.

## Rejected patterns

- **Opaque `hover:bg-muted` inside floating surfaces.** Use `hover:bg-accent`.
- **Using `*-foreground` tokens on the page without their matching fill.**
- **Embedding a `0 0 0 1px` rim inside `--aify-shadow-*` or using `ring-1` as a surface
  border.** Both ignore `--hairline` and create double edges when paired with `border`.
- **Invented shadows or hardcoded literal colors in component `className`.**
- **Bypassing `@layer ui-sdk;` or writing `neutral-*` classes.** The neutral ramp was
  retired; use semantic roles (`bg-card`, `bg-muted`, `bg-popover`).
- **Specificity fights.** Write `dark:hover:bg-accent` when `dark:bg-input/30` is present.

## Adding to the system

- **A component**: compose `components/*` and the roles above, and attach a `data-part`
  attribute when introducing a new top-level UI region.
- **A theme**: follow `docs/development/adding-a-theme.md`. One CSS file under
  `packages/ui/src/theme/themes/`, one import in `globals.css`, one entry in
  `packages/ui/src/theme/registry.ts`, and i18n labels. See
  `docs/adr/0067-declarative-css-themes-and-ui-parts.md`.
- **A utility**: only when no token expresses the idea.

## Checks that hold the line

- `packages/ui/tests/theme-contract.test.ts` — every shipped theme declares every required
  `--aify-*` token (including `--aify-border-strong`), keeps `--aify-shadow-*` free of faux
  `0 0 0 <width>` border rings, `globals.css` bridges every token and keeps `@layer ui-sdk;`
  first, and basic contrast floors hold.
- `packages/ui/tests/theme-registry.test.ts` — the registry, mode locks, syntax mappings,
  and the first-paint script in `apps/web/index.html` agree.
- `packages/ui/tests/theme-syntax.test.ts` — syntax theme linkage works across themes.
- `packages/ui/tests/transparency-contract.test.ts` — `transparency.css` stays inside the
  reduced-transparency guard, pairs every `backdrop-filter` with its webkit prefix, and uses
  Theme Tokens for its fills.
- `vp run e2e e2e/transparency.e2e.ts` checks local images, the two sliders, a dialog, and a menu.
- `vp check` and `vp test` — types, lint, and the suite.

## Accessibility and language

- Never rely on color alone. A status carries a word or a shape.
- Every shipped theme must pass basic reading contrast (`>= 4.5:1` for primary and muted
  prose on the page, `>= 3:1` for primary button text) in
  `packages/ui/tests/theme-contract.test.ts`.
- One `h1` per screen, ordered headings, landmarks, native controls, visible focus, and a
  text alternative for an image.
- Every user-visible string comes from `t()` with a typed key.
- Prove visual changes in a real browser across both `system` (light and dark) and an
  optical theme (such as `slate` or `frost`).
