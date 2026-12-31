import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandItemIcon,
  CommandItemText,
  CommandList,
} from "@ui-sdk/react/command";
import { useShortcutHint } from "@ui-sdk/react/shortcuts";
import {
  ChevronRightIcon,
  FilterIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu";
import { InputGroup, InputGroupAddon } from "../../components/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../../components/popover";
import { Select, SelectContent } from "../../components/select";
import { cn } from "../../lib/utils";
import { FilterProvider, useFilterContext } from "./context";
import {
  FilterValueOptions,
  FilterValueSelect,
  VALUE_MENU_CLASS,
} from "./filter-value";
import { filterFieldIsMultiple } from "./types";
import type { FilterCondition, FilterField } from "./types";

export type FilterProps = {
  fields: readonly FilterField[];
  value: readonly FilterCondition[];
  onValueChange: (value: FilterCondition[]) => void;
  children: React.ReactNode;
};

export function Filter({
  fields,
  value,
  onValueChange,
  children,
}: FilterProps) {
  return (
    <FilterProvider fields={fields} onValueChange={onValueChange} value={value}>
      {children}
    </FilterProvider>
  );
}

type FilterTriggerVariant = NonNullable<
  React.ComponentProps<typeof Button>["variant"]
>;
type FilterTriggerSize = NonNullable<
  React.ComponentProps<typeof Button>["size"]
>;

export type FilterTriggerProps = Omit<
  React.ComponentProps<typeof PopoverTrigger>,
  "children"
> & {
  children?: React.ReactNode;
  variant?: FilterTriggerVariant;
  size?: FilterTriggerSize;
};

export function FilterTrigger({
  children,
  shortcut,
  variant = "ghost",
  size = "sm",
  render,
  onBlur,
  ...props
}: FilterTriggerProps) {
  const { t } = useTranslation();
  const { markTriggerUsed, registerTrigger } = useFilterContext();
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const trigger = triggerRef.current;
    if (trigger === null) {
      return;
    }
    return registerTrigger(trigger);
  }, [registerTrigger]);

  return (
    <Popover
      modal={false}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen && triggerRef.current !== null) {
          markTriggerUsed(triggerRef.current);
        }
      }}
      open={open}
    >
      <PopoverTrigger
        ref={triggerRef}
        render={
          render ?? <Button type="button" size={size} variant={variant} />
        }
        shortcut={shortcut}
        {...props}
        onBlur={(event) => {
          onBlur?.(event);
          if (!open) {
            return;
          }
          const nextFocus = event.relatedTarget;
          if (
            nextFocus instanceof Node &&
            (contentRef.current?.contains(nextFocus) ||
              triggerRef.current?.contains(nextFocus))
          ) {
            return;
          }
          setOpen(false);
        }}
      >
        {children ?? (
          <>
            <FilterIcon aria-hidden="true" />
            <span>{t("filter.label")}</span>
          </>
        )}
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        align="start"
        className="w-60 gap-0 border border-border p-1 shadow-md"
        initialFocus="input"
        sideOffset={4}
      >
        <PopoverTitle className="sr-only">{t("filter.menuTitle")}</PopoverTitle>
        <FilterMenuContent
          onRequestClose={() => {
            setOpen(false);
          }}
          shortcut={shortcut}
        />
      </PopoverContent>
    </Popover>
  );
}

function FilterShortcutKeycap({ shortcut }: { shortcut: string }) {
  const shortcutHint = useShortcutHint(shortcut);

  return (
    <kbd
      aria-hidden="true"
      className="rounded-sm border border-border bg-background px-1 font-sans text-xs leading-5 text-muted-foreground"
    >
      {shortcutHint.text}
    </kbd>
  );
}

type ActiveFilterField = {
  field: FilterField;
  anchor: HTMLElement;
};

