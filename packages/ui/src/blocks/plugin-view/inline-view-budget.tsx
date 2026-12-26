import { INLINE_VIEW_MAX_ACTIVE_FRAMES } from "@workspace/shared/plugin";
import * as React from "react";

interface InlineViewBudgetValue {
  readonly activeIds: readonly string[];
  readonly maxActive: number;
  readonly activate: (id: string) => void;
  readonly release: (id: string) => void;
  readonly isActive: (id: string) => boolean;
}

const InlineViewBudgetContext =
  React.createContext<InlineViewBudgetValue | null>(null);

/**
 * Session-scoped active-iframe cap for Inline Views (`aify-view`).
 *
 * Keeps at most `maxActive` (default 4) inline iframes mounted at once using
 * recency eviction so long sessions stay smooth and memory stays bounded.
 */
export function InlineViewBudgetProvider({
  maxActive = INLINE_VIEW_MAX_ACTIVE_FRAMES,
  children,
}: {
  readonly maxActive?: number;
  readonly children: React.ReactNode;
}) {
  const [activeIds, setActiveIds] = React.useState<readonly string[]>([]);

  const activate = React.useCallback(
    (id: string) => {
      setActiveIds((prev) => {
        const next = prev.filter((item) => item !== id);
        next.push(id);
        return next.length > maxActive
          ? next.slice(next.length - maxActive)
          : next;
      });
    },
    [maxActive]
  );

  const release = React.useCallback((id: string) => {
    setActiveIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : prev
    );
  }, []);

  const isActive = React.useCallback(
    (id: string) => activeIds.includes(id),
    [activeIds]
  );

  const value = React.useMemo<InlineViewBudgetValue>(
    () => ({ activeIds, maxActive, activate, release, isActive }),
    [activeIds, maxActive, activate, release, isActive]
  );

  return (
    <InlineViewBudgetContext.Provider value={value}>
      {children}
    </InlineViewBudgetContext.Provider>
  );
}

/** Read the active inline-iframe budget controller (or `null` outside a session). */
export function useInlineViewBudget(): InlineViewBudgetValue | null {
  return React.useContext(InlineViewBudgetContext);
}
