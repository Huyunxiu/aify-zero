import * as React from "react";

import type { TriggerCopy } from "./trigger-copy";
import type { TriggerDraft, TriggerProblems } from "./trigger-state";

export type TriggerVariantProps = {
  draft: TriggerDraft;
  now: number;
  language: string;
  onChange: (patch: Partial<TriggerDraft>) => void;
};

/** The title row of the trigger section, with the frozen time zone. */
export function TriggerSection({
  children,
  copy,
}: {
  readonly children: React.ReactNode;
  readonly copy: TriggerCopy;
}) {
  const zone = React.useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    []
  );

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="font-medium text-muted-foreground text-xs">
          {copy.trigger}
        </h2>
        <span className="text-muted-foreground text-xs">
          {copy.timeZone(zone)}
        </span>
      </div>
      {children}
    </section>
  );
}

/** The error lines under a trigger draft. */
export function TriggerProblemsList({
  copy,
  problems,
}: {
  readonly copy: TriggerCopy;
  readonly problems: TriggerProblems;
}) {
  const messages = [
    problems.interval ? copy.errors.interval : null,
    problems.at ? copy.errors.at : null,
    problems.weekdays ? copy.errors.weekdays : null,
    problems.monthlyDay ? copy.errors.monthlyDay : null,
    problems.window ? copy.errors.window : null,
  ].filter((message): message is string => message !== null);

  if (messages.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1" role="alert">
      {messages.map((message) => (
        <p className="text-destructive text-xs" key={message}>
          {message}
        </p>
      ))}
    </div>
  );
}
