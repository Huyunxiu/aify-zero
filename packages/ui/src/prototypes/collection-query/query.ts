import type { IconComponent } from "@workspace/ui/icons";

export type CollectionFieldType =
  | "text"
  | "single-select"
  | "multi-select"
  | "boolean"
  | "date"
  | "number";

export type CollectionFieldOption = {
  readonly value: string;
  readonly label: string;
  readonly icon?: IconComponent;
  readonly iconClassName?: string;
};

export type OperatorId =
  | "contains"
  | "doesNotContain"
  | "is"
  | "isNot"
  | "isAnyOf"
  | "isNoneOf"
  | "containsAnyOf"
  | "containsAllOf"
  | "containsNoneOf"
  | "isTrue"
  | "isFalse"
  | "equals"
  | "notEquals"
  | "greaterThan"
  | "greaterThanOrEqual"
  | "lessThan"
  | "lessThanOrEqual"
  | "between"
  | "before"
  | "after"
  | "on"
  | "isEmpty"
  | "isNotEmpty";

export type CollectionField<T> = {
  readonly id: string;
  readonly label: string;
  readonly type: CollectionFieldType;
  readonly getValue: (item: T) => unknown;
  readonly options?: readonly CollectionFieldOption[];
  readonly icon?: IconComponent;
  readonly operators?: readonly OperatorId[];
  readonly sortable?: boolean;
};

export type FilterCondition = {
  readonly id: string;
  readonly fieldId: string;
  readonly operator: OperatorId;
  readonly values: readonly string[];
};

export type FilterGroup = {
  readonly match: "all" | "any";
  readonly children: readonly FilterNode[];
};

export type FilterNode = FilterCondition | FilterGroup;

export type FilterDraft = {
  readonly fieldId: string | null;
  readonly operator: OperatorId | null;
  readonly values: readonly string[];
};

export type SortDirection = "asc" | "desc";

export type SortRule = {
  readonly fieldId: string;
  readonly direction: SortDirection;
};

export type CollectionQuery = {
  readonly filters: FilterGroup;
  readonly sort: readonly SortRule[];
};

export type OperatorValueKind = "none" | "text" | "number" | "date" | "option";

export const DEFAULT_OPERATORS: Record<
  CollectionFieldType,
  readonly OperatorId[]
> = {
  text: ["contains", "doesNotContain", "is", "isNot", "isEmpty", "isNotEmpty"],
  "single-select": ["isAnyOf", "isNoneOf", "isEmpty", "isNotEmpty"],
  "multi-select": [
    "containsAnyOf",
    "containsAllOf",
    "containsNoneOf",
    "isEmpty",
    "isNotEmpty",
  ],
  boolean: ["isTrue", "isFalse"],
  number: [
    "equals",
    "notEquals",
    "greaterThan",
    "greaterThanOrEqual",
    "lessThan",
    "lessThanOrEqual",
    "between",
    "isEmpty",
    "isNotEmpty",
  ],
  date: ["before", "after", "on", "between", "isEmpty", "isNotEmpty"],
};

const VALUE_OPERATORS: ReadonlySet<OperatorId> = new Set([
  "contains",
  "doesNotContain",
  "is",
  "isNot",
  "equals",
  "notEquals",
  "greaterThan",
  "greaterThanOrEqual",
  "lessThan",
  "lessThanOrEqual",
  "before",
  "after",
  "on",
]);

const OPTION_OPERATORS: ReadonlySet<OperatorId> = new Set([
  "isAnyOf",
  "isNoneOf",
  "containsAnyOf",
  "containsAllOf",
  "containsNoneOf",
]);

const EMPTY_OPERATORS: ReadonlySet<OperatorId> = new Set([
  "isEmpty",
  "isNotEmpty",
  "isTrue",
  "isFalse",
]);

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

export const isFilterGroup = (node: FilterNode): node is FilterGroup =>
  "children" in node;

export const createEmptyFilterGroup = (): FilterGroup => ({
  match: "all",
  children: [],
});

export const fieldOperators = <T>(
  field: CollectionField<T>
): readonly OperatorId[] =>
  field.operators === undefined
    ? DEFAULT_OPERATORS[field.type]
    : field.operators;

