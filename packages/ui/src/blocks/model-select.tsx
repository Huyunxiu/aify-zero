import { MODEL_EFFORT_LABELS, ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../components/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxTrigger,
} from "../components/combobox";
import { ComboboxScrollArea } from "../components/combobox-scroll-area";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "../components/segmented-control";
import { sameModel } from "../lib/models";
import type { ModelOption } from "../lib/models";
import { ComposerButton } from "./composer";
import { TypeCaseIllustration } from "./hairline/type-case-illustration";
import { ModelLogo } from "./model-logo";
import { providerKeyFor } from "./provider-logo";

export type ModelSelectProps = {
  models: ModelOption[];
  model: ModelRef | undefined;
  modelEffort: ModelEffort | undefined;
  /**
   * Opens the provider settings screen from the empty popup.
   *
   * Only a surface that can reach settings passes it. Without it, the popup
   * says that no model exists and offers no action.
   */
  onAddProvider?: (() => void) | undefined;
  onModelChange: (model: ModelRef) => void;
  onModelEffortChange: (effort: ModelEffort) => void;
};

/** One provider and the models it serves, in settings order. */
type ProviderGroup = {
  providerName: string;
  items: ModelOption[];
};

/**
 * Keeps a row when its name, its provider, or its model id holds the query.
 *
 * The id is searched too because a relay often keeps the maker's id while the
 * display name is its own.
 */
function matchesQuery(option: ModelOption, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return (
    option.name.toLowerCase().includes(needle) ||
    option.providerName.toLowerCase().includes(needle) ||
    option.ref.modelId.toLowerCase().includes(needle)
  );
}

/**
 * The model picker of the composer.
 *
 * It reads as one control with two values: the model, and the effort that model
 * takes. The search sits inside the popup, so the trigger stays a small toolbar
 * button and a long list stays filterable by typing. The effort is the last row
 * of that popup, so both values are one click from the open.
 *
 * A pick commits at once and closes the popup. There is no Apply button: the
 * trigger already shows the result.
 */
export function ModelSelect({
  models,
  model,
  modelEffort = ModelEffort.Default,
  onAddProvider,
  onModelChange,
  onModelEffortChange,
}: ModelSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  // A provider's models sit together: one group per provider, in list order.
  const groups = useMemo<ProviderGroup[]>(() => {
    const byProvider = new Map<string, ModelOption[]>();
    for (const option of models) {
      const group = byProvider.get(option.providerName);
      if (group) {
        group.push(option);
      } else {
        byProvider.set(option.providerName, [option]);
      }
    }
    return [...byProvider].map(([providerName, items]) => ({
      providerName,
      items,
    }));
  }, [models]);

  const picked = useMemo(
    () => models.find((option) => sameModel(option.ref, model)),
    [models, model]
  );

  // A model without reasoning has no effort to pick, so the row is not drawn.
  const showsEffort = picked?.reasoning ?? false;

  const pickModel = (option: ModelOption) => {
    onModelChange(option.ref);
    setOpen(false);
  };

  const pickEffort = (next: ModelEffort) => {
    if (next !== modelEffort) {
      onModelEffortChange(next);
    }
    setOpen(false);
  };

  /**
   * Closes the popup, then leaves for the provider settings screen.
   *
   * The order matters: the popup holds the focus, and a popup left open would
   * keep it while the page changes under it.
   */
  const addProvider = () => {
    setOpen(false);
    onAddProvider?.();
  };

  return (
    <Combobox<ModelOption, false, ModelOption>
      autoHighlight
      filter={matchesQuery}
      isItemEqualToValue={(left, right) => sameModel(left.ref, right.ref)}
      itemToStringLabel={(option) => option.name}
      items={groups}
      onInputValueChange={setQuery}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setQuery("");
        }
      }}
      onValueChange={(option) => {
        if (option) {
          pickModel(option);
        }
      }}
      open={open}
      value={picked ?? null}
    >
      <ComboboxTrigger
        render={<ComposerButton className="max-w-56" size="sm" />}
        showChevron={false}
      >
        {picked ? (
          <>
            <ModelLogo
              model={picked.name}
              providerIcon={providerKeyFor(picked.providerName)}
            />
            <span className="truncate">{picked.name}</span>
            {showsEffort ? (
              <span className="text-muted-foreground">
                {t(`modelEffort.values.${modelEffort}`)}
              </span>
            ) : null}
          </>
        ) : (
          <span>{t("settings.provider.selectModel")}</span>
        )}
      </ComboboxTrigger>

      <ComboboxContent align="start" className="flex w-88 flex-col">
        <ComboboxInput
          className="focus-within:border-input/30! focus-within:ring-0!"
          placeholder={t("modelSelect.search")}
          showTrigger={false}
        />
        <ComboboxEmpty className="flex-col items-center gap-2">
          <ModelSelectEmpty
            models={models}
            onAddProvider={onAddProvider ? addProvider : undefined}
            query={query}
          />
        </ComboboxEmpty>
        <ComboboxScrollArea maxHeight="max-h-80" stickyHeader>
          {(group: ProviderGroup) => (
            <ComboboxGroup items={group.items} key={group.providerName}>
              <ComboboxLabel className="sticky top-0 z-1 bg-popover">
                {group.providerName}
              </ComboboxLabel>
              <ComboboxCollection>
                {(option: ModelOption) => (
                  <ComboboxItem
                    key={`${option.ref.providerId}/${option.ref.modelId}`}
                    value={option}
                  >
                    <ModelLogo
                      model={option.name}
                      providerIcon={providerKeyFor(option.providerName)}
                    />
                    <span className="truncate">{option.name}</span>
                  </ComboboxItem>
                )}
              </ComboboxCollection>
            </ComboboxGroup>
          )}
        </ComboboxScrollArea>
        {showsEffort ? (
          <EffortRow effort={modelEffort} onPick={pickEffort} />
        ) : null}
      </ComboboxContent>
    </Combobox>
  );
}

