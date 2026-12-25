import * as React from "react"
import type { DatePickerValue } from "@ui-sdk/react/date-picker"

import { DatePicker } from "./date-picker"
import { TimeInput } from "./time-input"

/** Text that names the two parts of one date and time field. */
export type DateTimeInputLabels = {
  readonly chooseDate: string
  readonly date: string
  readonly nextMonth: string
  readonly previousMonth: string
  readonly time: string
}

type DateTimeParts = {
  readonly date: string
  readonly time: string
}

const splitDateTime = (value: string): DateTimeParts => {
  if (value === "") {
    return { date: "", time: "" }
  }

  const [date = "", time = ""] = value.split("T")

  return { date, time }
}

const joinDateTime = (date: string, time: string): string =>
  date !== "" && time !== "" ? `${date}T${time}` : ""

/**
 * A date chosen from a calendar and a time typed in segments.
 *
 * The date is an ISO day and the time is a 24-hour `HH:mm` value. The field
 * keeps either part while the other is being changed, and reports an empty
 * value until both parts are complete.
 */
export function DateTimeInput({
  invalid = false,
  labels,
  onChange,
  value,
}: {
  readonly invalid?: boolean
  readonly labels: DateTimeInputLabels
  readonly onChange: (value: string) => void
  readonly value: string
}) {
  const [date, setDate] = React.useState(() => splitDateTime(value).date)
  const [time, setTime] = React.useState(() => splitDateTime(value).time)
  const emitted = React.useRef(value)

  React.useEffect(() => {
    if (emitted.current === value) {
      return
    }

    emitted.current = value;
    const next = splitDateTime(value);
    setDate(next.date);
    setTime(next.time);
  }, [value]);

  const emit = (nextDate: string, nextTime: string): void => {
    const next = joinDateTime(nextDate, nextTime);
    emitted.current = next;
    onChange(next);
  }

  const changeDate = (nextDate: DatePickerValue): void => {
    const datePart =
      nextDate === null ? "" : Array.isArray(nextDate) ? nextDate[0] : nextDate;
    const timePart = time === "" ? "00:00" : time;

    setDate(datePart);
    if (datePart !== "") {
      setTime(timePart);
    }
    emit(datePart, datePart === "" ? "" : timePart);
  }

  const changeTime = (nextTime: string | null): void => {
    const timePart = nextTime ?? "";

    setTime(timePart);
    emit(date, timePart);
  }

  return (
    <div className="flex items-center gap-2">
      <DatePicker
        inputLabel={labels.date}
        invalid={invalid}
        nextLabel={labels.nextMonth}
        onValueChange={changeDate}
        previousLabel={labels.previousMonth}
        triggerLabel={labels.chooseDate}
        value={date === "" ? null : date}
      />
      <TimeInput
        aria-invalid={invalid}
        aria-label={labels.time}
        className="shrink-0"
        disabled={date === ""}
        onValueChange={changeTime}
        value={time}
      />
    </div>
  )
}