export const isFieldSortable = <T>(field: CollectionField<T>): boolean =>
  field.sortable ?? field.type !== "multi-select";

export const operatorValueKind = (
  fieldType: CollectionFieldType,
  operator: OperatorId
): OperatorValueKind => {
  if (EMPTY_OPERATORS.has(operator)) {
    return "none";
  }

  if (OPTION_OPERATORS.has(operator)) {
    return "option";
  }

  if (operator === "between") {
    return fieldType === "number" ? "number" : "date";
  }

  if (VALUE_OPERATORS.has(operator)) {
    if (fieldType === "number") {
      return "number";
    }
    if (fieldType === "date") {
      return "date";
    }
    return "text";
  }

  return "none";
};

export const operatorValueCount = (operator: OperatorId): 0 | 1 | 2 => {
  if (EMPTY_OPERATORS.has(operator)) {
    return 0;
  }

  return operator === "between" ? 2 : 1;
};

export const filterGroupConditions = (
  group: FilterGroup
): readonly FilterCondition[] => {
  const conditions: FilterCondition[] = [];

  const collect = (node: FilterNode): void => {
    if (isFilterGroup(node)) {
      for (const child of node.children) {
        collect(child);
      }
      return;
    }
    conditions.push(node);
  };

  for (const child of group.children) {
    collect(child);
  }

  return conditions;
};

export const appendFilterCondition = (
  group: FilterGroup,
  condition: FilterCondition
): FilterGroup => ({
  ...group,
  children: [...group.children, condition],
});

export const replaceFilterCondition = (
  group: FilterGroup,
  condition: FilterCondition
): FilterGroup => {
  const replace = (node: FilterNode): FilterNode => {
    if (isFilterGroup(node)) {
      return {
        ...node,
        children: node.children.map(replace),
      };
    }
    return node.id === condition.id ? condition : node;
  };

  return replace(group) as FilterGroup;
};

export const removeFilterCondition = (
  group: FilterGroup,
  conditionId: string
): FilterGroup => {
  const remove = (node: FilterNode): FilterNode | null => {
    if (isFilterGroup(node)) {
      return {
        ...node,
        children: node.children
          .map(remove)
          .filter((child): child is FilterNode => child !== null),
      };
    }
    return node.id === conditionId ? null : node;
  };

  return remove(group) as FilterGroup;
};

let fallbackSequence = 0;

const fallbackId = (): string => {
  fallbackSequence += 1;
  return `filter-${Date.now()}-${fallbackSequence}`;
};

export const createFilterConditionId = (): string => {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return fallbackId();
};

const isIsoDate = (value: string): boolean => {
  const match = ISO_DATE_PATTERN.exec(value);
  if (match === null) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);

  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
};

const isNumberValue = (value: string): boolean =>
  value.trim() !== "" && Number.isFinite(Number(value));

const isCompleteValue = <T>(
  field: CollectionField<T>,
  operator: OperatorId,
  values: readonly string[]
): boolean => {
  const kind = operatorValueKind(field.type, operator);
  const expected = operatorValueCount(operator);

  if (kind === "none") {
    return true;
  }

  if (kind === "text") {
    return values.length === expected && values[0]?.trim() !== "";
  }

  if (kind === "number") {
    const [first = "", second = ""] = values;
    return (
      values.length === expected &&
      values.every(isNumberValue) &&
      (expected < 2 || Number(first) <= Number(second))
    );
  }

  if (kind === "date") {
    const [first = "", second = ""] = values;
    return (
      values.length === expected &&
      values.every(isIsoDate) &&
      (expected < 2 || first <= second)
    );
  }

  const optionValues = new Set(field.options?.map((option) => option.value));

  return values.length > 0 && values.every((value) => optionValues.has(value));
};

export const isConditionComplete = <T>(
  field: CollectionField<T>,
  operator: OperatorId,
  values: readonly string[]
): boolean => {
  if (!fieldOperators(field).includes(operator)) {
    return false;
  }

  return isCompleteValue(field, operator, values);
};

