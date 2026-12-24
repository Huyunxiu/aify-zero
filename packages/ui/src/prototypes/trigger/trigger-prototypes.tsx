import "./prototype-picker.css";
import "./trigger-motion.css";
import { toast } from "@workspace/ui/components/toast";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { CalendarTrigger } from "./trigger-calendar";
import { CompactTrigger } from "./trigger-compact";
import { useTriggerCopy } from "./trigger-copy";
import { TriggerPicker } from "./trigger-picker";
import { SentenceTrigger } from "./trigger-sentence";
import { TriggerShell } from "./trigger-shell";
import {
  createTriggerDraft,
  hasTriggerProblem,
  triggerProblems,
} from "./trigger-state";
import type { TriggerDraft } from "./trigger-state";

const VARIANTS = [
  { Component: CompactTrigger, name: "Compact" },
  { Component: SentenceTrigger, name: "Sentence" },
  { Component: CalendarTrigger, name: "Calendar" },
] as const;

const readInitial = (): number => {
  const requested = Number.parseInt(
    new URLSearchParams(window.location.search).get("v") ?? "",
    10
  );

  return Number.isInteger(requested) &&
    requested >= 1 &&
    requested <= VARIANTS.length
    ? requested - 1
    : 0;
};

export function TriggerPrototype() {
  const copy = useTriggerCopy();
  const { i18n } = useTranslation();
  const [now] = React.useState(() => Date.now());
  const [draft, setDraft] = React.useState<TriggerDraft>(() =>
    createTriggerDraft(now)
  );
  const [active, setActive] = React.useState(readInitial);
  const [nonce, setNonce] = React.useState(0);

  const choose = React.useCallback((index: number) => {
    setActive(index);

    const url = new URL(window.location.href);
    url.searchParams.set("v", String(index + 1));
    window.history.replaceState(null, "", url);
  }, []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const { target } = event;

      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const number = Number.parseInt(event.key, 10);

      if (
        Number.isInteger(number) &&
        number >= 1 &&
        number <= VARIANTS.length
      ) {
        choose(number - 1);

        return;
      }

      if (event.key === "ArrowRight") {
        choose((active + 1) % VARIANTS.length);

        return;
      }

      if (event.key === "ArrowLeft") {
        choose((active - 1 + VARIANTS.length) % VARIANTS.length);

        return;
      }

      if (event.key === "r" || event.key === "R") {
        setNonce((value) => value + 1);
      }
    };

    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [active, choose]);

  const variant = VARIANTS[active] ?? VARIANTS[0];
  const Variant = variant.Component;

  const save = (): void => {
    if (hasTriggerProblem(triggerProblems(draft))) {
      toast({ description: copy.fixTrigger, type: "error" });

      return;
    }

    toast({ description: copy.saved, type: "success" });
  };

  return (
    <>
      <TriggerShell onSave={save}>
        <Variant
          draft={draft}
          key={`${active}-${nonce}`}
          language={i18n.language}
          now={now}
          onChange={(patch) => {
            setDraft((previous) => ({ ...previous, ...patch }));
          }}
        />
      </TriggerShell>
      <TriggerPicker
        active={active}
        names={VARIANTS.map((item) => item.name)}
        onReplay={() => {
          setNonce((value) => value + 1);
        }}
        onSelect={choose}
      />
    </>
  );
}
