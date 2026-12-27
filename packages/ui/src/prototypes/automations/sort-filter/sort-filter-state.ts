import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  automationStatus,
  createAutomationFacets,
  NO_PROJECT_FILTER,
} from "./sort-filter-data";
import type {
  AutomationFacets,
  AutomationStatus,
  SortFilterAutomation,
} from "./sort-filter-data";

export const SORT_FIELDS = ["nextRun", "lastRun", "name", "runs"] as const;
export type SortField = (typeof SORT_FIELDS)[number];

export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export type AutomationFilters = {
  readonly query: string;
  readonly statuses: readonly AutomationStatus[];
  readonly reviewOnly: boolean;
  readonly bots: readonly string[];
  readonly projects: readonly string[];
};

export type AutomationSort = {
  readonly field: SortField;
  readonly direction: SortDirection;
};

export type SortFilterState = {
  readonly filters: AutomationFilters;
  readonly sort: AutomationSort;
};

export const DEFAULT_SORT: AutomationSort = {
  field: "nextRun",
  direction: "asc",
};

const URL_KEY = "sf";

const emptyFilters = (): AutomationFilters => ({
  query: "",
  statuses: [],
  reviewOnly: false,
  bots: [],
  projects: [],
});

const emptyState = (): SortFilterState => ({
  filters: emptyFilters(),
  sort: DEFAULT_SORT,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isAutomationStatus = (value: unknown): value is AutomationStatus =>
  value === "enabled" || value === "paused" || value === "ended";

const isSortField = (value: unknown): value is SortField =>
  value === "nextRun" ||
  value === "lastRun" ||
  value === "name" ||
  value === "runs";

const isSortDirection = (value: unknown): value is SortDirection =>
  value === "asc" || value === "desc";

const uniqueStrings = (value: unknown): readonly string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return [
    ...new Set(
      value.filter((item): item is string => typeof item === "string")
    ),
  ];
};

const readState = (): SortFilterState => {
  if (typeof window === "undefined") {
    return emptyState();
  }

  const raw = new URL(window.location.href).searchParams.get(URL_KEY);

  if (raw === null) {
    return emptyState();
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!isRecord(parsed)) {
      return emptyState();
    }

    const filters = isRecord(parsed.filters) ? parsed.filters : {};
    const sort = isRecord(parsed.sort) ? parsed.sort : {};

    return {
      filters: {
        query: typeof filters.query === "string" ? filters.query : "",
        statuses: Array.isArray(filters.statuses)
          ? [...new Set(filters.statuses.filter(isAutomationStatus))]
          : [],
        reviewOnly: filters.reviewOnly === true,
        bots: uniqueStrings(filters.bots),
        projects: uniqueStrings(filters.projects),
      },
      sort: {
        field: isSortField(sort.field) ? sort.field : DEFAULT_SORT.field,
        direction: isSortDirection(sort.direction)
          ? sort.direction
          : DEFAULT_SORT.direction,
      },
    };
  } catch {
    return emptyState();
  }
};

const hasSavedState = (state: SortFilterState): boolean =>
  state.filters.query !== "" ||
  state.filters.statuses.length > 0 ||
  state.filters.reviewOnly ||
  state.filters.bots.length > 0 ||
  state.filters.projects.length > 0 ||
  state.sort.field !== DEFAULT_SORT.field ||
  state.sort.direction !== DEFAULT_SORT.direction;

const toggleValue = <Value>(
  values: readonly Value[],
  value: Value
): readonly Value[] =>
  values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];

const countActiveFilters = (filters: AutomationFilters): number =>
  filters.statuses.length +
  (filters.reviewOnly ? 1 : 0) +
  filters.bots.length +
  filters.projects.length;

const sortValue = (
  automation: SortFilterAutomation,
  field: SortField,
  now: number
): string | number | null => {
  switch (field) {
    case "name": {
      return automation.name;
    }
    case "lastRun": {
      return automation.lastActivity;
    }
    case "runs": {
      return automation.sessionCount;
    }
    case "nextRun": {
      return automationStatus(automation, now) === "enabled"
        ? automation.dueAt
        : null;
    }
    default: {
      return null;
    }
  }
};

const queryHaystack = (automation: SortFilterAutomation): string =>
  `${automation.name} ${automation.prompt} ${automation.botName} ${
    automation.projectName ?? ""
  }`;

const sortAutomations = (
  automations: readonly SortFilterAutomation[],
  sort: AutomationSort,
  now: number,
  collator: Intl.Collator
): SortFilterAutomation[] =>
  [...automations].toSorted((left, right) => {
    const leftValue = sortValue(left, sort.field, now);
    const rightValue = sortValue(right, sort.field, now);

    if (leftValue === null || rightValue === null) {
      if (leftValue === null && rightValue === null) {
        return collator.compare(left.name, right.name);
      }

      return leftValue === null ? 1 : -1;
    }

    const factor = sort.direction === "asc" ? 1 : -1;
    const compared =
      typeof leftValue === "number" && typeof rightValue === "number"
        ? factor * (leftValue - rightValue)
        : factor * collator.compare(String(leftValue), String(rightValue));

    return compared !== 0 ? compared : collator.compare(left.name, right.name);
  });

