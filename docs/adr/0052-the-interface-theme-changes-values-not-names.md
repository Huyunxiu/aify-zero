# The interface theme changes values, not names

The stylesheet used to hold every colour as a hand-written declaration. Each token was a
`color-mix()` over `--background` and `--foreground`, so a token followed the page by
recomputing itself in the browser, and a second theme meant a second hand-written block.

Colours now come from one generator. `packages/ui/src/theme` turns a palette into tokens,
`scripts/generate-theme.ts` writes them into `theme.generated.css`, and the stylesheet
imports that file. The names are untouched: `--background`, `--border`, `--ring`, the
thirty `--neutral-*` steps, the seven `--shadow-*` names and the `--elevation-*` values
behind them are the same ones a shadcn component asks for.

The rule for a change is: values may move, names may be added, no name may be removed or
renamed. `packages/ui/tests/theme-contract.test.ts` holds the list.

## Considered Options

- **Keep the hand-written tokens and adjust them once**: the smallest change, and it has no
  generator to maintain. It cannot answer a second palette, which is the reason the
  question came up.
- **Rename the tokens to the generator's own vocabulary**: a shorter stylesheet and no
  translation layer. Every installed shadcn component reads the published names, so the
  next component a reader installs would render with no colour at all — the failure would
  surface as a blank panel, not as an error.
- **Generate values into the published names** (the chosen shape): one authority for the
  values, and the contract stays. It gives up the browser-side `color-mix()`: a token no
  longer follows `--background` on its own, so a theme is a whole block, not one number.

## Consequences

Adding a palette means running the generator, not editing the stylesheet. Changing a
colour by hand in `globals.css` now does nothing, because the generated file declares the
same names later. The contract test is what keeps both facts true: it fails when a name
disappears and when `globals.css` starts declaring a colour again.
