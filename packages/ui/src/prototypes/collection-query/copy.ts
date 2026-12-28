import { useTranslation } from "react-i18next";

import type { OperatorId } from "./query";

export type CollectionCopy = {
  readonly itemsTitle: string;
  readonly itemCount: (shown: number, total: number) => string;
  readonly emptyValue: string;
  readonly yes: string;
  readonly no: string;
  readonly variantLabel: string;
  readonly toolbarVariant: string;
  readonly inlineVariant: string;
  readonly filter: string;
  readonly filterButtonLabel: (count: number) => string;
  readonly addFilter: string;
  readonly advancedFilter: string;
  readonly editFilter: string;
  readonly done: string;
  readonly back: string;
  readonly clearAll: string;
  readonly clearFilters: string;
  readonly searchFields: string;
  readonly searchOperators: string;
  readonly searchValues: string;
  readonly noFields: string;
  readonly noOperators: string;
  readonly noValues: string;
  readonly selected: string;
  readonly value: string;
  readonly from: string;
  readonly to: string;
  readonly addCondition: string;
  readonly updateCondition: string;
  readonly removeFilterLabel: (description: string) => string;
  readonly editFilterLabel: (description: string) => string;
  readonly condition: (
    field: string,
    operator: string,
    values: string
  ) => string;
  readonly betweenCondition: (
    field: string,
    first: string,
    second: string
  ) => string;
  readonly operatorLabels: Record<OperatorId, string>;
  readonly sort: string;
  readonly sortDefault: string;
  readonly sortFieldLabel: (field: string | null) => string;
  readonly sortBy: string;
  readonly sortOrder: string;
  readonly ascending: string;
  readonly descending: string;
  readonly sortDirectionLabel: (current: string, next: string) => string;
  readonly chooseDate: string;
  readonly previousMonth: string;
  readonly nextMonth: string;
  readonly invalidRange: string;
  readonly noMatches: string;
  readonly noItems: string;
  readonly formatDate: (iso: string) => string;
};

const formatDateWith = (language: string, iso: string): string => {
  const [year, month, day] = iso.split("-").map(Number);

  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day)
  ) {
    return iso;
  }

  return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(
    new Date(year, month - 1, day)
  );
};

const ENGLISH_OPERATORS: Record<OperatorId, string> = {
  contains: "contains",
  doesNotContain: "does not contain",
  is: "is",
  isNot: "is not",
  isAnyOf: "is any of",
  isNoneOf: "is none of",
  containsAnyOf: "contains any of",
  containsAllOf: "contains all of",
  containsNoneOf: "contains none of",
  isTrue: "is true",
  isFalse: "is false",
  equals: "=",
  notEquals: "≠",
  greaterThan: ">",
  greaterThanOrEqual: "≥",
  lessThan: "<",
  lessThanOrEqual: "≤",
  between: "is between",
  before: "is before",
  after: "is after",
  on: "is on",
  isEmpty: "is empty",
  isNotEmpty: "is not empty",
};

const CHINESE_OPERATORS: Record<OperatorId, string> = {
  contains: "包含",
  doesNotContain: "不包含",
  is: "是",
  isNot: "不是",
  isAnyOf: "属于以下任意值",
  isNoneOf: "不属于以下任意值",
  containsAnyOf: "包含以下任意值",
  containsAllOf: "包含以下所有值",
  containsNoneOf: "不包含以下任何值",
  isTrue: "为真",
  isFalse: "为假",
  equals: "=",
  notEquals: "≠",
  greaterThan: ">",
  greaterThanOrEqual: "≥",
  lessThan: "<",
  lessThanOrEqual: "≤",
  between: "介于",
  before: "早于",
  after: "晚于",
  on: "是",
  isEmpty: "为空",
  isNotEmpty: "不为空",
};

