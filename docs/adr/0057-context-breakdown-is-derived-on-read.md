# The Context Breakdown is derived on read

A reader asks what fills the context window. The gauge shows one number. The number does not
say which part of the prompt holds the tokens. A stored breakdown would be a second truth
beside the Session Event Log: it would grow with each turn, and a session saved before it
would show nothing. The provider reports the input total and never a count for each part.

## Decision

- **The breakdown is derived on read.** Nothing writes it. The server reads the newest
  assistant Step Request, projects the active history, and computes the parts. It answers
  `null` when the bodies of that request are gone, because an older request describes a
  prompt that no longer fills the window. The turn table and the session event table do not
  change (ADR-0048). An old, a compacted, and a forked session work at once.
- **The estimates are only weights.** A char-weighted estimate prices each part, with a
  separate weight for CJK text and for an image. The sum of the parts does not have to equal
  the provider total.
- **The total reconciles by proportion.** The authoritative total is Context Occupancy
  (ADR-0056). The server reduces the weights to it with the largest-remainder method at two
  levels: the categories to the total, and the items of a category to that category. Every
  integer sum is exact, and the shares add to one. A present category keeps at least one
  token when the total allows one per present category, because a share below one percent
  must not read as an absent part. A total smaller than the category count takes the plain
  largest-remainder result, so a category can then show zero.
- **Each part has one owner.** A `load-skill` call and its result belong to Skills and not to
  Messages. A failed `load-skill` stays in Messages. A deferred tool belongs to the Tool
  Catalog section of the System Prompt and not to Tools. This rule keeps the five categories
  disjoint.

## Considered Options

- **Store a snapshot on each turn.** It records the estimate of one moment, and it makes a
  timeline possible. It doubles the record, needs a migration, and shows nothing for the
  sessions saved before it. A better estimate would not reach the old rows.
- **Use a BPE tokenizer in the server.** It is more accurate for each part. It adds a large
  dependency and a model-specific vocabulary, and the parts still do not sum to the provider
  total.
- **Let each part state its own percentage of the provider total.** It is one pass and no
  reduction. The sum would be below or above 100 percent, and the two levels of one screen
  would disagree.
- **Show a part only when it is above one percent.** The list is shorter. A small but real
  part, such as a loaded skill, would disappear, and the reader would not know it exists.

## Consequences

- The endpoint returns structured facts only: a category key, an item kind, an optional name
  and count, integer tokens, and a share. The interface localizes the labels.
- A later build can improve the estimate from the same record, with no migration.
- The detail is as accurate as the bodies the record still holds. A legacy step whose request
  bodies are gone answers `null`, and the Popover keeps its plain bar.
- The compute runs when the Popover opens and after a turn settles. It reads one request and
  the projected history; it does not scan the whole branch.
