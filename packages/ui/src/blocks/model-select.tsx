import { MODEL_EFFORT_LABELS, ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import { SparklesIcon } from "@workspace/ui/icons";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SegmentedControl,
  SegmentedControlItem,
} from "../components/segmented-control";
import {
  Select,
  SelectContent,
  SelectEmpty,
  SelectGroup,
  SelectInput,
  SelectItem,
  SelectLabel,
  SelectTransparentTrigger,
} from "../components/select";
import { SelectScrollArea } from "../components/select-scroll-area";
import { sameModel } from "../lib/models";
import type { ModelOption } from "../lib/models";
import { ComposerButton } from "./composer";
import { ModelLogo } from "./model-logo";
import { presetIconFor, providerIconKey } from "./provider-logo";

export type ModelSelectProps = {
  models: ModelOption[];
  model: ModelRef | undefined;
  modelEffort: ModelEffort | undefined;
  /**
   * A row that answers "the Bot decides". It sits above the providers and
   * follows the same pick-and-close rule.
   */
  inheritLabel?: string;
  onInherit?: () => void;
  onModelChange: (model: ModelRef) => void;
  onModelEffortChange: (effort: ModelEffort) => void;
  /** Whether the popup draws the effort row. A caller with its own effort says no. */
  showEffort?: boolean;
  /** The id of the trigger, for a caller that addresses it. */
  triggerId?: string;
};

/** The value of the inherit row. It never matches a provider's model. */
const INHERIT_REF: ModelRef = {
  providerId: "__inherit__",
  modelId: "__inherit__",
};

const isInherit = (model: ModelRef | undefined): boolean =>
  model !== undefined &&
  model.providerId === INHERIT_REF.providerId &&
  model.modelId === INHERIT_REF.modelId;

function optionKey(ref: ModelRef): string {
  return `${ref.providerId}/${ref.modelId}`;
}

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

/** The provider icon that a model row falls back to. */
function optionProviderIcon(option: ModelOption): string {
  return providerIconKey({
    name: option.providerName,
    icon: presetIconFor(option.providerBaseURL),
    protocol: option.providerProtocol,
  });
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
  inheritLabel,
  onInherit,
  onModelChange,
  onModelEffortChange,
  showEffort = true,
  triggerId,
}: ModelSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const inheritOption = useMemo<ModelOption | undefined>(
    () =>
      inheritLabel === undefined
        ? undefined
        : {
            acceptsImage: false,
            name: inheritLabel,
            providerBaseURL: "",
            providerId: "",
            providerName: "",
            providerProtocol: "openai-chat",
            reasoning: false,
            ref: INHERIT_REF,
          },
    [inheritLabel]
  );

  // A provider's models sit together: one group per provider, in list order.
  // The inherit row leads them, with no provider heading.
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
    const providerGroups = [...byProvider].map(([providerName, items]) => ({
      providerName,
      items,
    }));

    return inheritOption
      ? [{ providerName: "", items: [inheritOption] }, ...providerGroups]
      : providerGroups;
  }, [inheritOption, models]);

  const picked = useMemo(
    () =>
      model === undefined
        ? inheritOption
        : models.find((option) => sameModel(option.ref, model)),
    [inheritOption, model, models]
  );

  const optionByKey = useMemo(() => {
    const map = new Map<string, ModelOption>();
    if (inheritOption) {
      map.set(optionKey(inheritOption.ref), inheritOption);
    }
    for (const option of models) {
      map.set(optionKey(option.ref), option);
    }
    return map;
  }, [inheritOption, models]);

  // A model without reasoning has no effort to pick, so the row is not drawn.
  const showsEffort = showEffort && (picked?.reasoning ?? false);

  const pickModel = (option: ModelOption) => {
    if (isInherit(option.ref)) {
      onInherit?.();
    } else {
      onModelChange(option.ref);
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
    // No `items` prop: it would put the select in data mode, where the
    // primitive never hides a composed group. Without it, a provider group
    // hides by itself while the query matches none of its rows.
    <Select
      filter={(item, needle) => {
        const option =
          typeof item.value === "string"
            ? optionByKey.get(item.value)
            : undefined;
        return option ? matchesQuery(option, needle) : false;
      }}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setQuery("");
        }
      }}
      onQueryChange={setQuery}
      onValueChange={(nextKey) => {
        if (typeof nextKey !== "string") {
          return;
        }
        const matched = optionByKey.get(nextKey);
        if (matched) {
          pickModel(matched);
        }
      }}
      open={open}
      query={query}
      value={picked ? optionKey(picked.ref) : null}
    >
      <SelectTransparentTrigger
        id={triggerId}
        render={<ComposerButton className="max-w-56" size="sm" />}
      >
        {picked ? (
          <>
            {isInherit(picked.ref) ? (
              <SparklesIcon className="size-4 text-muted-foreground" />
            ) : (
              <ModelLogo
                model={picked.name}
                providerIcon={optionProviderIcon(picked)}
              />
            )}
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
      </SelectTransparentTrigger>

      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className="flex w-88 flex-col overflow-hidden font-normal"
      >
        <SelectInput
          aria-label={t("modelSelect.search")}
          placeholder={t("modelSelect.search")}
        />
        <SelectEmpty>
          {query.trim().length > 0
            ? t("settings.provider.noMatches")
            : t("settings.provider.noModels")}
        </SelectEmpty>
        <SelectScrollArea maxHeight="max-h-80" stickyHeader>
          {groups.map((group) => (
            <SelectGroup key={group.providerName || "inherit"}>
              {group.providerName ? (
                <SelectLabel className="sticky top-0 z-1 bg-popover font-medium">
                  {group.providerName}
                </SelectLabel>
              ) : null}
              {group.items.map((option) => (
                <SelectItem
                  key={optionKey(option.ref)}
                  label={option.name}
                  value={optionKey(option.ref)}
                >
                  {isInherit(option.ref) ? (
                    <SparklesIcon className="size-4 text-muted-foreground" />
                  ) : (
                    <ModelLogo
                      model={option.name}
                      providerIcon={optionProviderIcon(option)}
                    />
                  )}
                  <span className="truncate">{option.name}</span>
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectScrollArea>
        {showsEffort ? (
          <EffortRow effort={modelEffort} onPick={pickEffort} />
        ) : null}
      </SelectContent>
    </Select>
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
    <div className="-mx-1.5 -mb-1.5 mt-1 flex shrink-0 flex-col gap-1.5 border-t p-2">
      <span className="font-medium text-muted-foreground text-xs">
        {t("modelEffort.effort")}
      </span>
      <SegmentedControl
        className="w-full [&>button]:min-w-0 [&>button]:flex-1"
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