const isRangeInvalid = <T>(
  field: CollectionField<T>,
  operator: OperatorId,
  values: readonly string[]
): boolean => {
  const kind = operatorValueKind(field.type, operator);

  if (operator !== "between" || values.length !== 2) {
    return false;
  }

  const [first = "", second = ""] = values;

  if (kind === "number") {
    return (
      isNumberValue(first) &&
      isNumberValue(second) &&
      Number(first) > Number(second)
    );
  }

  if (kind === "date") {
    return isIsoDate(first) && isIsoDate(second) && first > second;
  }

  return false;
};

export const getConditionRangeError = <T>(
  field: CollectionField<T>,
  operator: OperatorId,
  values: readonly string[]
): boolean => isRangeInvalid(field, operator, values);

const hasValue = (value: unknown): boolean => {
  if (value === null || value === undefined) {
    return false;
  }

  if (typeof value === "string") {
    return value.trim() !== "";
  }

  if (Array.isArray(value)) {
    return value.length > 0;
  }

  if (typeof value === "number") {
    return Number.isFinite(value);
  }

  if (value instanceof Date) {
    return !Number.isNaN(value.getTime());
  }

  return true;
};

export const dateKey = (value: unknown): string | null => {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return null;
    }
    const year = String(value.getFullYear()).padStart(4, "0");
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  if (typeof value === "string") {
    const key = value.slice(0, 10);
    return isIsoDate(key) ? key : null;
  }

  return null;
};

export const primitiveText = (value: unknown): string | null => {
  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return null;
};

const matchesCondition = <T>(
  field: CollectionField<T>,
  condition: FilterCondition,
  item: T
): boolean => {
  const raw = field.getValue(item);
  const { operator } = condition;
  const [first = "", second = ""] = condition.values;

  if (operator === "isEmpty") {
    return !hasValue(raw);
  }

  if (operator === "isNotEmpty") {
    return hasValue(raw);
  }

  if (!hasValue(raw)) {
    return false;
  }

  if (field.type === "text") {
    const text = (primitiveText(raw) ?? "").toLocaleLowerCase();
    const needle = first.toLocaleLowerCase();

    if (operator === "contains") {
      return text.includes(needle);
    }
    if (operator === "doesNotContain") {
      return !text.includes(needle);
    }
    if (operator === "is") {
      return text === needle;
    }
    if (operator === "isNot") {
      return text !== needle;
    }
    return false;
  }

  if (field.type === "single-select") {
    const value = primitiveText(raw);
    if (value === null) {
      return false;
    }
    if (operator === "isAnyOf") {
      return condition.values.includes(value);
    }
    if (operator === "isNoneOf") {
      return !condition.values.includes(value);
    }
    return false;
  }

  if (field.type === "multi-select") {
    const rawValues = Array.isArray(raw) ? raw : [raw];
    const values = new Set(
      rawValues
        .map((value) => primitiveText(value))
        .filter((value): value is string => value !== null)
    );

    if (operator === "containsAnyOf") {
      return condition.values.some((value) => values.has(value));
    }
    if (operator === "containsAllOf") {
      return condition.values.every((value) => values.has(value));
    }
    if (operator === "containsNoneOf") {
      return condition.values.every((value) => !values.has(value));
    }
    return false;
  }

  if (field.type === "boolean") {
    if (operator === "isTrue") {
      return raw === true;
    }
    if (operator === "isFalse") {
      return raw === false;
    }
    return false;
  }

  if (field.type === "number") {
    const value = Number(raw);

    if (operator === "equals") {
      return value === Number(first);
    }
    if (operator === "notEquals") {
      return value !== Number(first);
    }
    if (operator === "greaterThan") {
      return value > Number(first);
    }
    if (operator === "greaterThanOrEqual") {
      return value >= Number(first);
    }
    if (operator === "lessThan") {
      return value < Number(first);
    }
    if (operator === "lessThanOrEqual") {
      return value <= Number(first);
    }
    if (operator === "between") {
      return value >= Number(first) && value <= Number(second);
    }
    return false;
  }

  if (field.type === "date") {
    const value = dateKey(raw);

    if (value === null) {
      return false;
    }
    if (operator === "before") {
      return value < first;
    }
    if (operator === "after") {
      return value > first;
    }
    if (operator === "on") {
      return value === first;
    }
    if (operator === "between") {
      return value >= first && value <= second;
    }
    return false;
  }

  return false;
};

