import * as React from "react";

import {
  normalizeFilterConditions,
  removeFilterCondition,
  updateFilterCondition,
  updateFilterOperator,
} from "./types";
import type { FilterCondition, FilterField, FilterOperator } from "./types";

type FilterContextValue = {
  fields: readonly FilterField[];
  conditions: FilterCondition[];
  updateConditionValues: (fieldId: string, values: readonly string[]) => void;
  updateConditionOperator: (fieldId: string, operator: FilterOperator) => void;
  removeCondition: (fieldId: string) => void;
  clearConditions: () => void;
  registerTrigger: (element: HTMLElement) => () => void;
  markTriggerUsed: (element: HTMLElement) => void;
  focusTrigger: () => void;
};

const FilterContext = React.createContext<FilterContextValue | null>(null);

type FilterProviderProps = {
  fields: readonly FilterField[];
  value: readonly FilterCondition[];
  onValueChange: (value: FilterCondition[]) => void;
  children: React.ReactNode;
};

export function FilterProvider({
  fields,
  value,
  onValueChange,
  children,
}: FilterProviderProps) {
  const conditions = React.useMemo(
    () => normalizeFilterConditions(fields, value),
    [fields, value]
  );
  const triggersRef = React.useRef(new Set<HTMLElement>());
  const lastUsedTriggerRef = React.useRef<HTMLElement | null>(null);

  const updateConditionValues = React.useCallback(
    (fieldId: string, values: readonly string[]) => {
      onValueChange(updateFilterCondition(fields, value, fieldId, values));
    },
    [fields, onValueChange, value]
  );

  const updateConditionOperator = React.useCallback(
    (fieldId: string, operator: FilterOperator) => {
      onValueChange(updateFilterOperator(fields, value, fieldId, operator));
    },
    [fields, onValueChange, value]
  );

  const removeCondition = React.useCallback(
    (fieldId: string) => {
      onValueChange(removeFilterCondition(fields, value, fieldId));
    },
    [fields, onValueChange, value]
  );

  const clearConditions = React.useCallback(() => {
    onValueChange([]);
  }, [onValueChange]);

  const registerTrigger = React.useCallback((element: HTMLElement) => {
    triggersRef.current.add(element);
    return () => {
      triggersRef.current.delete(element);
      if (lastUsedTriggerRef.current === element) {
        lastUsedTriggerRef.current = null;
      }
    };
  }, []);

  const markTriggerUsed = React.useCallback((element: HTMLElement) => {
    lastUsedTriggerRef.current = element;
  }, []);

  const focusTrigger = React.useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }

    window.requestAnimationFrame(() => {
      const candidates = [lastUsedTriggerRef.current, ...triggersRef.current];
      for (const candidate of candidates) {
        if (
          candidate !== null &&
          candidate.isConnected &&
          !(candidate as HTMLButtonElement).disabled
        ) {
          candidate.focus();
          return;
        }
      }
    });
  }, []);

  const context = React.useMemo<FilterContextValue>(
    () => ({
      fields,
      conditions,
      updateConditionValues,
      updateConditionOperator,
      removeCondition,
      clearConditions,
      registerTrigger,
      markTriggerUsed,
      focusTrigger,
    }),
    [
      clearConditions,
      conditions,
      fields,
      focusTrigger,
      markTriggerUsed,
      registerTrigger,
      removeCondition,
      updateConditionOperator,
      updateConditionValues,
    ]
  );

  return (
    <FilterContext.Provider value={context}>{children}</FilterContext.Provider>
  );
}

export function useFilterContext(): FilterContextValue {
  const context = React.useContext(FilterContext);
  if (context === null) {
    throw new Error("useFilterContext must be used inside Filter.");
  }
  return context;
}