function FilterMenuContent({
  shortcut,
  onRequestClose,
}: {
  shortcut?: string;
  onRequestClose: () => void;
}) {
  const { t } = useTranslation();
  const { conditions, fields } = useFilterContext();
  const [activeField, setActiveField] =
    React.useState<ActiveFilterField | null>(null);
  const rowRefs = React.useRef(new Map<string, HTMLElement>());
  const searchInputRef = React.useRef<HTMLInputElement>(null);

  return (
    <>
      <Command className="flex flex-col" filter="contains">
        <InputGroup
          className="mb-1 h-8 rounded-md border-input/30 bg-input/30 shadow-none"
          focusRing={false}
        >
          <InputGroupAddon>
            <SearchIcon aria-hidden="true" className="size-3.5" />
          </InputGroupAddon>
          <CommandInput
            ref={searchInputRef}
            aria-label={t("filter.searchAria")}
            className="h-full min-w-0 flex-1 border-0 bg-transparent px-2 text-sm shadow-none outline-none placeholder:text-muted-foreground/60"
            placeholder={t("filter.searchPlaceholder")}
          />
          {shortcut === undefined ? null : (
            <InputGroupAddon align="inline-end">
              <FilterShortcutKeycap shortcut={shortcut} />
            </InputGroupAddon>
          )}
        </InputGroup>
        <CommandEmpty
          className={(state) =>
            cn(
              "py-6 text-center text-xs text-muted-foreground",
              !state.empty && "hidden"
            )
          }
        >
          {t("filter.noResults")}
        </CommandEmpty>
        <CommandList className="max-h-72 overflow-y-auto">
          <CommandGroup className="p-0">
            {fields.map((field) => {
              const FieldIcon = field.icon;

              return (
                <CommandItem
                  className="h-8 cursor-default gap-0 rounded-md p-0 text-sm data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
                  key={field.id}
                  label={field.label}
                  onSelect={(event) => {
                    event.preventDefault();
                    const anchor = rowRefs.current.get(field.id);
                    if (anchor !== undefined) {
                      setActiveField({ field, anchor });
                    }
                  }}
                  value={field.id}
                >
                  <span
                    className="flex h-full w-full items-center gap-2 px-2"
                    ref={(element) => {
                      if (element === null) {
                        rowRefs.current.delete(field.id);
                      } else {
                        rowRefs.current.set(field.id, element);
                      }
                    }}
                  >
                    {FieldIcon === undefined ? (
                      <span aria-hidden="true" className="size-4 shrink-0" />
                    ) : (
                      <CommandItemIcon>
                        <FieldIcon aria-hidden="true" className="size-4" />
                      </CommandItemIcon>
                    )}
                    <CommandItemText className="min-w-0 flex-1 truncate [&_mark]:bg-transparent [&_mark]:font-medium [&_mark]:text-inherit">
                      {field.label}
                    </CommandItemText>
                    <ChevronRightIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        </CommandList>
      </Command>
      {activeField === null ? null : (
        <AddFilterValueMenu
          activeField={activeField}
          condition={conditions.find(
            (condition) => condition.fieldId === activeField.field.id
          )}
          onClose={() => {
            setActiveField(null);
          }}
          onRequestClose={onRequestClose}
          searchInputRef={searchInputRef}
        />
      )}
    </>
  );
}

function AddFilterValueMenu({
  activeField,
  condition,
  onClose,
  onRequestClose,
  searchInputRef,
}: {
  activeField: ActiveFilterField;
  condition: FilterCondition | undefined;
  onClose: () => void;
  onRequestClose: () => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const { updateConditionValues } = useFilterContext();
  const multiple = filterFieldIsMultiple(activeField.field);
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    setOpen(true);
  }, []);

  return (
    <Select<string, boolean>
      filter="contains"
      items={[...activeField.field.options]}
      modal={false}
      multiple={multiple}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          onClose();
        }
      }}
      onValueChange={(next) => {
        const values = Array.isArray(next) ? next : next === null ? [] : [next];
        updateConditionValues(
          activeField.field.id,
          multiple ? values : values.slice(0, 1)
        );
        if (!multiple) {
          onRequestClose();
        }
      }}
      open={open}
      value={
        multiple ? (condition?.values ?? []) : (condition?.values[0] ?? null)
      }
    >
      <SelectContent
        align="start"
        alignItemWithTrigger={false}
        anchor={activeField.anchor}
        className={VALUE_MENU_CLASS}
        collisionPadding={8}
        finalFocus={() => searchInputRef.current ?? activeField.anchor}
        initialFocus="input"
        side="inline-end"
        sideOffset={6}
      >
        <FilterValueOptions field={activeField.field} />
      </SelectContent>
    </Select>
  );
}

