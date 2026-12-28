import { CommandInput } from "@ui-sdk/react/command";
import type { DatePickerValue } from "@ui-sdk/react/date-picker";
import { Button } from "@workspace/ui/components/button";
import { DatePicker } from "@workspace/ui/components/date-picker";
import { Input } from "@workspace/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui/components/popover";
import { useIsMobile } from "@workspace/ui/hooks/use-mobile";
import { ChevronRightIcon, Settings2Icon } from "@workspace/ui/icons";
import * as React from "react";

import { useCollectionCopy } from "./copy";
import { FieldIcon } from "./field-icon";
import { FilterBuilderPanel } from "./filter-builder";
import {
  PickerCommand,
  PickerCommandEmpty,
  PickerCommandItem,
  PickerCommandList,
} from "./picker-command";
import {
  createFilterConditionId,
  fieldOperators,
  isConditionComplete,
  operatorValueKind,
} from "./query";
import type {
  CollectionField,
  CollectionFieldType,
  FilterCondition,
  OperatorId,
} from "./query";

type FilterMenuMode = "quick" | "advanced";

type FilterMenuPopoverProps<T> = {
  readonly fields: readonly CollectionField<T>[];
  readonly onAdd: (condition: FilterCondition) => void;
  readonly trigger: React.ReactElement;
};

type QuickValuePanelProps<T> = {
  readonly field: CollectionField<T>;
  readonly onAdd: (condition: FilterCondition) => void;
};

const QUICK_OPERATORS: Partial<Record<CollectionFieldType, OperatorId>> = {
  date: "on",
  "multi-select": "containsAnyOf",
  number: "equals",
  "single-select": "isAnyOf",
  text: "contains",
};

const quickOperatorForField = <T,>(
  field: CollectionField<T>
): OperatorId | undefined => {
  const operators = fieldOperators(field);
  const preferred = QUICK_OPERATORS[field.type];

  if (preferred !== undefined && operators.includes(preferred)) {
    return preferred;
  }

  return operators.find(
    (operator) =>
      operatorValueKind(field.type, operator) !== "none" &&
      operator !== "between"
  );
};

const isBooleanField = <T,>(field: CollectionField<T>): boolean =>
  field.type === "boolean";

const isOptionField = <T,>(field: CollectionField<T>): boolean =>
  field.type === "single-select" || field.type === "multi-select";

function FilterSearchInput({
  label,
  placeholder,
}: {
  readonly label: string;
  readonly placeholder: string;
}) {
  return (
    <div className="border-b border-border px-3 py-2">
      <CommandInput
        aria-label={label}
        className="h-7 w-full border-0 bg-transparent p-0 text-sm outline-hidden placeholder:text-muted-foreground focus-visible:outline-none"
        placeholder={placeholder}
      />
    </div>
  );
}

