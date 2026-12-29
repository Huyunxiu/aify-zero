/**
 * How a click on a subagent opens its record.
 *
 * A top-level session points the address at the subagent, so the choice
 * survives a reload: that is the default, and the page mounts a provider with
 * it, built from {@link useSubagentAddress}.
 *
 * A record drawn inside a Side Session must not touch the host's address. The
 * Side Session View supplies its own opener, which opens the tab in the host's
 * panel, so a nested click stays inside the panel it was clicked in.
 *
 * The opener is a value the surface is given, never a hook that reads the
 * address itself: a story draws the same rows with plain props and no router.
 */
import * as React from "react";

/** What a subagent card or row needs to open one record. */
export type SubagentOpener = {
  /** The subagent the surface is showing as selected, when it has one. */
  readonly selectedSubagentSessionId: string | undefined;
  readonly select: (subagentSessionId: string) => void;
};

const SubagentOpenerContext = React.createContext<SubagentOpener | null>(null);

export function SubagentOpenerProvider({
  children,
  value,
}: {
  readonly children: React.ReactNode;
  readonly value: SubagentOpener;
}) {
  return (
    <SubagentOpenerContext.Provider value={value}>
      {children}
    </SubagentOpenerContext.Provider>
  );
}

/**
 * The opener of the surface this component is drawn in.
 *
 * A surface with no provider is a wiring mistake, so it fails loudly rather
 * than dropping the click.
 */
export function useSubagentOpener(): SubagentOpener {
  const opener = React.useContext(SubagentOpenerContext);

  if (opener === null) {
    throw new Error("A subagent surface needs a SubagentOpenerProvider.");
  }

  return opener;
}
