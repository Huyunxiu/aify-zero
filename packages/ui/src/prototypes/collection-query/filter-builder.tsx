import type { DatePickerValue } from "@ui-sdk/react/date-picker";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Button } from "@workspace/ui/components/button";
import { DatePicker } from "@workspace/ui/components/date-picker";
import { Input } from "@workspace/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui/components/popover";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "@workspace/ui/icons";
import * as React from "react";

import { useCollectionCopy } from "./copy";
import { FieldIcon } from "./field-icon";
import { formatCondition } from "./format";
import {
  PickerCommand,
  PickerCommandEmpty,
  PickerCommandInput,
  PickerCommandItem,
  PickerCommandList,
} from "./picker-command";
import {
  createFilterConditionId,
  fieldOperators,
  getConditionRangeError,
  isConditionComplete,
  operatorValueCount,
  operatorValueKind,
} from "./query";
import type {
  CollectionField,
  FilterCondition,
  FilterDraft,
  OperatorId,
} from "./query";

type BuilderStep = "field" | "operator" | "value";

type FilterBuilderPanelProps<T> = {
  readonly afterAdd?: () => void;
  readonly condition?: FilterCondition | null;
  readonly fields: readonly CollectionField<T>[];
  readonly onAdd?: (condition: FilterCondition) => void;
  readonly onClose: () => void;
  readonly onUpdate?: (condition: FilterCondition) => void;
  readonly title?: string;
};

type FilterBuilderPopoverProps<T> = {
  readonly condition?: FilterCondition | null;
  readonly fields: readonly CollectionField<T>[];
  readonly onAdd?: (condition: FilterCondition) => void;
  readonly onUpdate?: (condition: FilterCondition) => void;
  readonly trigger: React.ReactElement;
};

const emptyDraft = (): FilterDraft => ({
  fieldId: null,
  operator: null,
  values: [],
});

const draftFromCondition = (
  condition: FilterCondition | null | undefined
): FilterDraft =>
  condition === null || condition === undefined
    ? emptyDraft()
    : {
        fieldId: condition.fieldId,
        operator: condition.operator,
        values: [...condition.values],
      };

const initialStepFor = <T,>(
  fields: readonly CollectionField<T>[],
  condition: FilterCondition | null | undefined
): BuilderStep => {
  if (condition === null || condition === undefined) {
    return "field";
  }

  const field = fields.find((candidate) => candidate.id === condition.fieldId);
  if (
    field === undefined ||
    !fieldOperators(field).includes(condition.operator)
  ) {
    return "field";
  }

  return operatorValueKind(field.type, condition.operator) === "none"
    ? "operator"
    : "value";
};

function FieldFrame({
  children,
  label,
}: {
  readonly children: React.ReactNode;
  readonly label: string;
}) {
  return (
    <Field className="flex min-w-0 flex-col gap-1">
      <FieldLabel className="font-medium text-muted-foreground text-xs">
        {label}
      </FieldLabel>
      {children}
    </Field>
  );
}

