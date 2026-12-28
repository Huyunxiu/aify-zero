import {
  SelectItem as SelectItemPrimitive,
  SelectItemText as SelectItemTextPrimitive,
} from "@ui-sdk/react/select";
import { CheckIcon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import {
  Select,
  SelectContent,
  SelectEmpty,
  SelectGroup,
  SelectInput,
  SelectLabel,
  SelectList,
  SelectTransparentTrigger,
  SelectValue,
} from "../../components/select";
import { cn } from "../../lib/utils";
import { filterFieldIsMultiple } from "./types";
import type { FilterCondition, FilterField, FilterOption } from "./types";

const VALUE_MENU_CLASS =
  "w-60 overflow-hidden [--filter-list-height:calc(var(--available-height)-3rem)]";

function FilterOptionVisual({ option }: { option: FilterOption }) {
  if (option.avatar !== undefined) {
    return (
      <span
        aria-hidden="true"
        className="flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-full text-muted-foreground [&_img]:size-full [&_img]:object-cover"
      >
        {option.avatar}
      </span>
    );
  }

  const Icon = option.icon;
  return Icon === undefined ? null : (
    <Icon
      aria-hidden="true"
      className="size-4 shrink-0 text-muted-foreground"
    />
  );
}

function getSelectedOptions(
  field: FilterField,
  values: readonly string[]
): FilterOption[] {
  const options = new Map(
    field.options.map((option) => [option.value, option] as const)
  );
  return values.flatMap((value) => {
    const option = options.get(value);
    return option === undefined ? [] : [option];
  });
}

function FilterValueSummary({
  field,
  values,
}: {
  field: FilterField;
  values: readonly string[];
}) {
  const selected = getSelectedOptions(field, values);
  const [first] = selected;
  if (first === undefined) {
    return null;
  }

  return (
    <span aria-hidden="true" className="flex min-w-0 items-center gap-1">
      <FilterOptionVisual option={first} />
      <span
        className="truncate"
        title={selected.map((option) => option.label).join(", ")}
      >
        {first.label}
      </span>
      {selected.length > 1 ? (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          +{selected.length - 1}
        </span>
      ) : null}
    </span>
  );
}

export function FilterValueOptions({ field }: { field: FilterField }) {
  const { t } = useTranslation();

  return (
    <>
      <SelectInput
        aria-label={t("filter.searchOptions", { field: field.label })}
        placeholder={t("filter.filterPlaceholder")}
      />
      <SelectEmpty>{t("filter.noOptions")}</SelectEmpty>
      <SelectList
        aria-label={field.label}
        className="max-h-(--filter-list-height) overflow-y-auto"
      >
        <SelectGroup>
          <SelectLabel className="sr-only">{field.label}</SelectLabel>
          {field.options.map((option) => (
            <SelectItemPrimitive
              className="relative flex h-8 w-full cursor-default items-center gap-2 rounded-md pr-2 pl-2 text-sm select-none focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
              key={option.value}
              label={option.label}
              value={option.value}
            >
              {(state) => (
                <>
                  <FilterOptionVisual option={option} />
                  <SelectItemTextPrimitive className="min-w-0 flex-1 truncate">
                    {option.label}
                  </SelectItemTextPrimitive>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-primary bg-primary text-primary-foreground",
                      state.selected ? "opacity-100" : "opacity-0"
                    )}
                    data-slot="filter-option-check"
                  >
                    <CheckIcon className="size-3.5" />
                  </span>
                </>
              )}
            </SelectItemPrimitive>
          ))}
        </SelectGroup>
      </SelectList>
    </>
  );
}

type FilterValueSelectProps = {
  field: FilterField;
  condition: FilterCondition;
  onValuesChange: (values: string[]) => void;
};

export function FilterValueSelect({
  field,
  condition,
  onValuesChange,
}: FilterValueSelectProps) {
  const multiple = filterFieldIsMultiple(field);

  return (
    <Select<string, boolean>
      filter="contains"
      items={[...field.options]}
      modal={false}
      multiple={multiple}
      onValueChange={(next) => {
        const values = Array.isArray(next) ? next : next === null ? [] : [next];
        onValuesChange(multiple ? values : values.slice(0, 1));
      }}
      value={multiple ? condition.values : (condition.values[0] ?? null)}
    >
      <SelectTransparentTrigger
        aria-label={field.label}
        className="flex h-full max-w-48 min-w-0 items-center gap-1 rounded-none px-1.5 text-xs text-foreground transition-colors select-none hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground"
      >
        <FilterValueSummary field={field} values={condition.values} />
        <span className="sr-only">
          <SelectValue />
        </span>
      </SelectTransparentTrigger>
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        className={VALUE_MENU_CLASS}
        collisionPadding={8}
        initialFocus="input"
        side="bottom"
        sideOffset={4}
      >
        <FilterValueOptions field={field} />
      </SelectContent>
    </Select>
  );
}

export { VALUE_MENU_CLASS };
