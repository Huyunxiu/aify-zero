---
name: aify-zero-design
description: "Design and build interface in aify-zero. Load this before writing or changing a component in packages/ui, before choosing a color, a shadow, a hover state, or a surface, and before adding a palette or a token. It names the vocabulary a component may use, the decisions already made, the patterns this interface rejects, and the checks that enforce them."
metadata:
  version: "1.0.0"
---

# Design like aify-zero

Act as the design engineer this interface already has. The theme is generated from a
palette using Linear's LCH/APCA model with aify-zero's blue accent, so a component does
not choose colors. It names a role, and the theme answers with a value that holds in both
modes and in every palette.

This file is for the product interface in `packages/ui`. It is not for marketing pages.
`AGENTS.md` holds the general rules; `packages/ui/GLOSSARY.md` holds the words.

## Atmosphere and visual density

- **Quiet developer workspace.** Keep the interface calm, compact, and dense with real
  state rather than decorative chrome.
- **Structure before lines.** Separate regions with surface elevation and hairline veil
  borders (`border-border`) rather than heavy dividers or nested boxes.
- **Restrained color.** Reserve aify-zero blue (`bg-primary`, and the focus line it
  carries) strictly for primary actions and focus cues. Reject decorative gradients,
  ambient glows, and marketing fluff.

## How shadcn components adapt automatically

The generator fills all 39 standard shadcn CSS variables (`--background` through
`--sidebar-ring` plus `--extreme` and status tokens) from Linear's LCH/APCA rules, and
`packages/ui/src/styles/globals.css` maps every one of them under `@theme inline`.
`--accent` itself is emitted as a 6% foreground veil paired with full-contrast
`--accent-foreground`, and `--border` is emitted as a black/white veil. Because every
utility compiles to `var(--token)`, newly installed shadcn components inherit light mode,
dark mode, and every registered palette with zero hand-mapping or custom hover utilities.

## Where the system lives

| File                                         | It owns                                          | You may                                                              |
| -------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------- |
| `packages/ui/src/theme/themes/<name>.ts`     | one palette spec and its mode anchors            | add a file and register it in `themes/index.ts`                      |
| `packages/ui/src/theme/palette.ts`           | ramps, semantic hues, and palette assembly       | read it; see `docs/development/adding-a-palette.md` to add a palette |
| `packages/ui/src/theme/recipe.ts`            | which step a surface, a control, or a line takes | change a role, and expect every palette to follow                    |
| `packages/ui/src/theme/build.ts`             | palette plus recipe into tokens                  | read it                                                              |
| `packages/ui/src/theme/sheet.ts`             | tokens into CSS text                             | read it                                                              |
| `packages/ui/src/styles/theme.generated.css` | the resolved tokens                              | never edit it; `vp run theme` writes it                              |
| `packages/ui/src/styles/globals.css`         | the seam to Tailwind, and the utilities          | add a utility only when no token expresses the idea                  |
| `packages/ui/src/components/*`               | the primitives                                   | compose them before writing a new one                                |

## The words

- **Palette**: the ramps a theme draws from. It holds colors, not decisions.
- **Recipe**: the decisions. Which step is a border, which step a surface takes, how far a
  popover lifts. One recipe serves every palette.
- **Theme**: a palette and the recipe in one mode. `system` and
  `custom` are palettes; light and dark themes are built from them.
- **Ramp**: the ordered steps of one color. **Step** is one position in it.
- **Elevation**: how far a surface sits above the background. It decides a surface's own
  color, not its shadow alone.
- **Wash**: a hover or focus hint painted as a translucent foreground veil over whatever
  surface is under it. `--accent` is the wash token.
- **Glass**: a floating surface that lets the page through a blur. A menu is glass; every
  other floating surface is opaque.

## The vocabulary you may use

### Color

Use the named roles. There are 40, and each one answers a question you should not answer
yourself.

| Job                                 | Utility                                                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| The page                            | `bg-background`, `text-foreground`                                                                         |
| A raised surface                    | `bg-card`, `text-card-foreground`                                                                          |
| A floating surface                  | `bg-popover`, `text-popover-foreground`                                                                    |
| A menu (glass)                      | `bg-popover/70`, `backdrop-blur-md`, `backdrop-saturate-150`                                               |
| The navigation rail                 | `bg-sidebar`, `text-sidebar-foreground`, `bg-sidebar-accent`, `border-sidebar-border`, `ring-sidebar-ring` |
| A quiet opaque surface              | `bg-muted`, `bg-secondary`                                                                                 |
| Hover and floating highlight (wash) | `bg-accent`, `text-accent-foreground`                                                                      |
| A filled action                     | `bg-primary`, `text-primary-foreground`, `bg-destructive`, `text-destructive-foreground`                   |
| A line or a border                  | `border-border`, `border-input`, `ring-ring`                                                               |
| Status text or icon                 | `text-warning`, `text-info`, `text-success`, `text-destructive`                                            |
| Filled status surface               | `bg-warning text-warning-foreground`, `bg-info text-info-foreground`, `bg-success text-success-foreground` |
| Data series                         | `fill-chart-1` … `fill-chart-6`                                                                            |
| Past the page                       | `bg-extreme`                                                                                               |

