# Automation hourly rule fires at one minute of each hour

ADR 0088 gives each Automation one of four rules: daily, weekly, monthly, or interval.
An Operator also needs a rule that fires at one minute of each hour. That rule is not an
interval: an interval counts from its due time and does not follow the wall clock.

## The rule

The stored rule adds `hourly`: `{ type: "hourly", minute, timeZone }`. `minute` is an
integer from 0 to 59. The rule fires at that minute of each local hour. It freezes the
user's Time Zone at write time, like the other calendar rules.

The next occurrence uses the same wall-clock convention as the daily rule. A minute in a
spring-forward gap moves to the same minute after the gap. A minute in a repeated hour
takes the first of the two hours. The rule is not an interval and has no phase.

The trigger editor adds an Hourly segment with one field: the minute of the hour. The
existing "every N hours" interval stays available.

## Considered Options

- **Use an interval rule anchored at minute X.** An interval has no Time Zone and counts
  from a due time. It then needs a phase field for the minute, and it does not follow the
  wall clock across a daylight-saving change.
- **Let the Hours segment take both hours and minutes.** One control would own two
  cadences. The interval rule already covers "every N hours".

## Consequences

- The rule list keeps five types. The agent tools and the server store accept the new
  type from the shared schema.
- The trigger editor and the list describe an hourly rule in the user's language.