const isConditionUsable = <T>(
  field: CollectionField<T>,
  condition: FilterCondition
): boolean => isConditionComplete(field, condition.operator, condition.values);

const matchesNode = <T>(
  node: FilterNode,
  item: T,
  fields: ReadonlyMap<string, CollectionField<T>>
): boolean | undefined => {
  if (isFilterGroup(node)) {
    const results = node.children
      .map((child) => matchesNode(child, item, fields))
      .filter((result): result is boolean => result !== undefined);

    if (results.length === 0) {
      return undefined;
    }

    return node.match === "all"
      ? results.every(Boolean)
      : results.some(Boolean);
  }

  const field = fields.get(node.fieldId);
  if (field === undefined || !isConditionUsable(field, node)) {
    return undefined;
  }

  return matchesCondition(field, node, item);
};

export const filterItems = <T>(
  items: readonly T[],
  filters: FilterGroup,
  fields: readonly CollectionField<T>[]
): T[] => {
  const fieldMap = new Map(fields.map((field) => [field.id, field]));
  return items.filter((item) => matchesNode(filters, item, fieldMap) ?? true);
};

const compareText = (left: string, right: string, collator: Intl.Collator) =>
  collator.compare(left, right);

const sortValue = <T>(
  field: CollectionField<T>,
  raw: unknown
): string | number | boolean | null => {
  if (field.type === "text") {
    const value = primitiveText(raw);
    return value !== null && value.trim() !== "" ? value : null;
  }

  if (field.type === "single-select") {
    const value = primitiveText(raw);
    if (value === null || value === "") {
      return null;
    }

    const index = field.options?.findIndex((option) => option.value === value);
    return index === undefined || index < 0 ? value : index;
  }

  if (field.type === "boolean") {
    return typeof raw === "boolean" ? raw : null;
  }

  if (field.type === "number") {
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  }

  if (field.type === "date") {
    return dateKey(raw);
  }

  return null;
};

const compareNonNull = <T>(
  field: CollectionField<T>,
  left: string | number | boolean,
  right: string | number | boolean,
  collator: Intl.Collator
): number => {
  if (field.type === "text") {
    return compareText(String(left), String(right), collator);
  }

  if (field.type === "date") {
    return compareText(String(left), String(right), collator);
  }

  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
};

const compareForRule = <T>(
  field: CollectionField<T>,
  leftRaw: unknown,
  rightRaw: unknown,
  collator: Intl.Collator,
  direction: SortDirection
): number => {
  const left = sortValue(field, leftRaw);
  const right = sortValue(field, rightRaw);

  if (left === null && right === null) {
    return 0;
  }
  if (left === null) {
    return 1;
  }
  if (right === null) {
    return -1;
  }

  const compared = compareNonNull(field, left, right, collator);

  return direction === "asc" ? compared : -compared;
};

export const sortItems = <T>(
  items: readonly T[],
  rules: readonly SortRule[],
  fields: readonly CollectionField<T>[],
  locale?: string
): T[] => {
  const fieldMap = new Map(fields.map((field) => [field.id, field]));
  const validRules = rules
    .map((rule) => {
      const field = fieldMap.get(rule.fieldId);
      return field === undefined || !isFieldSortable(field)
        ? null
        : { direction: rule.direction, field };
    })
    .filter(
      (rule): rule is { direction: SortDirection; field: CollectionField<T> } =>
        rule !== null
    );

  if (validRules.length === 0) {
    return [...items];
  }

  const collator = new Intl.Collator(locale, {
    numeric: true,
    sensitivity: "base",
  });

  return [...items]
    .map((item, index) => ({ index, item }))
    .toSorted((left, right) => {
      for (const rule of validRules) {
        const compared = compareForRule(
          rule.field,
          rule.field.getValue(left.item),
          rule.field.getValue(right.item),
          collator,
          rule.direction
        );

        if (compared !== 0) {
          return compared;
        }
      }

      return left.index - right.index;
    })
    .map((entry) => entry.item);
};

export const applyCollectionQuery = <T>(
  items: readonly T[],
  query: CollectionQuery,
  fields: readonly CollectionField<T>[],
  locale?: string
): T[] =>
  sortItems(
    filterItems(items, query.filters, fields),
    query.sort,
    fields,
    locale
  );