export function FilterBuilderPanel<T>({
  afterAdd,
  condition,
  fields,
  onAdd,
  onClose,
  onUpdate,
  title,
}: FilterBuilderPanelProps<T>) {
  const copy = useCollectionCopy();
  const [draft, setDraft] = React.useState<FilterDraft>(() =>
    draftFromCondition(condition)
  );
  const [step, setStep] = React.useState<BuilderStep>(() =>
    initialStepFor(fields, condition)
  );
  const bodyRef = React.useRef<HTMLDivElement>(null);

  const isEditing = condition !== null && condition !== undefined;
  const selectedField =
    draft.fieldId === null
      ? undefined
      : fields.find((field) => field.id === draft.fieldId);
  const operators =
    selectedField === undefined ? [] : fieldOperators(selectedField);
  const valueKind =
    selectedField === undefined || draft.operator === null
      ? null
      : operatorValueKind(selectedField.type, draft.operator);
  const rangeError =
    selectedField === undefined || draft.operator === null
      ? false
      : getConditionRangeError(selectedField, draft.operator, draft.values);
  const canSubmit =
    selectedField !== undefined &&
    draft.operator !== null &&
    isConditionComplete(selectedField, draft.operator, draft.values);

  let summary: string | null = null;
  if (selectedField !== undefined) {
    if (draft.operator !== null && canSubmit) {
      summary = formatCondition(
        {
          fieldId: selectedField.id,
          id: "draft",
          operator: draft.operator,
          values: draft.values,
        },
        fields,
        copy
      );
    } else {
      summary = copy.condition(
        selectedField.label,
        draft.operator === null ? "" : copy.operatorLabels[draft.operator],
        ""
      );
    }
  }

  React.useEffect(() => {
    const input = bodyRef.current?.querySelector<HTMLInputElement>(
      'input:not([type="hidden"]):not(:disabled)'
    );
    input?.focus();
  }, [draft.fieldId, draft.operator, step]);

  const commit = (operator: OperatorId, values: readonly string[]): void => {
    if (selectedField === undefined) {
      return;
    }

    const next: FilterCondition = {
      fieldId: selectedField.id,
      id: condition?.id ?? createFilterConditionId(),
      operator,
      values: [...values],
    };

    if (isEditing) {
      onUpdate?.(next);
      onClose();
      return;
    }

    onAdd?.(next);
    setDraft(emptyDraft());
    setStep("field");
    afterAdd?.();
  };

  const selectField = (fieldId: string): void => {
    if (selectedField?.id === fieldId) {
      setStep("operator");
      return;
    }

    setDraft({ fieldId, operator: null, values: [] });
    setStep("operator");
  };

  const selectOperator = (operator: OperatorId): void => {
    if (
      selectedField === undefined ||
      !fieldOperators(selectedField).includes(operator)
    ) {
      return;
    }

    if (operatorValueKind(selectedField.type, operator) === "none") {
      commit(operator, []);
      return;
    }

    const nextKind = operatorValueKind(selectedField.type, operator);
    const currentKind =
      draft.operator === null
        ? null
        : operatorValueKind(selectedField.type, draft.operator);

    setDraft({
      ...draft,
      operator,
      values: currentKind === nextKind ? draft.values : [],
    });
    setStep("value");
  };

  const setValue = (index: number, value: string): void => {
    if (draft.operator === null) {
      return;
    }

    const count = operatorValueCount(draft.operator);
    const values = Array.from(
      { length: count },
      (_entry, valueIndex) => draft.values[valueIndex] ?? ""
    );
    values[index] = value;
    setDraft({ ...draft, values });
  };

  const toggleOption = (optionValue: string): void => {
    setDraft({
      ...draft,
      values: draft.values.includes(optionValue)
        ? draft.values.filter((value) => value !== optionValue)
        : [...draft.values, optionValue],
    });
  };

  const selectDate = (index: number, next: DatePickerValue): void => {
    const value = Array.isArray(next) ? (next[0] ?? "") : (next ?? "");
    setValue(index, value);
  };

  const renderFieldStep = (): React.ReactNode => (
    <PickerCommand autoHighlight filter="contains" onAction={selectField}>
      <PickerCommandInput
        aria-label={copy.searchFields}
        placeholder={copy.searchFields}
      />
      <PickerCommandEmpty>{copy.noFields}</PickerCommandEmpty>
      <PickerCommandList>
        {fields.map((field) => (
          <PickerCommandItem
            key={field.id}
            label={field.label}
            value={field.id}
          >
            <FieldIcon field={field} />
            <span className="min-w-0 flex-1 truncate">{field.label}</span>
            <ChevronRightIcon aria-hidden className="text-muted-foreground" />
          </PickerCommandItem>
        ))}
      </PickerCommandList>
    </PickerCommand>
  );

  const renderOperatorStep = (): React.ReactNode => (
    <PickerCommand
      autoHighlight
      filter="contains"
      onAction={(value) => {
        const operator = operators.find((candidate) => candidate === value);

        if (operator !== undefined) {
          selectOperator(operator);
        }
      }}
    >
      <PickerCommandInput
        aria-label={copy.searchOperators}
        placeholder={copy.searchOperators}
      />
      <PickerCommandEmpty>{copy.noOperators}</PickerCommandEmpty>
      <PickerCommandList>
        {operators.map((operator) => {
          const selected = draft.operator === operator;

          return (
            <PickerCommandItem
              key={operator}
              label={copy.operatorLabels[operator]}
              value={operator}
            >
              <span className="min-w-0 flex-1 truncate">
                {copy.operatorLabels[operator]}
              </span>
              {selected ? (
                <>
                  <CheckIcon aria-hidden className="ml-auto size-3.5" />
                  <span className="sr-only">{copy.selected}</span>
                </>
              ) : null}
            </PickerCommandItem>
          );
        })}
      </PickerCommandList>
    </PickerCommand>
  );

  const renderOptionValues = (): React.ReactNode => {
    if (selectedField === undefined) {
      return null;
    }

    return (
      <PickerCommand autoHighlight filter="contains" onAction={toggleOption}>
        <PickerCommandInput
          aria-label={copy.searchValues}
          placeholder={copy.searchValues}
        />
        <PickerCommandEmpty>{copy.noValues}</PickerCommandEmpty>
        <PickerCommandList>
          {(selectedField.options ?? []).map((option) => {
            const selected = draft.values.includes(option.value);

            return (
              <PickerCommandItem
                key={option.value}
                label={option.label}
                value={option.value}
              >
                <FieldIcon field={selectedField} option={option} />
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {selected ? (
                  <>
                    <CheckIcon aria-hidden className="ml-auto size-3.5" />
                    <span className="sr-only">{copy.selected}</span>
                  </>
                ) : null}
              </PickerCommandItem>
            );
          })}
        </PickerCommandList>
      </PickerCommand>
    );
  };

  const renderTextValue = (): React.ReactNode => (
    <FieldFrame label={copy.value}>
      <Input
        onChange={(event) => {
          setValue(0, event.currentTarget.value);
        }}
        type="text"
        value={draft.values[0] ?? ""}
      />
    </FieldFrame>
  );

  const renderNumberValue = (): React.ReactNode => {
    if (draft.operator === "between") {
      return (
        <div className="grid grid-cols-2 gap-2">
          <FieldFrame label={copy.from}>
            <Input
              inputMode="decimal"
              onChange={(event) => {
                setValue(0, event.currentTarget.value);
              }}
              step="any"
              type="number"
              value={draft.values[0] ?? ""}
            />
          </FieldFrame>
          <FieldFrame label={copy.to}>
            <Input
              inputMode="decimal"
              onChange={(event) => {
                setValue(1, event.currentTarget.value);
              }}
              step="any"
              type="number"
              value={draft.values[1] ?? ""}
            />
          </FieldFrame>
        </div>
      );
    }

    return (
      <FieldFrame label={copy.value}>
        <Input
          inputMode="decimal"
          onChange={(event) => {
            setValue(0, event.currentTarget.value);
          }}
          step="any"
          type="number"
          value={draft.values[0] ?? ""}
        />
      </FieldFrame>
    );
  };

  const renderDateValue = (): React.ReactNode => {
    if (draft.operator === "between") {
      return (
        <div className="grid grid-cols-2 gap-2">
          <FieldFrame label={copy.from}>
            <DatePicker
              inputLabel={copy.from}
              invalid={rangeError}
              nextLabel={copy.nextMonth}
              onValueChange={(value) => {
                selectDate(0, value);
              }}
              previousLabel={copy.previousMonth}
              triggerLabel={copy.chooseDate}
              value={draft.values[0] || null}
            />
          </FieldFrame>
          <FieldFrame label={copy.to}>
            <DatePicker
              inputLabel={copy.to}
              invalid={rangeError}
              nextLabel={copy.nextMonth}
              onValueChange={(value) => {
                selectDate(1, value);
              }}
              previousLabel={copy.previousMonth}
              triggerLabel={copy.chooseDate}
              value={draft.values[1] || null}
            />
          </FieldFrame>
        </div>
      );
    }

    return (
      <FieldFrame label={copy.value}>
        <DatePicker
          inputLabel={copy.value}
          nextLabel={copy.nextMonth}
          onValueChange={(value) => {
            selectDate(0, value);
          }}
          previousLabel={copy.previousMonth}
          triggerLabel={copy.chooseDate}
          value={draft.values[0] || null}
        />
      </FieldFrame>
    );
  };

  let stepContent: React.ReactNode = null;
  if (step === "field") {
    stepContent = renderFieldStep();
  } else if (step === "operator") {
    stepContent = renderOperatorStep();
  } else if (valueKind === "option") {
    stepContent = renderOptionValues();
  } else if (valueKind === "text") {
    stepContent = renderTextValue();
  } else if (valueKind === "number") {
    stepContent = renderNumberValue();
  } else if (valueKind === "date") {
    stepContent = renderDateValue();
  }

  const resolvedTitle = title ?? (isEditing ? copy.editFilter : copy.addFilter);

  return (
    <>
      <div className="flex items-center border-b border-border px-3 py-2">
        <PopoverTitle className="font-medium text-sm">
          {resolvedTitle}
        </PopoverTitle>
      </div>
      <div className="flex min-h-0 flex-col gap-2 p-3">
        {summary === null ? null : (
          <p className="text-muted-foreground text-xs">
            <span className="font-medium text-foreground">{summary}</span>
          </p>
        )}
        <div ref={bodyRef}>{stepContent}</div>
        {rangeError ? (
          <p className="text-destructive text-xs" role="alert">
            {copy.invalidRange}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2">
        <div className="flex items-center gap-1">
          {step === "field" ? null : (
            <Button
              onClick={() => {
                setStep(step === "value" ? "operator" : "field");
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <ChevronLeftIcon aria-hidden />
              {copy.back}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button onClick={onClose} size="sm" type="button" variant="ghost">
            {copy.done}
          </Button>
          {step === "value" ? (
            <Button
              disabled={!canSubmit}
              onClick={() => {
                if (draft.operator === null || !canSubmit) {
                  return;
                }
                commit(draft.operator, draft.values);
              }}
              size="sm"
              type="button"
            >
              {isEditing ? copy.updateCondition : copy.addCondition}
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
}

export function FilterBuilderPopover<T>({
  condition,
  fields,
  onAdd,
  onUpdate,
  trigger,
}: FilterBuilderPopoverProps<T>) {
  const [open, setOpen] = React.useState(false);

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align="start"
        className="w-80 gap-0 p-0"
        initialFocus="none"
        sideOffset={6}
      >
        {open ? (
          <FilterBuilderPanel
            condition={condition}
            fields={fields}
            onAdd={onAdd}
            onClose={() => {
              setOpen(false);
            }}
            onUpdate={onUpdate}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
