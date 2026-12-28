import { describe, expect, test } from "vitest";

import { FIELDS, ITEMS } from "../src/prototypes/collection-query/fixture";
import type { CollectionItem } from "../src/prototypes/collection-query/fixture";
import {
  DEFAULT_OPERATORS,
  appendFilterCondition,
  applyCollectionQuery,
  createEmptyFilterGroup,
  fieldOperators,
  filterGroupConditions,
  filterItems,
  getConditionRangeError,
  isConditionComplete,
  isFieldSortable,
  operatorValueKind,
  removeFilterCondition,
  replaceFilterCondition,
  sortItems,
} from "../src/prototypes/collection-query/query";
import type {
  CollectionField,
  FilterCondition,
  FilterGroup,
  OperatorId,
} from "../src/prototypes/collection-query/query";

const field = (id: string): CollectionField<CollectionItem> => {
  const found = FIELDS.find((candidate) => candidate.id === id);
  if (found === undefined) {
    throw new Error(`Missing field ${id}`);
  }
  return found;
};

const condition = (
  fieldId: string,
  operator: OperatorId,
  values: readonly string[],
  id = `${fieldId}-${operator}-${values.join(",")}`
): FilterCondition => ({
  fieldId,
  id,
  operator,
  values,
});

const allGroup = (...children: FilterGroup["children"]): FilterGroup => ({
  children,
  match: "all",
});

const ids = (items: readonly CollectionItem[]): string[] =>
  items.map((item) => item.id);

const filteredIds = (filters: FilterGroup): string[] =>
  ids(filterItems(ITEMS, filters, FIELDS));

describe("collection query fields and operators", () => {
  test("uses type defaults and allows a field to reduce operators", () => {
    expect(fieldOperators(field("status"))).toStrictEqual(
      DEFAULT_OPERATORS["single-select"]
    );

    const reduced = {
      ...field("title"),
      operators: ["contains"] as const,
    };
    expect(fieldOperators(reduced)).toStrictEqual(["contains"]);
    expect(
      isConditionComplete(reduced, "is", ["Design token audit"])
    ).toBeFalsy();
  });

  test("maps text and typed comparison operators", () => {
    expect(operatorValueKind("text", "contains")).toBe("text");
    expect(operatorValueKind("number", "between")).toBe("number");
    expect(operatorValueKind("date", "between")).toBe("date");
  });

  test("maps option and no-value operators", () => {
    expect(operatorValueKind("single-select", "isAnyOf")).toBe("option");
    expect(operatorValueKind("boolean", "isTrue")).toBe("none");
    expect(operatorValueKind("multi-select", "isEmpty")).toBe("none");
  });

  test("sorts scalar fields unless the field opts out", () => {
    expect(isFieldSortable(field("title"))).toBeTruthy();
    expect(isFieldSortable(field("status"))).toBeTruthy();
    expect(isFieldSortable(field("labels"))).toBeFalsy();
  });

  test("accepts complete conditions", () => {
    expect(
      isConditionComplete(field("title"), "contains", ["design"])
    ).toBeTruthy();
    expect(
      isConditionComplete(field("status"), "isAnyOf", ["done"])
    ).toBeTruthy();
    expect(isConditionComplete(field("archived"), "isTrue", [])).toBeTruthy();
    expect(isConditionComplete(field("title"), "isEmpty", [])).toBeTruthy();
    expect(
      isConditionComplete(field("estimate"), "between", ["5", "10"])
    ).toBeTruthy();
  });

  test("rejects missing or invalid condition values", () => {
    expect(isConditionComplete(field("title"), "contains", [])).toBeFalsy();
    expect(isConditionComplete(field("status"), "isAnyOf", [])).toBeFalsy();
    expect(
      isConditionComplete(field("status"), "isAnyOf", ["not-a-status"])
    ).toBeFalsy();
    expect(
      isConditionComplete(field("estimate"), "between", ["10", "5"])
    ).toBeFalsy();
    expect(
      isConditionComplete(field("dueDate"), "before", ["not-a-date"])
    ).toBeFalsy();
  });

  test("reports an inverted range separately from an incomplete one", () => {
    expect(
      getConditionRangeError(field("estimate"), "between", ["10", "5"])
    ).toBeTruthy();
    expect(
      getConditionRangeError(field("estimate"), "between", ["5", "10"])
    ).toBeFalsy();
    expect(
      getConditionRangeError(field("dueDate"), "before", ["2027-10-10"])
    ).toBeFalsy();
  });
});