`muted-foreground` is the one exception to the `*-foreground` rule: it is quiet text on
the page, not text on a muted fill. Use it for a description, a timestamp, or a label.

The `neutral-*` utilities are the palette's own steps, not Tailwind's gray scale.
`neutral-0` to `neutral-20` step every unit; after that the scale jumps to 30, 40, 50, 60,
70, 80, 90, 95, and 100.
Reach for them only when a weight has no role yet; then say why in the pull request.

### Shadow and elevation pairing

Use `shadow-2xs` to `shadow-2xl`. They are the palette's elevation ladder: each name is one
rung, and each rung is part of the token set, not a literal. A dark theme gets its own
geometry, so a surface lifts in the dark instead of disappearing into it.

- `bg-card`: pair with `shadow-xs` or `border-border`.
- `bg-popover`: pair with `shadow-md` or `shadow-lg`.
- Modal dialogs: pair with `shadow-xl` or `shadow-2xl`.

An arbitrary shadow is allowed only when it composes existing tokens, such as a one-pixel
ring drawn with `var(--sidebar-border)`. A shadow that invents its own geometry belongs in
the recipe, where every palette gets it.

### Shape, type, and components

- **Radius**: `rounded-lg` on a surface, `rounded-md` on a control, `rounded-full` only on
  a pill. The scale is `--radius: 0.625rem` and its multipliers.
- **Type**: `text-xs` to `text-9xl` are tuned tokens. Sans is Geist (`font-sans`). Do not
  set a size or a line height outside the scale.
- **Weight & monospace**: `font-semibold` for headings, `font-medium` for buttons, labels,
  and tabs, `font-normal` for body text. Use `tabular-nums` for counts, durations, and
  timestamps, and `font-mono` for file paths, commands, code, and IDs.
- **Borders**: one physical pixel. `border` and the other edge utilities answer
  `--hairline`, which is `1px` on a 1x display and `0.5px` at 2dppx or more, so an edge
  never draws two device pixels. The weight of the line comes from the veil's alpha, not
  from its width, and a component does not write a width of its own.
- **Focus**: one `1px` solid line in `--primary`, with no glow, that takes the radius
  of the element it marks. A button or a field puts it at offset 0; a link or a text row
  clears itself by 1px. A control filled with the primary color steps the line 2px out,
  so the line lands on the surface behind it. Only `:focus-visible` shows it. An invalid
  field or a destructive action draws the line in `--destructive`. `globals.css` owns
  this rule; a component does not draw a focus ring of its own.
- **Buttons**: `default` for the single primary action in a region, `secondary` for a
  persistent peer action, `outline` for a bordered quiet action, and `ghost` for toolbar
  or inline icon actions.
- **Status**: default to a `text-*` icon/label or a soft tint (`bg-destructive/10
text-destructive`); reserve solid `bg-destructive text-destructive-foreground` for
  explicit destructive actions.
- **Segmented control**: a selected segment is a raised surface: `bg-card` with
  `shadow-sm`, on a `bg-muted` tray. It is the one control that takes `shadow-sm` instead
  of `shadow-xs`, because the tray sits only one step below it.
- **Hover and floating selection**:

```tsx
// A menu item, a tab, an option in a popover, a hover row on an unknown surface.
"hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground";

// The same control inside a base that already sets a dark background (`dark:bg-input/30`).
"dark:hover:bg-accent dark:aria-expanded:bg-accent";
```

Because `--accent` is emitted as a 6% foreground veil (`oklch(0 0 0 / 0.06)` in light,
`oklch(1 0 0 / 0.06)` in dark) paired with full-contrast `--accent-foreground`, standard
shadcn components work on pages, cards, and popovers without a custom utility.

## Decisions already made

Do not re-decide these in a component.

1. **The surface ladder.** Page, then card, then popover, each at or above the one below.
   In dark, `background` takes step 10, `card` takes step 12, `muted` and `secondary` take
   step 14, and `popover` takes step 16. A control never shares a step with the surface
   it sits on.
2. **The border is a veil.** One `--border` token, a fraction of white or black, works on
   every surface. A border computed from the page color breaks the moment it is drawn on
   a popover.
3. **The shadow follows the mode.** Light and dark do not share a geometry; dark needs the
   short first offset. Do not fix a dark shadow by raising its alpha.
4. **The accent lifts with the mode.** A dark theme's primary accent is lighter in absolute
   terms. A button that keeps the light value looks dead on a dark page.