function QuickValuePanel<T>({ field, onAdd }: QuickValuePanelProps<T>) {
  const copy = useCollectionCopy();
  const [query, setQuery] = React.useState("");
  const [value, setValue] = React.useState("");
  const operator = quickOperatorForField(field);
  const booleanChoices = React.useMemo(
    () =>
      [
        { label: copy.yes, operator: "isTrue" as const, value: "true" },
        { label: copy.no, operator: "isFalse" as const, value: "false" },
      ].filter((choice) => fieldOperators(field).includes(choice.operator)),
    [copy, field]
  );

  const addCondition = (nextOperator: OperatorId, values: string[]): void => {
    onAdd({
      fieldId: field.id,
      id: createFilterConditionId(),
      operator: nextOperator,
      values,
    });
  };

  if (isBooleanField(field)) {
    return (
      <>
        <PopoverTitle className="sr-only">{field.label}</PopoverTitle>
        <PickerCommand
          autoHighlight
          className="gap-0"
          filter="contains"
          onAction={(optionValue) => {
            const choice = booleanChoices.find(
              (candidate) => candidate.value === optionValue
            );

            if (choice !== undefined) {
              addCondition(choice.operator, []);
            }
          }}
          onQueryChange={setQuery}
          query={query}
        >
          <FilterSearchInput
            label={copy.searchValues}
            placeholder={`${copy.filter}...`}
          />
          <PickerCommandEmpty>{copy.noValues}</PickerCommandEmpty>
          <PickerCommandList className="p-1">
            {booleanChoices.map((choice) => (
              <PickerCommandItem
                key={choice.value}
                label={choice.label}
                value={choice.value}
              >
                <FieldIcon field={field} />
                <span className="min-w-0 flex-1 truncate">{choice.label}</span>
              </PickerCommandItem>
            ))}
          </PickerCommandList>
        </PickerCommand>
      </>
    );
  }

  if (isOptionField(field)) {
    const options = field.options ?? [];

    return (
      <>
        <PopoverTitle className="sr-only">{field.label}</PopoverTitle>
        <PickerCommand
          autoHighlight
          className="gap-0"
          filter="contains"
          onAction={(optionValue) => {
            if (operator === undefined) {
              return;
            }

            const option = options.find(
              (candidate) => candidate.value === optionValue
            );

            if (option !== undefined) {
              addCondition(operator, [option.value]);
            }
          }}
          onQueryChange={setQuery}
          query={query}
        >
          <FilterSearchInput
            label={copy.searchValues}
            placeholder={`${copy.filter}...`}
          />
          <PickerCommandEmpty>{copy.noValues}</PickerCommandEmpty>
          <PickerCommandList className="p-1">
            {options.map((option) => (
              <PickerCommandItem
                key={option.value}
                label={option.label}
                value={option.value}
              >
                <FieldIcon field={field} option={option} />
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
              </PickerCommandItem>
            ))}
          </PickerCommandList>
        </PickerCommand>
      </>
    );
  }

  if (operator === undefined) {
    return (
      <>
        <PopoverTitle className="sr-only">{field.label}</PopoverTitle>
      </>
    );
  }

  const operatorLabel = copy.operatorLabels[operator];
  const complete = isConditionComplete(field, operator, [value]);

  return (
    <>
      <PopoverTitle className="sr-only">{field.label}</PopoverTitle>
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <FieldIcon field={field} />
        <span className="font-medium text-sm">{field.label}</span>
        <span className="text-muted-foreground text-xs">{operatorLabel}</span>
      </div>
      <form
        className="flex flex-col gap-2 p-3"
        onSubmit={(event) => {
          event.preventDefault();

          if (complete) {
            addCondition(operator, [value]);
          }
        }}
      >
        {field.type === "date" ? (
          <DatePicker
            inputLabel={`${field.label} ${operatorLabel}`}
            nextLabel={copy.nextMonth}
            onValueChange={(next: DatePickerValue) => {
              const nextValue = Array.isArray(next)
                ? (next[0] ?? "")
                : (next ?? "");
              setValue(nextValue);
            }}
            previousLabel={copy.previousMonth}
            triggerLabel={copy.chooseDate}
            value={value || null}
          />
        ) : (
          <Input
            aria-label={`${field.label} ${operatorLabel}`}
            inputMode={field.type === "number" ? "decimal" : undefined}
            onChange={(event) => {
              setValue(event.currentTarget.value);
            }}
            placeholder={copy.value}
            step={field.type === "number" ? "any" : undefined}
            type={field.type === "number" ? "number" : "text"}
            value={value}
          />
        )}
        <div className="flex justify-end">
          <Button disabled={!complete} size="sm" type="submit">
            {copy.addCondition}
          </Button>
        </div>
      </form>
    </>
  );
}