export type SortFilterActions = {
  readonly setQuery: (query: string) => void;
  readonly toggleStatus: (status: AutomationStatus) => void;
  readonly setReviewOnly: (reviewOnly: boolean) => void;
  readonly toggleBot: (botName: string) => void;
  readonly toggleProject: (project: string) => void;
  readonly setSortField: (field: SortField) => void;
  readonly setSortDirection: (direction: SortDirection) => void;
  readonly toggleSortDirection: () => void;
  readonly clearFilters: () => void;
  readonly showReview: () => void;
};

export function useSortFilterState(
  automations: readonly SortFilterAutomation[],
  now: number
): {
  readonly filters: AutomationFilters;
  readonly sort: AutomationSort;
  readonly actions: SortFilterActions;
  readonly facets: AutomationFacets;
  readonly visibleItems: SortFilterAutomation[];
  readonly activeFilterCount: number;
  readonly hasActiveFilters: boolean;
} {
  const { i18n } = useTranslation();
  const [state, setState] = React.useState<SortFilterState>(readState);

  React.useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const url = new URL(window.location.href);

    if (hasSavedState(state)) {
      url.searchParams.set(URL_KEY, JSON.stringify(state));
    } else {
      url.searchParams.delete(URL_KEY);
    }

    if (url.href !== window.location.href) {
      window.history.replaceState(window.history.state, "", url);
    }
  }, [state]);

  const { filters, sort } = state;
  const actions = React.useMemo<SortFilterActions>(
    () => ({
      setQuery: (query) => {
        setState((previous) => ({
          ...previous,
          filters: { ...previous.filters, query },
        }));
      },
      toggleStatus: (status) => {
        setState((previous) => ({
          ...previous,
          filters: {
            ...previous.filters,
            statuses: toggleValue(previous.filters.statuses, status),
          },
        }));
      },
      setReviewOnly: (reviewOnly) => {
        setState((previous) => ({
          ...previous,
          filters: { ...previous.filters, reviewOnly },
        }));
      },
      toggleBot: (botName) => {
        setState((previous) => ({
          ...previous,
          filters: {
            ...previous.filters,
            bots: toggleValue(previous.filters.bots, botName),
          },
        }));
      },
      toggleProject: (project) => {
        setState((previous) => ({
          ...previous,
          filters: {
            ...previous.filters,
            projects: toggleValue(previous.filters.projects, project),
          },
        }));
      },
      setSortField: (field) => {
        setState((previous) => ({
          ...previous,
          sort: { ...previous.sort, field },
        }));
      },
      setSortDirection: (direction) => {
        setState((previous) => ({
          ...previous,
          sort: { ...previous.sort, direction },
        }));
      },
      toggleSortDirection: () => {
        setState((previous) => ({
          ...previous,
          sort: {
            ...previous.sort,
            direction: previous.sort.direction === "asc" ? "desc" : "asc",
          },
        }));
      },
      clearFilters: () => {
        setState((previous) => ({
          ...previous,
          filters: emptyFilters(),
        }));
      },
      showReview: () => {
        setState((previous) => ({
          ...previous,
          filters: { ...emptyFilters(), reviewOnly: true },
        }));
      },
    }),
    []
  );
  const collator = React.useMemo(
    () =>
      new Intl.Collator(i18n.language, {
        numeric: true,
        sensitivity: "base",
      }),
    [i18n.language]
  );
  const visibleItems = React.useMemo(() => {
    const needle = filters.query.trim().toLocaleLowerCase(i18n.language);
    const visible = automations.filter((automation) => {
      if (
        filters.statuses.length > 0 &&
        !filters.statuses.includes(automationStatus(automation, now))
      ) {
        return false;
      }

      if (filters.reviewOnly && automation.waitReview === 0) {
        return false;
      }

      if (
        filters.bots.length > 0 &&
        !filters.bots.includes(automation.botName)
      ) {
        return false;
      }

      if (
        filters.projects.length > 0 &&
        !filters.projects.includes(automation.projectName ?? NO_PROJECT_FILTER)
      ) {
        return false;
      }

      if (
        needle !== "" &&
        !queryHaystack(automation)
          .toLocaleLowerCase(i18n.language)
          .includes(needle)
      ) {
        return false;
      }

      return true;
    });

    return sortAutomations(visible, sort, now, collator);
  }, [automations, collator, filters, i18n.language, now, sort]);
  const facets = React.useMemo(
    () => createAutomationFacets(automations, now),
    [automations, now]
  );
  const activeFilterCount = countActiveFilters(filters);

  return {
    filters,
    sort,
    actions,
    facets,
    visibleItems,
    activeFilterCount,
    hasActiveFilters: activeFilterCount > 0 || filters.query.trim().length > 0,
  };
}
