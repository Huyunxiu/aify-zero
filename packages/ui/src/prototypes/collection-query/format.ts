import type { CollectionCopy } from "./copy";
import { dateKey, primitiveText } from "./query";
import type { CollectionField, FilterCondition } from "./query";

const optionLabel = <T>(field: CollectionField<T>, value: string): string =>
  field.options?.find((option) => option.value === value)?.label ?? value;

const formatConditionValue = <T>(
  field: CollectionField<T>,
  condition: FilterCondition,
  copy: CollectionCopy
): string =>
  condition.values
    .map((value) => {
      if (field.type === "date") {
        return copy.formatDate(value);
      }
      if (field.type === "single-select" || field.type === "multi-select") {
        return optionLabel(field, value);
      }
      return value;
    })
    .join(", ");

export const formatCondition = <T>(
  condition: FilterCondition,
  fields: readonly CollectionField<T>[],
  copy: CollectionCopy
): string => {
  const field = fields.find((candidate) => candidate.id === condition.fieldId);

  if (field === undefined) {
    return condition.fieldId;
  }

  const values = formatConditionValue(field, condition, copy);

  if (condition.operator === "between") {
    const [first = "", second = ""] = condition.values.map((value) =>
      field.type === "date" ? copy.formatDate(value) : value
    );

    return copy.betweenCondition(field.label, first, second);
  }

  return copy.condition(
    field.label,
    copy.operatorLabels[condition.operator],
    values
  );
};

export const fieldValueText = <T>(
  field: CollectionField<T>,
  item: T,
  copy: CollectionCopy
): string => {
  const raw = field.getValue(item);

  if (raw === null || raw === undefined) {
    return copy.emptyValue;
  }

  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      return copy.emptyValue;
    }

    return raw
      .map((value) => primitiveText(value))
      .filter((value): value is string => value !== null)
      .map((value) => optionLabel(field, value))
      .join(", ");
  }

  if (field.type === "boolean") {
    if (raw === true) {
      return copy.yes;
    }
    if (raw === false) {
      return copy.no;
    }
    return copy.emptyValue;
  }

  if (field.type === "date") {
    const key = dateKey(raw);
    return key === null ? copy.emptyValue : copy.formatDate(key);
  }

  if (field.type === "single-select") {
    const value = primitiveText(raw);
    return value === null ? copy.emptyValue : optionLabel(field, value);
  }

  if (field.type === "number") {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return String(raw);
    }
    if (typeof raw === "string" && raw.trim() !== "") {
      return raw;
    }
    return copy.emptyValue;
  }

  const value = primitiveText(raw);
  return value === null || value.trim() === "" ? copy.emptyValue : value;
};
