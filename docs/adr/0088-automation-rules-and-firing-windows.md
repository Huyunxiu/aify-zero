# Automation rules and Firing Windows

> Extended by [ADR-0090](0090-automation-hourly-rule.md): the rule set also includes an hourly rule.

ADR 0031 gave each Automation a recurring rule with no end. The rule was `daily`, `weekly`, or
`interval`. An Operator also needs a monthly task, a task that starts later, and a task that
stops on a date. This ADR adds the monthly rule and an optional Firing Window.

## The rule

The stored rule is one of `daily`, `weekly`, `monthly`, or `interval`. A monthly rule names a
day from 1 to 31. If a month has no such day, the rule uses the last day of that month. The
minimum interval is 60 seconds.

A calendar rule freezes the user's Time Zone when the rule is written. An interval rule has no
Time Zone. The recurrence engine is in `@workspace/agent-client`, so the trigger preview in the
interface and the server store use one authority. The `agent` package re-exports the same
functions.

Cron expressions stay out. A cron string models the wall clock only, and an interval is an
absolute cadence. The rule also has to read back as a sentence in the notice and the tools.

## The window

An Automation has two optional top-level fields, `startsAt` and `endsAt`. Each bound is optional,
and both ends count: a firing at `startsAt` or `endsAt` is inside the window. No firing occurs
outside the window, including a catch-up firing.

A future `startsAt` is the first firing. A past `startsAt` anchors the grid of an interval rule.
For a calendar rule, the first occurrence at or after the start applies. When no next firing fits
in the window, the Automation pauses and stays in the list. The row is not deleted.

`Run now` is a manual operation. It ignores the Firing Window and does not move `dueAt`.

An edit to `endsAt` alone keeps `dueAt`. If the window has ended or `dueAt` is outside the
window, the Automation pauses. A calendar rule edited without a Time Zone takes the current user
setting, and the interface sends the frozen zone to keep it.

## Considered Options

- **Keep the window as two top-level fields (chosen).** The rule gives a cadence; the window
  gives the life of the Automation. Separate fields apply to every rule type and keep the window
  out of the rule parser.
- **Keep the window in the Recurrence Rule.** One object would hold both the cadence and the life
  of the Automation. The rule parser would then own window bounds for every rule type, and a
  simple interval rule would still carry them.
- **Keep the Automation enabled after its window ends.** The scan must then test the window at
  every tick, and the list shows a task that can never run.
- **Add cron expressions.** They are more expressive, but they cannot express an absolute
  interval and they show raw syntax to the Operator.

## Consequences

- Existing rows have no window and continue with the same behavior.
