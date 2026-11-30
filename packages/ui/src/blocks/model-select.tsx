import { MODEL_EFFORT_LABELS, ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import { CheckIcon, ChevronLeftIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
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
  ComboboxList,
  ComboboxTrigger,
} from "../components/combobox";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "../components/segmented-control";
import { sameModel } from "../lib/models";
import type { ModelOption } from "../lib/models";
import { cn } from "../lib/utils";
import { ComposerButton } from "./composer";
import { ModelLogo } from "./model-logo";
import { providerKeyFor } from "./provider-logo";

/**
 * Where the picker sets the effort.
 *
 * `inline` keeps the effort in the same popup as the models: open, pick, done.
 * `paged` moves the effort to a second page of that popup, so the reader sees
 * the models first and the effort after a model that reasons.
 *
 * Both are here while the two placements are compared. One of them goes.
 */
export type ModelSelectLayout = "inline" | "paged";

export type ModelSelectProps = {
  models: ModelOption[];
  model: ModelRef | undefined;
  modelEffort: ModelEffort | undefined;
  onModelChange: (model: ModelRef) => void;
  onModelEffortChange: (effort: ModelEffort) => void;
  /** Where the effort goes. Defaults to `inline`. */
  layout?: ModelSelectLayout;
};

/** One provider and the models it serves, in settings order. */
type ProviderGroup = {
  providerName: string;
  items: ModelOption[];
};

/** The page of the popup that is shown. */
type Page = "models" | "effort";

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
 * button and a long list stays filterable by typing.
 *
 * A pick commits at once and closes the popup. There is no Apply button: the
 * trigger already shows the result.
 */
export function ModelSelect({
  models,
  model,
  modelEffort = ModelEffort.Default,
  onModelChange,
  onModelEffortChange,
  layout = "inline",
}: ModelSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page>("models");
  const [query, setQuery] = useState("");

  // Set when a pick turns the page instead of closing the popup. The pick
  // itself asks Base UI to close, so the next close request is ignored.
  const keepOpen = useRef(false);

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

  const handleOpenChange = (next: boolean) => {
    if (!next && keepOpen.current) {
      keepOpen.current = false;
      setPage("effort");
      return;
    }
    if (next) {
      // A pick that never reached its close must not hold the next one back.
      keepOpen.current = false;
      setPage("models");
      setQuery("");
    }
    setOpen(next);
  };

  const pickModel = (option: ModelOption) => {
    onModelChange(option.ref);
    if (layout === "paged" && option.reasoning) {
      keepOpen.current = true;
      return;
    }
    setOpen(false);
  };

  const pickEffort = (next: ModelEffort) => {
    if (next !== modelEffort) {
      onModelEffortChange(next);
    }
    setOpen(false);
  };

  return (
    <Combobox<ModelOption, false, ModelOption>
      autoHighlight
      filter={matchesQuery}
      isItemEqualToValue={(left, right) => sameModel(left.ref, right.ref)}
      itemToStringLabel={(option) => option.name}
      items={groups}
      onInputValueChange={setQuery}
      onOpenChange={handleOpenChange}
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

      <ComboboxContent
        align="start"
        className={cn("w-80", page === "effort" && "p-1")}
      >
        {page === "models" ? (
          <>
            <ComboboxInput
              placeholder={t("modelSelect.search")}
              showTrigger={false}
            />
            <ComboboxEmpty>
              {query.trim().length > 0
                ? t("settings.provider.noMatches")
                : t("settings.provider.noModels")}
            </ComboboxEmpty>
            <ComboboxList className="pb-2">
              {(group: ProviderGroup) => (
                <ComboboxGroup items={group.items} key={group.providerName}>
                  <ComboboxLabel>{group.providerName}</ComboboxLabel>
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
            </ComboboxList>
            {layout === "inline" && showsEffort ? (
              <EffortRow effort={modelEffort} onPick={pickEffort} />
            ) : null}
          </>
        ) : (
          <EffortPage
            effort={modelEffort}
            model={picked}
            onBack={() => setPage("models")}
            onPick={pickEffort}
          />
        )}
      </ComboboxContent>
    </Combobox>
  );
}

/**
 * The effort row of the `inline` layout: every value at once, one click away,
 * under the list it belongs to.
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
    <div className="flex flex-col gap-1.5 border-t p-2">
      <span className="text-muted-foreground text-xs">
        {t("modelEffort.effort")}
      </span>
      <SegmentedControl size="sm">
        {MODEL_EFFORT_LABELS.map((value) => (
          <SegmentedControlItem
            aria-pressed={value === effort}
            className="px-1.5 text-xs sm:text-xs"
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

/**
 * The second page of the `paged` layout: the model it belongs to stays on the
 * screen, so the reader never loses the subject of the choice.
 */
function EffortPage({
  effort,
  model,
  onBack,
  onPick,
}: {
  effort: ModelEffort;
  model: ModelOption | undefined;
  onBack: () => void;
  onPick: (effort: ModelEffort) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1 p-1">
        <Button
          aria-label={t("modelSelect.back")}
          onClick={onBack}
          size="icon-sm"
          variant="ghost"
        >
          <ChevronLeftIcon />
        </Button>
        {model ? (
          <>
            <ModelLogo
              model={model.name}
              providerIcon={providerKeyFor(model.providerName)}
            />
            <span className="truncate text-sm">{model.name}</span>
          </>
        ) : null}
      </div>
      <span className="px-2.5 pt-1 pb-1.5 text-muted-foreground text-xs">
        {t("modelEffort.effort")}
      </span>
      <div className="flex flex-col gap-0.5">
        {MODEL_EFFORT_LABELS.map((value) => {
          const current = value === effort;
          return (
            <Button
              aria-pressed={current}
              className={cn("w-full justify-between", current && "bg-muted")}
              key={value}
              onClick={() => onPick(value)}
              variant="ghost"
            >
              <span className="truncate">
                {t(`modelEffort.values.${value}`)}
              </span>
              {current ? (
                <CheckIcon className="size-4 text-muted-foreground" />
              ) : null}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
