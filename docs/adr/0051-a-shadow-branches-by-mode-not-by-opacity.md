# A shadow branches by mode, not by opacity

Every shadow used one colour: `rgb(0 0 0 / 0.06)`, declared once in `@theme inline`. On a
light page a six percent black reads as a soft edge. On a dark page it reads as nothing,
because there is no light to remove. The dark interface had no drop shadow at all, and no
way to get one: `@theme inline` writes the value into each utility at build time, so
`.dark` had no declaration left to override.

The shadows now name a variable and the variable is filled per mode.
`globals.css` keeps `--shadow-2xs` through `--shadow-2xl` as `var(--elevation-*)`, and the
generated file gives `--elevation-*` a different value under `:root` and `.dark`. The
seven names and the way they stack — each one adds a layer to the one before it — are
unchanged, so the fifty-nine places that ask for `shadow-md` or `shadow-lg` did not move.

The two geometries differ on purpose. A light page takes a far, very faint shadow, because
a tight dark one on a bright surface reads as dirt. A dark page takes a short offset at
high opacity, because a faint shadow over a dark surface is invisible. A build of
`apps/web` was used to confirm that `.shadow-md` compiles to `var(--elevation-md)` and that
the variable holds one value in `:root` and another in `.dark`.

## Considered Options

- **Keep one shadow colour and let the mode pick its opacity**: one number to reason about.
  Opacity alone cannot fix a geometry that was drawn for the other polarity: what is
  missing on a dark page is the short, hard edge, not more of the long, soft one.
- **Give dark mode its own utility names**: honest, and it forces every call site to know
  which mode it is in. That is the job of a CSS variable, not of fifty-nine components.
- **Point the published names at per-mode values** (the chosen shape): call sites keep
  saying `shadow-md`. It moves the shadow declarations out of `@theme inline`, which is the
  one structural change: the file no longer carries the value, only the name.

## Consequences

A shadow is now a variable, so it costs one indirection at paint time. The generated file
owns the values: changing a shadow means changing the recipe, and `--elevation-*` must be
declared for both modes or the contract test fails. Opacity still rises with the contrast
setting, so a reader who asks for more separation gets it on both surfaces.