export function FilterMenuPopover<T>({
  fields,
  onAdd,
  trigger,
}: FilterMenuPopoverProps<T>) {
  const copy = useCollectionCopy();
  const isMobile = useIsMobile();
  const [open, setOpen] = React.useState(false);
  const [mode, setMode] = React.useState<FilterMenuMode>("quick");
  const [query, setQuery] = React.useState("");
  const [activeFieldId, setActiveFieldId] = React.useState<string | null>(null);
  const [activeAnchor, setActiveAnchor] = React.useState<HTMLElement | null>(
    null
  );
  const mainContentRef = React.useRef<HTMLDivElement>(null);
  const mainSearchRef = React.useRef<HTMLDivElement>(null);
  const activeField =
    activeFieldId === null
      ? undefined
      : fields.find((field) => field.id === activeFieldId);

  React.useEffect(() => {
    if (!open || mode !== "quick" || activeFieldId !== null) {
      return;
    }

    mainSearchRef.current?.querySelector("input")?.focus();
  }, [activeFieldId, mode, open]);

  const resetPopover = (): void => {
    setMode("quick");
    setQuery("");
    setActiveFieldId(null);
    setActiveAnchor(null);
  };

  const handleOpenChange = (next: boolean): void => {
    if (next) {
      resetPopover();
    }
    setOpen(next);
  };

  const findFieldRow = (fieldId: string): HTMLElement | null =>
    [
      ...(mainContentRef.current?.querySelectorAll<HTMLElement>(
        "[data-field-id]"
      ) ?? []),
    ].find((row) => row.dataset.fieldId === fieldId) ?? null;

  const openField = (fieldId: string): void => {
    const field = fields.find((candidate) => candidate.id === fieldId);
    if (field === undefined) {
      return;
    }

    const hasQuickPath =
      isBooleanField(field) || quickOperatorForField(field) !== undefined;

    if (!hasQuickPath) {
      setMode("advanced");
      setActiveFieldId(null);
      setActiveAnchor(null);
      return;
    }

    setActiveFieldId(field.id);
    setActiveAnchor(findFieldRow(field.id) ?? mainContentRef.current);
  };

  const handleFieldAction = (fieldId: string): void => {
    openField(fieldId);
  };

  const handleQuickAdd = (condition: FilterCondition): void => {
    onAdd(condition);
    setQuery("");
    setActiveFieldId(null);
    setActiveAnchor(null);
  };

  return (
    <Popover onOpenChange={handleOpenChange} open={open}>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align="start"
        className={mode === "advanced" ? "w-80 gap-0 p-0" : "w-72 gap-0 p-0"}
        collisionPadding={8}
        initialFocus="none"
        sideOffset={6}
      >
        {open ? (
          mode === "advanced" ? (
            <FilterBuilderPanel
              afterAdd={() => {
                setMode("quick");
                setQuery("");
              }}
              fields={fields}
              onAdd={onAdd}
              onClose={() => {
                setOpen(false);
              }}
              title={copy.advancedFilter}
            />
          ) : (
            <div className="flex min-h-0 flex-col" ref={mainContentRef}>
              <PopoverTitle className="sr-only">{copy.addFilter}</PopoverTitle>
              <PickerCommand
                autoHighlight
                className="gap-0"
                filter="contains"
                onAction={handleFieldAction}
                onQueryChange={setQuery}
                query={query}
              >
                <div ref={mainSearchRef}>
                  <FilterSearchInput
                    label={copy.searchFields}
                    placeholder={`${copy.addFilter}...`}
                  />
                </div>
                <div className="border-b border-border p-1">
                  <Button
                    className="h-8 w-full justify-start gap-2 rounded-md px-2 font-normal"
                    onClick={() => {
                      setMode("advanced");
                      setActiveFieldId(null);
                      setActiveAnchor(null);
                    }}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <Settings2Icon aria-hidden />
                    {copy.advancedFilter}
                  </Button>
                </div>
                <PickerCommandEmpty>{copy.noFields}</PickerCommandEmpty>
                <PickerCommandList className="p-1">
                  {fields.map((field) => (
                    <PickerCommandItem
                      data-field-id={field.id}
                      key={field.id}
                      label={field.label}
                      value={field.id}
                    >
                      <FieldIcon field={field} />
                      <span className="min-w-0 flex-1 truncate">
                        {field.label}
                      </span>
                      <ChevronRightIcon
                        aria-hidden
                        className="text-muted-foreground"
                      />
                    </PickerCommandItem>
                  ))}
                </PickerCommandList>
              </PickerCommand>

              <Popover
                onOpenChange={(next) => {
                  if (!next) {
                    setActiveFieldId(null);
                  }
                }}
                open={activeField !== undefined}
              >
                <PopoverContent
                  align="start"
                  anchor={activeAnchor}
                  className="w-72 gap-0 p-0"
                  collisionPadding={8}
                  side={isMobile ? "bottom" : "left"}
                  sideOffset={isMobile ? 6 : 8}
                >
                  {activeField === undefined ? null : (
                    <QuickValuePanel
                      field={activeField}
                      key={activeField.id}
                      onAdd={handleQuickAdd}
                    />
                  )}
                </PopoverContent>
              </Popover>
            </div>
          )
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
