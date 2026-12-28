import type { IconComponent } from "@workspace/ui/icons";
import type { ReactNode } from "react";

export type FilterOperator = "is" | "isNot";

export type FilterOption = {
  value: string;
  label: string;
  icon?: IconComponent;
  avatar?: ReactNode;
};

export type FilterField = {
  id: string;
  label: string;
  icon?: IconComponent;
  /** Whether several values can be selected. Defaults to true. */
  multiple?: boolean;
  options: readonly FilterOption[];
};

export type FilterCondition = {
  fieldId: string;
  operator: FilterOperator;
  values: string[];
};

export function findFilterField(
  fields: readonly FilterField[],
  fieldId: string
): FilterField | undefined {
  return fields.find((field) => field.id === fieldId);
}

export function filterFieldIsMultiple(field: FilterField): boolean {
  return field.multiple ?? true;
}

function normalizeFilterValues(
  field: FilterField,
  values: readonly string[]
): string[] {
  const allowed = new Set(field.options.map((option) => option.value));
  const seen = new Set<string>();
  const next: string[] = [];

  for (const value of values) {
    if (allowed.has(value) && !seen.has(value)) {
      seen.add(value);
      next.push(value);
    }
  }

  return filterFieldIsMultiple(field) ? next : next.slice(0, 1);
}

export function normalizeFilterConditions(
  fields: readonly FilterField[],
  conditions: readonly FilterCondition[]
): FilterCondition[] {
  const seenFields = new Set<string>();
  const next: FilterCondition[] = [];

  for (const condition of conditions) {
    const field = findFilterField(fields, condition.fieldId);
    if (field === undefined || seenFields.has(field.id)) {
      continue;
    }

    const values = normalizeFilterValues(field, condition.values);
    if (values.length === 0) {
      continue;
    }

    seenFields.add(field.id);
    next.push({
      fieldId: field.id,
      operator: condition.operator === "isNot" ? "isNot" : "is",
      values,
    });
  }

  return next;
}

export function updateFilterCondition(
  fields: readonly FilterField[],
  conditions: readonly FilterCondition[],
  fieldId: string,
  values: readonly string[],
  operator?: FilterOperator
): FilterCondition[] {
  const current = normalizeFilterConditions(fields, conditions);
  const field = findFilterField(fields, fieldId);
  if (field === undefined) {
    return current;
  }

  const nextValues = normalizeFilterValues(field, values);
  const index = current.findIndex((condition) => condition.fieldId === fieldId);
  if (nextValues.length === 0) {
    return current.filter((condition) => condition.fieldId !== fieldId);
  }

  const nextOperator = operator ?? current[index]?.operator ?? "is";
  const nextCondition: FilterCondition = {
    fieldId,
    operator: nextOperator,
    values: nextValues,
  };

  if (index === -1) {
    return [...current, nextCondition];
  }

  return current.map((condition, conditionIndex) =>
    conditionIndex === index ? nextCondition : condition
  );
}

export function updateFilterOperator(
  fields: readonly FilterField[],
  conditions: readonly FilterCondition[],
  fieldId: string,
  operator: FilterOperator
): FilterCondition[] {
  const current = normalizeFilterConditions(fields, conditions);
  const field = findFilterField(fields, fieldId);
  if (field === undefined) {
    return current;
  }

  return current.map((condition) =>
    condition.fieldId === fieldId ? { ...condition, operator } : condition
  );
}

export function removeFilterCondition(
  fields: readonly FilterField[],
  conditions: readonly FilterCondition[],
  fieldId: string
): FilterCondition[] {
  return normalizeFilterConditions(fields, conditions).filter(
    (condition) => condition.fieldId !== fieldId
  );
}