function FilterChip({
  field,
  condition,
}: {
  field: FilterField;
  condition: FilterCondition;
}) {
  const { t } = useTranslation();
  const {
    conditions,
    focusTrigger,
    removeCondition,
    updateConditionOperator,
    updateConditionValues,
  } = useFilterContext();
  const operatorLabel =
    condition.values.length > 1
      ? condition.operator === "is"
        ? t("filter.operators.isAnyOf")
        : t("filter.operators.isNoneOf")
      : condition.operator === "is"
        ? t("filter.operators.is")
        : t("filter.operators.isNot");

  const handleRemove = () => {
    removeCondition(field.id);
    if (conditions.length === 1) {
      focusTrigger();
    }
  };

  return (
    <div
      className="flex h-6 min-w-0 max-w-full items-stretch rounded-md border border-border bg-card text-xs"
      data-slot="filter-chip"
    >
      <span className="flex h-full min-w-0 max-w-32 items-center border-e border-border px-1.5 text-foreground select-none">
        <span className="truncate" title={field.label}>
          {field.label}
        </span>
      </span>
      <DropdownMenu>
        <span className="flex h-full items-stretch border-e border-border">
          <DropdownMenuTrigger
            render={
              <Button
                className="h-full shrink-0 rounded-none border-0 px-1.5 font-normal text-muted-foreground select-none"
                size="xs"
                type="button"
                variant="ghost"
              />
            }
          >
            {operatorLabel}
          </DropdownMenuTrigger>
        </span>
        <DropdownMenuContent align="start" className="w-auto min-w-28">
          <DropdownMenuItem
            onClick={() => {
              updateConditionOperator(field.id, "is");
            }}
          >
            {t("filter.operators.is")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => {
              updateConditionOperator(field.id, "isNot");
            }}
          >
            {t("filter.operators.isNot")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="flex h-full min-w-0 items-stretch border-e border-border">
        <FilterValueSelect
          condition={condition}
          field={field}
          onValuesChange={(values) => {
            updateConditionValues(field.id, values);
            if (values.length === 0 && conditions.length === 1) {
              focusTrigger();
            }
          }}
        />
      </span>
      <Button
        aria-label={t("filter.removeField", { field: field.label })}
        className="h-full w-6 shrink-0 rounded-none rounded-e-md border-0 px-0 text-muted-foreground select-none"
        onClick={handleRemove}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

export function FilterBar({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { clearConditions, conditions, fields, focusTrigger } =
    useFilterContext();

  if (conditions.length === 0) {
    return null;
  }

  return (
    <fieldset
      aria-label={t("filter.activeFilters")}
      className={cn(
        "flex w-full min-w-0 items-start gap-2 rounded-lg border border-border bg-muted p-1.5",
        className
      )}
      data-part="filter-bar"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {conditions.map((condition) => {
          const field = fields.find(
            (candidate) => candidate.id === condition.fieldId
          );
          if (field === undefined) {
            return null;
          }
          return (
            <FilterChip
              condition={condition}
              field={field}
              key={condition.fieldId}
            />
          );
        })}
        <FilterTrigger
          aria-label={t("filter.add")}
          size="icon-xs"
          variant="ghost"
        >
          <PlusIcon aria-hidden="true" />
        </FilterTrigger>
      </div>
      <Button
        aria-label={t("filter.clearAll")}
        className="shrink-0 text-muted-foreground"
        onClick={() => {
          clearConditions();
          focusTrigger();
        }}
        size="xs"
        type="button"
        variant="ghost"
      >
        {t("filter.clear")}
      </Button>
    </fieldset>
  );
}

export type {
  FilterCondition,
  FilterField,
  FilterOperator,
  FilterOption,
} from "./types";
