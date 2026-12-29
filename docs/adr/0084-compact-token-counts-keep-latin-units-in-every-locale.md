# Keep compact token counts in Latin units in every locale

The Context Window and Performance Popovers write token counts as `1.2K`, `12.5K`, and
`1.2M`. A Chinese locale could write the same counts as `1.2万` and `1.2亿`. Then one
interface shows two scales, and a reader must convert between them when a count crosses
10,000.

## One formatter in every locale

`formatCompactTokenCount` (`packages/ui/src/blocks/metrics/metrics-breakdown.tsx`) formats with
`en-US` and compact notation for every locale. Exact counts and percentages still use the
active locale. The Context Window Popover, the Performance Popover, and the Turn Usage
Popover read this one function, so a token count reads the same on every surface.

## Considered Options

- **Keep the locale's large-number unit (万, 亿)**: reads naturally in Chinese, but gives
  one number two spellings in one interface, and makes a reader convert across 10,000.
- **Format each surface in its own locale**: lets each Popover choose, but gives one
  question two authorities, and lets the surfaces drift apart.

## Consequences

- The Turn Usage Popover in Chinese now reads `70K` instead of `7万`.
- A future need for localized units adds one parameter to this function, not a second
  formatter.
