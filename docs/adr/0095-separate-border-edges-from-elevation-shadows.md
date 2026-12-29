# Separate border edges from elevation shadows

Previously, every elevation shadow token (`--aify-shadow-2xs` through `--aify-shadow-2xl`)
included a `0 0 0 1px` faux-border ring in its first `box-shadow` layer. When `globals.css`
later switched `border` utilities to `--aify-border-width` (`--hairline`, `0.5px` on 2x
displays), combining `border` with `shadow-*` produced a double edge (a `0.5px` border
inside a `1px` shadow ring). To avoid double edges, `DESIGN.md` and `surfaces.css` restricted
surfaces to using either `border` or `shadow-*`, which prevented interactive cards from
combining a resting hairline border with a stronger border and soft shadow on hover.

## Keep borders and shadows orthogonal

- **Edges belong to `border`.** Every surface that needs a visible boundary declares `border`
  with a semantic border role (`border-border`, `border-border-strong`, `border-input`, or
  `border-sidebar-border`). All standard edges therefore follow `--aify-border-width`
  (`--hairline`) and never rely on `ring-1` or shadow rims.
- **Interactive border emphasis uses `--aify-border-strong`.** Each **Theme** declares
  `--aify-border-strong`, bridged through `--border-strong` and `--color-border-strong`
  (`border-border-strong`). Light themes increase dark border alpha and dark themes increase
  light border alpha without component-level opacity overrides.
- **Elevation belongs to `--aify-shadow-*`.** All seven shadow tokens (`--aify-shadow-2xs`
  through `--aify-shadow-2xl`) define pure multi-layer drop shadows with zero `0 0 0 <width>`
  border rings. Interactive cards combine both: `border border-border bg-card
transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm`.

## Considered Options

- **Keep the `0 0 0 1px` ring inside `--aify-shadow-*` and forbid `border` + `shadow-*`.**
  Preserves existing shadow-only surfaces, but prevents bordered cards from adding a hover
  shadow, leaves HiDPI shadow rims twice as thick as `--hairline` borders, and collides with
  shadcn and `ui-sdk` primitives that ship with `border` by default.
- **Replace CSS `border` with `box-shadow: 0 0 0 1px` everywhere.** Unifies edges in one
  property, but loses `--hairline` (`0.5px`) sharpness, gets clipped by `overflow: hidden`
  parents, and fights Tailwind and shadcn border utilities across more than eighty files.

## Consequences

- `packages/ui/tests/theme-contract.test.ts` enforces `--aify-border-strong` across all
  shipped themes and rejects any `0 0 0 <width>` faux-border layer in `--aify-shadow-*`.
- Existing shadow-only surfaces (popovers, menus, dialogs, toasts, setting groups, approval
  cards, questionnaires, islands, and banners) declare explicit `border border-border`, while
  `ring-1` surface borders and `border-none shadow-xs` form workarounds are removed.
- External **Themes** and **Plugin Views** automatically receive `--aify-border-strong`
  through `REQUIRED_THEME_TOKENS` and `readHostThemeVariables()`.
