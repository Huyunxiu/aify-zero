import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, test, vi } from "vitest";

import {
  Filter,
  FilterBar,
  FilterTrigger,
} from "../src/blocks/filter-bar/filter-bar";
import {
  normalizeFilterConditions,
  removeFilterCondition,
  updateFilterCondition,
  updateFilterOperator,
} from "../src/blocks/filter-bar/types";
import type {
  FilterCondition,
  FilterField,
} from "../src/blocks/filter-bar/types";
import { i18n } from "../src/i18n";

const FIELDS: FilterField[] = [
  {
    id: "status",
    label: "Status",
    options: [
      { value: "todo", label: "Todo" },
      { value: "done", label: "Done" },
    ],
  },
  {
    id: "priority",
    label: "Priority",
    multiple: false,
    options: [
      { value: "high", label: "High" },
      { value: "low", label: "Low" },
    ],
  },
  {
    id: "assignee",
    label: "Assignee",
    options: [
      { value: "ana", label: "Ana" },
      { value: "bo", label: "Bo" },
    ],
  },
];

describe("filter conditions", () => {
  test("keeps one condition per field and drops invalid values", () => {
    expect(
      normalizeFilterConditions(FIELDS, [
        {
          fieldId: "status",
          operator: "is",
          values: ["done", "todo", "done", "missing"],
        },
        { fieldId: "status", operator: "isNot", values: ["todo"] },
        {
          fieldId: "priority",
          operator: "isNot",
          values: ["high", "low"],
        },
        { fieldId: "unknown", operator: "is", values: ["value"] },
        { fieldId: "assignee", operator: "is", values: [] },
      ])
    ).toStrictEqual([
      { fieldId: "status", operator: "is", values: ["done", "todo"] },
      { fieldId: "priority", operator: "isNot", values: ["high"] },
    ]);
  });

  test("edits, adds, and removes conditions in place", () => {
    const initial = [
      { fieldId: "status", operator: "isNot" as const, values: ["todo"] },
      { fieldId: "priority", operator: "is" as const, values: ["high"] },
    ];

    const edited = updateFilterCondition(FIELDS, initial, "status", [
      "done",
      "todo",
    ]);
    expect(edited).toStrictEqual([
      {
        fieldId: "status",
        operator: "isNot",
        values: ["done", "todo"],
      },
      { fieldId: "priority", operator: "is", values: ["high"] },
    ]);

    const added = updateFilterCondition(FIELDS, edited, "assignee", ["ana"]);
    expect(added).toStrictEqual([
      {
        fieldId: "status",
        operator: "isNot",
        values: ["done", "todo"],
      },
      { fieldId: "priority", operator: "is", values: ["high"] },
      { fieldId: "assignee", operator: "is", values: ["ana"] },
    ]);

    expect(updateFilterCondition(FIELDS, added, "status", [])).toStrictEqual([
      { fieldId: "priority", operator: "is", values: ["high"] },
      { fieldId: "assignee", operator: "is", values: ["ana"] },
    ]);
  });

  test("preserves values when the operator changes and removes one condition", () => {
    const current = [
      { fieldId: "status", operator: "is" as const, values: ["todo", "done"] },
      { fieldId: "priority", operator: "is" as const, values: ["low"] },
    ];

    expect(
      updateFilterOperator(FIELDS, current, "status", "isNot")
    ).toStrictEqual([
      {
        fieldId: "status",
        operator: "isNot",
        values: ["todo", "done"],
      },
      { fieldId: "priority", operator: "is", values: ["low"] },
    ]);
    expect(removeFilterCondition(FIELDS, current, "status")).toStrictEqual([
      { fieldId: "priority", operator: "is", values: ["low"] },
    ]);
  });
});

describe("FilterBar rendering", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en-US");
  });

  test("renders active chips and a multi-value summary", () => {
    const html = renderToStaticMarkup(
      <Filter
        fields={FIELDS}
        onValueChange={vi.fn<(value: FilterCondition[]) => void>()}
        value={[
          {
            fieldId: "status",
            operator: "is",
            values: ["todo", "done"],
          },
          { fieldId: "priority", operator: "isNot", values: ["high"] },
        ]}
      >
        <FilterBar />
      </Filter>
    );

    expect(html).toContain('aria-label="Active filters"');
    expect(html).toContain("Status");
    expect(html).toContain("is any of");
    expect(html).toContain("Todo");
    expect(html).toContain("+1");
  });

  test("renders operator text and chip actions", () => {
    const html = renderToStaticMarkup(
      <Filter
        fields={FIELDS}
        onValueChange={vi.fn<(value: FilterCondition[]) => void>()}
        value={[
          {
            fieldId: "status",
            operator: "is",
            values: ["todo", "done"],
          },
          { fieldId: "priority", operator: "isNot", values: ["high"] },
        ]}
      >
        <FilterBar />
      </Filter>
    );

    expect(html).toContain("Priority");
    expect(html).toContain("is not");
    expect(html).toContain("High");
    expect(html).toContain("Clear");
    expect(html).toContain('aria-label="Remove Status filter"');
  });

  test("hides the bar when no visible condition remains", () => {
    const html = renderToStaticMarkup(
      <Filter
        fields={FIELDS}
        onValueChange={vi.fn<(value: FilterCondition[]) => void>()}
        value={[
          { fieldId: "status", operator: "is", values: [] },
          { fieldId: "unknown", operator: "is", values: ["value"] },
        ]}
      >
        <FilterBar />
      </Filter>
    );

    expect(html).toBe("");
  });

  test("keeps the trigger label stable when filters are active", () => {
    const empty = renderToStaticMarkup(
      <Filter
        fields={FIELDS}
        onValueChange={vi.fn<(value: FilterCondition[]) => void>()}
        value={[]}
      >
        <FilterTrigger />
      </Filter>
    );
    const active = renderToStaticMarkup(
      <Filter
        fields={FIELDS}
        onValueChange={vi.fn<(value: FilterCondition[]) => void>()}
        value={[{ fieldId: "priority", operator: "is", values: ["high"] }]}
      >
        <FilterTrigger />
      </Filter>
    );

    expect(empty).toContain("Filter");
    expect(active).toContain("Filter");
    expect(active).not.toContain("Add another filter");
  });
});
