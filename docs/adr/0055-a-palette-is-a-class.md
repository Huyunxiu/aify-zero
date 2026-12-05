# A palette is a class, and a script applies it before the first paint

The interface can switch palette without a rebuild. That was not free: it forced two
decisions about how a palette reaches the page.

The first: a palette is a **class on `html`**, not a sheet injected at runtime. The
generated stylesheet carries a block per palette — `:root` and `.dark` for the shipping
one, `.palette-<name>` and `.palette-<name>.dark` for the rest — so switching is one
`classList` call. Two consequences follow. The utilities never change, because they read
`var(--token)`. And both the light and the dark block are already present, so a mode
switch needs no recompute at all.

The second: the class has to be on `html` **before the first paint**. `ThemeProvider` runs
after React mounts, and one frame of the shipping palette is a visible flash. So
`apps/web/index.html` carries a small script that reads the two stored values and writes
the class. It cannot import the registry, so it spells the storage keys and the class
prefix out; a test reads the HTML and compares them with the constants, because that
duplication is the one thing that can drift.

## Considered Options

- **Inject a `CSSStyleSheet` at runtime** (`adoptedStyleSheets`): the same renderer, called
  in the browser. It is the right shape for a palette the build never shipped, and for the
  three inputs Linear exposes as sliders. Both shapes need the same pre-paint work — the
  class design writes a class from the head script, the injected design would write a
  `<style>` there from a cached sheet — so the flash does not separate them. What does: a
  compiled class costs nothing to switch modes, because both blocks are already there,
  while an injected sheet re-renders and rewrites seventy declarations on every mode
  switch, and a shipped block beside an injected sheet needs a precedence rule. Not needed
  while every palette is built.
- **Write inline custom properties** (`style.setProperty`): simple, but it shadows the
  compiled block for the rest of the session. Every mode switch then has to recompute and
  rewrite seventy properties, and the two layers stop being comparable.
- **One class per palette, compiled** (the chosen shape): no flash for the palettes we
  ship, one call to switch, and the cascade does the work. It costs a block per palette in
  the stylesheet — about four kilobytes before gzip — which is the number to watch as the
  registry grows.

## Consequences

Adding a palette is one entry in the registry. The settings screen offers it without an
edit, because the names are typed and the translation key is checked against the same
union. A stored name that has left the registry is cleared by its prefix, so it cannot
leave behind a class that points at no block. The runtime path stays unbuilt until a
palette arrives that the build cannot ship.