describe("collection query filtering", () => {
  test("matches text with contains, is, and emptiness", () => {
    expect(
      filteredIds(allGroup(condition("title", "contains", ["MIGRATION"])))
    ).toStrictEqual(["item-08"]);
    expect(
      filteredIds(allGroup(condition("title", "is", ["Design token audit"])))
    ).toStrictEqual(["item-01"]);
    expect(
      filteredIds(allGroup(condition("title", "isEmpty", [])))
    ).toStrictEqual([]);
  });

  test("matches single-select values", () => {
    expect(
      filteredIds(allGroup(condition("status", "isAnyOf", ["todo", "done"])))
    ).toStrictEqual([
      "item-03",
      "item-04",
      "item-05",
      "item-07",
      "item-08",
      "item-10",
      "item-12",
      "item-13",
    ]);
    expect(
      filteredIds(allGroup(condition("assignee", "isEmpty", [])))
    ).toStrictEqual(["item-03", "item-07", "item-13"]);
    expect(
      filterItems(
        ITEMS,
        allGroup(condition("assignee", "isNotEmpty", [])),
        FIELDS
      )
    ).toHaveLength(11);
  });

  test("matches multi-select values", () => {
    expect(
      filteredIds(
        allGroup(condition("labels", "containsAllOf", ["design", "frontend"]))
      )
    ).toStrictEqual(["item-01", "item-08", "item-11"]);
    expect(
      filteredIds(allGroup(condition("labels", "containsAnyOf", ["research"])))
    ).toStrictEqual(["item-05", "item-09", "item-13"]);
    expect(
      filterItems(
        ITEMS,
        allGroup(condition("labels", "containsNoneOf", ["backend"])),
        FIELDS
      )
    ).toHaveLength(9);
    expect(
      filteredIds(allGroup(condition("labels", "isEmpty", [])))
    ).toStrictEqual(["item-07"]);
  });

  test("matches boolean and number comparisons", () => {
    expect(
      filteredIds(allGroup(condition("archived", "isTrue", [])))
    ).toStrictEqual(["item-07", "item-12"]);
    expect(
      filterItems(ITEMS, allGroup(condition("archived", "isFalse", [])), FIELDS)
    ).toHaveLength(12);
    expect(
      filteredIds(allGroup(condition("estimate", "greaterThan", ["5"])))
    ).toStrictEqual(["item-02", "item-06", "item-09"]);
    expect(
      filteredIds(allGroup(condition("estimate", "between", ["5", "8"])))
    ).toStrictEqual([
      "item-01",
      "item-02",
      "item-05",
      "item-09",
      "item-12",
      "item-13",
    ]);
    expect(
      filteredIds(allGroup(condition("estimate", "isEmpty", [])))
    ).toStrictEqual(["item-08", "item-14"]);
  });

  test("matches date comparisons in calendar order", () => {
    expect(
      filteredIds(allGroup(condition("dueDate", "before", ["2027-01-10"])))
    ).toStrictEqual(["item-02", "item-07"]);
    expect(
      filteredIds(allGroup(condition("dueDate", "after", ["2027-02-01"])))
    ).toStrictEqual(["item-03", "item-06", "item-10", "item-13"]);
    expect(
      filteredIds(allGroup(condition("dueDate", "on", ["2027-01-18"])))
    ).toStrictEqual(["item-14"]);
    expect(
      filteredIds(
        allGroup(condition("dueDate", "between", ["2027-01-10", "2027-01-31"]))
      )
    ).toStrictEqual(["item-01", "item-05", "item-09", "item-11", "item-14"]);
    expect(
      filteredIds(allGroup(condition("dueDate", "isEmpty", [])))
    ).toStrictEqual(["item-04", "item-08", "item-12"]);
  });

  test("combines conditions with all and any groups recursively", () => {
    expect(
      filteredIds(
        allGroup(
          condition("status", "isAnyOf", ["in-progress"]),
          condition("priority", "isAnyOf", ["high"])
        )
      )
    ).toStrictEqual(["item-01", "item-06"]);

    const nested = allGroup(
      {
        children: [
          condition("status", "isAnyOf", ["done"]),
          condition("status", "isAnyOf", ["in-progress"]),
        ],
        match: "any",
      },
      condition("archived", "isTrue", [])
    );

    expect(filteredIds(nested)).toStrictEqual(["item-07", "item-12"]);
  });

  test("ignores incomplete or unusable conditions", () => {
    expect(
      filterItems(ITEMS, allGroup(condition("title", "contains", [])), FIELDS)
    ).toHaveLength(ITEMS.length);
    expect(
      filterItems(
        ITEMS,
        allGroup(condition("status", "isAnyOf", ["not-a-status"])),
        FIELDS
      )
    ).toHaveLength(ITEMS.length);
    expect(
      filterItems(
        ITEMS,
        allGroup(condition("estimate", "between", ["10", "5"])),
        FIELDS
      )
    ).toHaveLength(ITEMS.length);
  });
});