/**
 * What the popup says when it holds nothing.
 *
 * With no models at all, the type-case figure says it with the drawing. A
 * surface that can reach settings offers the action that fixes the cause, and
 * the line gives way to that button. With models that the query filtered out,
 * one line says it and no action is offered.
 */
export function ModelSelectEmpty({
  models,
  onAddProvider,
  query,
}: {
  models: readonly ModelOption[];
  onAddProvider?: (() => void) | undefined;
  query: string;
}) {
  const { t } = useTranslation();
  const filter = query.trim();
  const holdsNothing = models.length === 0 && filter.length === 0;

  return (
    <>
      {holdsNothing ? <TypeCaseIllustration /> : null}
      {holdsNothing && onAddProvider ? (
        <Button onClick={onAddProvider} size="sm" type="button" variant="ghost">
          {t("settings.provider.addProvider")}
        </Button>
      ) : (
        <span>
          {filter.length > 0
            ? t("settings.provider.noMatches")
            : t("settings.provider.noModels")}
        </span>
      )}
    </>
  );
}

/**
 * The effort row: every value at once, one click away, under the list it
 * belongs to.
 *
 * A segmented control, not a slider: six fixed values with no in-between have
 * nothing to drag along.
 */
function EffortRow({
  effort,
  onPick,
}: {
  effort: ModelEffort;
  onPick: (effort: ModelEffort) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-t p-2">
      <span className="text-muted-foreground text-xs">
        {t("modelEffort.effort")}
      </span>
      <SegmentedControl
        className="w-full [&>[data-slot=segmented-control-indicator]]:shadow-none [&>button]:min-w-0 [&>button]:flex-1"
        size="sm"
      >
        {MODEL_EFFORT_LABELS.map((value) => (
          <SegmentedControlItem
            aria-pressed={value === effort}
            className="min-w-0 overflow-hidden px-1! text-ellipsis text-xs sm:text-xs"
            data-checked={value === effort ? "" : undefined}
            key={value}
            onClick={() => onPick(value)}
          >
            {t(`modelEffort.values.${value}`)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );
}
