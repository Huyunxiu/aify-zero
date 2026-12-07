/**
 * How a click on a subagent opens its record.
 *
 * A top-level session points the address at the subagent, so the choice
 * survives a reload: that is the default, and it comes from
 * {@link useSubagentAddress}.
 *
 * A record drawn inside a Side Session must not touch the host's address. The
 * Side Session View supplies its own opener, which opens the tab in the host's
 * panel, so a nested click stays inside the panel it was clicked in.
 */
import * as React from "react";

import { useSubagentAddress } from "../hooks/use-subagent-address";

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
 * The address hook is called in both cases so the call order is fixed; only the
 * value it returns is replaced.
 */
export function useSubagentOpener(): SubagentOpener {
  const address = useSubagentAddress();
  const override = React.useContext(SubagentOpenerContext);

  return override ?? address;
}