describe("collection query sorting", () => {
  test("keeps input order without a usable rule", () => {
    expect(sortItems(ITEMS, [], FIELDS)).toStrictEqual([...ITEMS]);
    expect(
      sortItems(ITEMS, [{ direction: "asc", fieldId: "labels" }], FIELDS)
    ).toStrictEqual([...ITEMS]);
    expect(
      sortItems(ITEMS, [{ direction: "asc", fieldId: "missing" }], FIELDS)
    ).toStrictEqual([...ITEMS]);
  });

  test("sorts single-select fields by option order", () => {
    const sorted = sortItems(
      ITEMS,
      [{ direction: "asc", fieldId: "priority" }],
      FIELDS
    );

    expect(sorted.slice(0, 4).map((item) => item.id)).toStrictEqual([
      "item-04",
      "item-07",
      "item-10",
      "item-12",
    ]);
    expect(sorted.slice(-2).map((item) => item.id)).toStrictEqual([
      "item-02",
      "item-09",
    ]);
  });

  test("puts missing values last in both directions", () => {
    const sorted = sortItems(
      ITEMS,
      [{ direction: "desc", fieldId: "estimate" }],
      FIELDS
    );

    expect(ids(sorted)).toStrictEqual([
      "item-06",
      "item-02",
      "item-09",
      "item-01",
      "item-05",
      "item-12",
      "item-13",
      "item-03",
      "item-11",
      "item-04",
      "item-10",
      "item-07",
      "item-08",
      "item-14",
    ]);
  });

  test("uses secondary rules and keeps input order for full ties", () => {
    const sorted = sortItems(
      ITEMS,
      [
        { direction: "asc", fieldId: "priority" },
        { direction: "desc", fieldId: "estimate" },
      ],
      FIELDS
    );

    expect(sorted.slice(0, 4).map((item) => item.id)).toStrictEqual([
      "item-12",
      "item-04",
      "item-10",
      "item-07",
    ]);
  });

  test("compares text with numeric collation", () => {
    type Row = { title: string };
    const rows: readonly Row[] = [
      { title: "Item 10" },
      { title: "Item 2" },
      { title: "item 1" },
    ];
    const fields: readonly CollectionField<Row>[] = [
      {
        getValue: (row) => row.title,
        id: "title",
        label: "Title",
        type: "text",
      },
    ];

    const sorted = sortItems(
      rows,
      [{ direction: "asc", fieldId: "title" }],
      fields
    );

    expect(sorted.map((row) => row.title)).toStrictEqual([
      "item 1",
      "Item 2",
      "Item 10",
    ]);
  });

  test("applies filters before sorting", () => {
    const result = applyCollectionQuery(
      ITEMS,
      {
        filters: allGroup(condition("status", "isAnyOf", ["in-progress"])),
        sort: [{ direction: "desc", fieldId: "estimate" }],
      },
      FIELDS
    );

    expect(ids(result)).toStrictEqual([
      "item-06",
      "item-09",
      "item-01",
      "item-14",
    ]);
  });
});

describe("collection query tree helpers", () => {
  test("lists, appends, replaces, and removes conditions", () => {
    const first = condition("title", "contains", ["design"], "first");
    const second = condition("status", "isAnyOf", ["done"], "second");
    const third = condition("estimate", "greaterThan", ["5"], "third");

    const afterAppend = appendFilterCondition(
      appendFilterCondition(createEmptyFilterGroup(), first),
      second
    );
    expect(
      filterGroupConditions(afterAppend).map((item) => item.id)
    ).toStrictEqual(["first", "second"]);

    const replaced = replaceFilterCondition(afterAppend, {
      ...first,
      values: ["migration"],
    });
    expect(filterGroupConditions(replaced)[0]?.values).toStrictEqual([
      "migration",
    ]);

    const withThird = appendFilterCondition(replaced, third);
    const removed = removeFilterCondition(withThird, "second");
    expect(filterGroupConditions(removed).map((item) => item.id)).toStrictEqual(
      ["first", "third"]
    );
  });

  test("updates and removes conditions inside nested groups", () => {
    const nested: FilterGroup = {
      children: [
        {
          children: [
            condition("status", "isAnyOf", ["done"], "nested"),
            condition("archived", "isTrue", [], "other"),
          ],
          match: "any",
        },
      ],
      match: "all",
    };

    const replaced = replaceFilterCondition(nested, {
      ...condition("status", "isAnyOf", ["todo"], "nested"),
    });
    expect(
      filterGroupConditions(replaced).map((item) => item.values)
    ).toStrictEqual([["todo"], []]);

    const removed = removeFilterCondition(replaced, "nested");
    expect(filterGroupConditions(removed).map((item) => item.id)).toStrictEqual(
      ["other"]
    );
  });
});
