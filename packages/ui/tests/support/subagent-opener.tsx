import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SubagentOpenerProvider } from "../../src/blocks/session/subagent-open";

/** The opener a rendered surface gets: it reports no selection. */
const NO_SELECTION = {
  selectedSubagentSessionId: undefined,
  select: () => {
    // A rendered test surface opens no record.
  },
};

/**
 * Renders a surface that needs a subagent opener.
 *
 * The opener is a provider value, so a test supplies one instead of mocking the
 * address. A click reports nothing, which is all a static render needs.
 * @param node - the surface to render.
 * @returns the markup.
 */
export const renderWithOpener = (node: ReactElement): string =>
  renderToStaticMarkup(
    <SubagentOpenerProvider value={NO_SELECTION}>{node}</SubagentOpenerProvider>
  );