const ENGLISH: CollectionCopy = {
  itemsTitle: "Items",
  itemCount: (shown, total) => `${shown} of ${total} items`,
  emptyValue: "—",
  yes: "Yes",
  no: "No",
  variantLabel: "Prototype version",
  toolbarVariant: "Toolbar popover",
  inlineVariant: "Inline bar",
  filter: "Filter",
  filterButtonLabel: (count) => (count > 0 ? `Filter (${count})` : "Filter"),
  addFilter: "Add filter",
  advancedFilter: "Advanced filter",
  editFilter: "Edit filter",
  done: "Done",
  back: "Back",
  clearAll: "Clear all",
  clearFilters: "Clear filters",
  searchFields: "Search fields",
  searchOperators: "Search operators",
  searchValues: "Search values",
  noFields: "No fields found.",
  noOperators: "No operators found.",
  noValues: "No values found.",
  selected: "Selected",
  value: "Value",
  from: "From",
  to: "To",
  addCondition: "Add condition",
  updateCondition: "Update condition",
  removeFilterLabel: (description) => `Remove filter: ${description}`,
  editFilterLabel: (description) => `Edit filter: ${description}`,
  condition: (field, operator, values) =>
    [field, operator, values].filter((part) => part !== "").join(" "),
  betweenCondition: (field, first, second) =>
    `${field} is between ${first} and ${second}`,
  operatorLabels: ENGLISH_OPERATORS,
  sort: "Sort",
  sortDefault: "Default",
  sortFieldLabel: (field) => `Sort: ${field ?? "Default"}`,
  sortBy: "Sort by",
  sortOrder: "Order",
  ascending: "Ascending",
  descending: "Descending",
  sortDirectionLabel: (current, next) =>
    `Sort direction: ${current}. Change to ${next}.`,
  chooseDate: "Choose a date",
  previousMonth: "Previous month",
  nextMonth: "Next month",
  invalidRange: "The end value must not be less than the start value.",
  noMatches: "No items match these filters.",
  noItems: "No items.",
  formatDate: (iso) => formatDateWith("en-US", iso),
};

const CHINESE: CollectionCopy = {
  itemsTitle: "条目",
  itemCount: (shown, total) => `显示 ${shown} / ${total} 条`,
  emptyValue: "—",
  yes: "是",
  no: "否",
  variantLabel: "原型版本",
  toolbarVariant: "工具栏弹层",
  inlineVariant: "常驻过滤条",
  filter: "筛选",
  filterButtonLabel: (count) => (count > 0 ? `筛选（${count}）` : "筛选"),
  addFilter: "添加筛选",
  advancedFilter: "高级筛选",
  editFilter: "编辑筛选",
  done: "完成",
  back: "返回",
  clearAll: "清除全部",
  clearFilters: "清除筛选",
  searchFields: "搜索字段",
  searchOperators: "搜索运算符",
  searchValues: "搜索值",
  noFields: "没有找到字段。",
  noOperators: "没有找到运算符。",
  noValues: "没有找到值。",
  selected: "已选择",
  value: "值",
  from: "开始",
  to: "结束",
  addCondition: "添加条件",
  updateCondition: "更新条件",
  removeFilterLabel: (description) => `移除筛选：${description}`,
  editFilterLabel: (description) => `编辑筛选：${description}`,
  condition: (field, operator, values) =>
    [field, operator, values].filter((part) => part !== "").join(" "),
  betweenCondition: (field, first, second) =>
    `${field} 介于 ${first} 和 ${second} 之间`,
  operatorLabels: CHINESE_OPERATORS,
  sort: "排序",
  sortDefault: "默认",
  sortFieldLabel: (field) => `排序：${field ?? "默认"}`,
  sortBy: "排序字段",
  sortOrder: "排序方向",
  ascending: "升序",
  descending: "降序",
  sortDirectionLabel: (current, next) =>
    `排序方向：${current}。切换为${next}。`,
  chooseDate: "选择日期",
  previousMonth: "上个月",
  nextMonth: "下个月",
  invalidRange: "结束值不能小于开始值。",
  noMatches: "没有符合条件的条目。",
  noItems: "暂无条目。",
  formatDate: (iso) => formatDateWith("zh-CN", iso),
};

export const collectionCopy = (language: string): CollectionCopy =>
  language.toLowerCase().startsWith("zh") ? CHINESE : ENGLISH;

export const useCollectionCopy = (): CollectionCopy => {
  const { i18n } = useTranslation();
  return collectionCopy(i18n.language);
};
