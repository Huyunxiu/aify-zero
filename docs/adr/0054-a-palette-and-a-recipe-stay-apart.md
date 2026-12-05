# A palette and a recipe stay apart

The theme has two questions in it: which colours exist, and what the interface does with
them. The first version answered both in one function, so "give this product a different
palette" and "give this palette a different depth" were the same edit.

They are now two modules. A **palette** is a set of ramps: the neutral one, the accent
one, and one per nameable colour. A **recipe** maps a ramp step onto a token — step 10 is
the page, step 14 the hover surface, step 18 the border, step 0 the raised popover in a
light mode and step 14 in a dark one. The recipe also owns the shadow ladder and the veil
that a border is drawn as.

The split is what makes a second palette cheap. A palette that arrives with its own steps
— Solarized's base03 through base3, an editor theme's palette — goes through
`rampThrough()` and keeps its own colours. A palette that arrives as three colours goes
through the generator and is built from them. Both hand the recipe the same shape, so both
inherit the same depth: a theme is a palette and a recipe, and "Linear's feel" belongs to
the recipe, not to the colours.

## Considered Options

- **Generate every palette from three colours**: one producer and no import path. It would
  produce a Solarized-shaped ramp rather than Solarized, which defeats the reason someone
  asks for Solarized by name.
- **Let each palette bring its own mapping**: the most control per theme. Two themes then
  drift apart in ways nobody wrote down, and a fix to the border weight has to be made
  once per palette.
- **Split the two and share the recipe** (the chosen shape): one depth language, many
  palettes. It costs an indirection — a reader who wants to know why a border is that
  colour has to follow the step number into the recipe.

## Consequences

A new palette is a file under `src/theme/themes/` and no recipe change. A change to the
depth of the interface touches the recipe and every palette at once, which is the intent
but also the risk: the diff review has to be against the generated stylesheet, not against
one theme file. The audit test holds the floor: whatever palette is added, its text still
has to clear the contrast the recipe promises.