5. **Unknown or floating states use the `--accent` wash; persistent opaque surfaces on a
   known background take `bg-muted` or `bg-secondary`.** Hover hints, popover/menu focus,
   and chrome tab strips use `bg-accent`. A selected list row on the page or a card, a
   filled secondary button, and a static chip take `bg-muted` or `bg-secondary`.
6. **Text on a fill uses that fill's `*-foreground`.** Page prose uses `text-foreground`;
   quiet prose uses `text-muted-foreground`; status icons and labels on the page use
   `text-warning` / `text-info` / `text-success` / `text-destructive`. Never put
   `primary-foreground` or status `*-foreground` on the page without its matching fill.
7. **A menu is glass.** A dropdown, a select, and a combobox cover content the reader did
   not open, and a solid fill hides the relation between the trigger and the page. The
   `popover` role at an alpha below 1 keeps one ladder; the blur turns the page below
   into texture, so a row never competes with the text under it. A popover, a dialog, and
   a card hold content the reader reads for longer, so they stay opaque. The shadcn CLI
   writes this treatment into a component that it adds, from `menuColor` in
   `components.json`. `packages/ui/tests/menu-surface.test.ts` holds the checked-in
   surfaces to it.

## Rejected patterns

Name these in review. Each one shipped once and cost a round of work.

- **The opaque ramp hover on a floating surface.** `hover:bg-muted` inside a dark popover,
  where `muted` sits at step 14 below `popover` at step 16 — the item sinks darker by two
  steps instead of lifting. Use `hover:bg-accent`.
- **The status or primary `*-foreground` as page text.** `text-primary-foreground`,
  `text-warning-foreground`, or `text-success-foreground` on the page. Those colors are
  contrast ink meant only for text on their matching filled surface.
- **The dead class.** `bg-selected` was used in a slider for a token that never existed.
  If a utility looks like it should exist, check `@theme inline`; do not assume.
- **The invented shadow.** A literal `box-shadow` that no palette can answer.
- **The second authority.** A hardcoded palette name, a color written twice, or a hand
  edit to `theme.generated.css`. Each creates two answers to one question.
- **The specificity fight.** `dark:bg-input/30` beats `hover:bg-accent`, because `dark:`
  compiles to `:is(.dark *)` and carries its specificity. Write `dark:hover:bg-accent`.

## Adding to the system

- **A component**: compose `components/*` and the roles above. A new component needs no
  registration, and no custom hover utility is needed because `--accent` carries the wash.
- **A palette**: follow `docs/development/adding-a-palette.md`. One spec file, one registry
  line, one label, one regenerated stylesheet. A user-authored `Custom` palette uses the
  same recipe at runtime from three inputs (`background`, `accent`, `contrast`), where
  background lightness selects light or dark mode.
- **A role**: change `recipe.ts`, run `vp run theme`, and expect every palette to move.
  A role is a decision about the interface, so it earns an ADR when it changes what depth
  means. See `docs/adr/0052-generated-theme-pipeline.md`.
- **A utility**: only when no token expresses the idea.

## Where a correction belongs

Each fix lands in the narrowest place that can hold it.

| The correction is                                            | It goes                        |
| ------------------------------------------------------------ | ------------------------------ |
| A judgement about hierarchy, tone, or which pattern to avoid | this file, as prose            |
| A decision about a step, a surface, or a depth               | `recipe.ts`                    |
| A refusal to repeat a mechanical failure                     | a test in `packages/ui/tests/` |

The checks that already hold the line:

- `packages/ui/tests/theme-contract.test.ts` — every token is mapped in `@theme inline`,
  and every palette has a block.
- `packages/ui/tests/theme-audit.test.ts` — every palette keeps ramp order, stays in sRGB,
  holds the surface ladder, verifies `--accent` lifts on every surface, clears the APCA
  floors, and stacks its shadows.
- `packages/ui/tests/theme-registry.test.ts` — the class prefix, the shipping palette, and
  the first-paint script agree with the constants.
- `vp run theme:check` — the generated stylesheet matches the registry.
- `vp check` and `vp test` — types, lint, and the suite.

Not checked: component spacing and literal colors inside `className`. A person looks for
those in review.

## Accessibility and language

- The APCA audit in `packages/ui/tests/theme-audit.test.ts` enforces minimum contrast
  floors across every palette and mode: body prose `>= 60`, filled controls, `--accent`
  hover ink, and semantic text/icons (`destructive`, `warning`, `info`, `success`)
  `>= 38`, and quiet metadata (`muted-foreground`) `>= 20`.
- Never rely on color alone. A status carries a word or a shape.
- One `h1` per screen, ordered headings, landmarks, native controls, visible focus, and a
  text alternative for an image.
- Every user-visible string comes from `t()` with a typed key. A missing translation is a
  type error, so a new string cannot ship untranslated by accident.
- Prove a visual change in a real browser, in both light and dark modes, and check
  `custom` too when changing tokens or surfaces.
