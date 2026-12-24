import { Button } from "@workspace/ui/components/button";
import * as React from "react";

import { PrototypeFrame } from "../automations/prototype-frame";
import { useTriggerCopy } from "./trigger-copy";

export function TriggerShell({
  children,
  onSave,
}: {
  readonly children: React.ReactNode;
  readonly onSave: () => void;
}) {
  const copy = useTriggerCopy();

  return (
    <PrototypeFrame>
      <div className="h-full overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-8 px-6 py-10">
          <header className="flex flex-col gap-2">
            <h1 className="font-semibold text-3xl">{copy.automationName}</h1>
            <p className="text-muted-foreground text-xs">
              {copy.automationMeta}
            </p>
          </header>

          <section className="flex flex-col gap-2">
            <h2 className="font-medium text-muted-foreground text-xs">
              {copy.instructions}
            </h2>
            <div className="rounded-xl border border-border bg-card p-4 text-muted-foreground text-sm leading-relaxed">
              {copy.prompt}
            </div>
          </section>

          {children}

          <footer className="flex items-center justify-end gap-2 pb-16">
            <Button size="sm" type="button" variant="ghost">
              {copy.cancel}
            </Button>
            <Button onClick={onSave} size="sm" type="button">
              {copy.save}
            </Button>
          </footer>
        </div>
      </div>
    </PrototypeFrame>
  );
}
